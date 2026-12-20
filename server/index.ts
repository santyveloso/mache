import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chokidar from 'chokidar';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { APP_NAME, DEFAULT_SERVER_PORT } from '../shared/constants.js';
import type { Frame, TasteDigest, WsServerEvent } from '../shared/types.js';
import {
  DEFAULT_MODELS,
  appendPerfLog,
  generateFrameWithAi,
  getAiConfigSummary,
  invalidateAiConfigCache,
  readPerfLogs,
  runAnnotationWithAi,
  saveAiConfig,
  type NewFramePlacement,
  type NewFrameSpec,
  type StreamProgress,
  shutdownCommandCodeDaemon,
  warmCommandCodeDaemon,
} from './agent.js';
import { buildPageContext } from './pageContext.js';
import { scopeEdits } from './scopeGuard.js';
import { looksLikeNewFrames, parseStreamingEdits, parseStreamingFrames } from './streamParse.js';
import { warmHeadlessBrowser } from './browser.js';
import { createMcpHandler } from './mcp.js';
import { buildDocument, measureFrameHeight, screenshotFrame, setAssetBase } from './screenshot.js';
import { LIBRARY_CATEGORIES, Library } from './library.js';
import { ReviewQueue } from './reviews.js';
import { componentName, frameToReact, shipFrames } from './ship.js';
import { FileStorage } from './storage.js';
import {
  buildTasteFrames,
  buildTasteFromImage,
  extractTasteFromUrl,
  generateDesignMd,
  generateTasteTokensCss,
  synthesizeTastePieces,
} from './taste.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = __dirname.endsWith(`${path.sep}dist-server${path.sep}server`)
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '..');

const PORT = Number(process.env.MACHE_PORT ?? DEFAULT_SERVER_PORT);
// Bind to loopback only: the API and MCP endpoint have no auth.
const HOST = process.env.MACHE_HOST ?? '127.0.0.1';
const ALLOWED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Reject requests whose Host header is not local (blocks DNS-rebinding from web pages). */
function isLocalHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return ALLOWED_HOSTNAMES.has(hostname.toLowerCase());
}
const WORKSPACE_DIR = process.env.WORKSPACE_DIR ?? path.resolve(process.cwd(), 'workspace');

const storage = new FileStorage(WORKSPACE_DIR);
const library = new Library(WORKSPACE_DIR);
const reviews = new ReviewQueue(WORKSPACE_DIR);
await storage.init();

const app = express();
app.use((req, res, next) => {
  if (!isLocalHostHeader(req.headers.host)) {
    res.status(403).json({ error: 'Forbidden host' });
    return;
  }
  next();
});
app.use(express.json({ limit: '10mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: ({ req }: { req: http.IncomingMessage }) => isLocalHostHeader(req.headers.host),
});

function broadcast(event: WsServerEvent): void {
  const data = JSON.stringify(event);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

async function materializeTaste(digest: TasteDigest, applyTokens = true): Promise<TasteDigest> {
  const page = await storage.createPage(`Taste · ${digest.title}`, `taste-${digest.slug}`);
  const finalDigest: TasteDigest = { ...digest, pageId: page.id };

  const frames = buildTasteFrames(finalDigest);
  for (const spec of frames) {
    await storage.createFrame({ ...spec, pageId: page.id });
  }

  const designMd = generateDesignMd(finalDigest);
  await storage.updateDesignMd(designMd);

  if (applyTokens) {
    const existing = await storage.getTokens();
    const block = generateTasteTokensCss(finalDigest);
    const cleaned = existing.replace(/\/\* Taste tokens extracted from[\s\S]*?\}\s*/m, '').trim();
    const nextTokens = `${cleaned}\n\n${block}`;
    await storage.updateTokens(nextTokens);
  }

  await storage.saveTaste(finalDigest);
  const full = await storage.getCanvas();
  broadcast({ type: 'canvas:sync', payload: full });
  broadcast({ type: 'taste:update', payload: { taste: finalDigest } });
  return finalDigest;
}

const FRAME_GAP = 60;

/**
 * Apply an AI annotation result: patch the source frame if its HTML changed, and
 * place any newly requested frames in a row to its right, skipping occupied space.
 */
/** Brand guide + reference frames of the page a frame lives on, cached per storage version. */
const pageContextCache = new Map<string, string>();
let pageContextCacheVersion = -1;

async function pageContextFor(pageId: string, sourceId: string | null): Promise<string> {
  const ver = storage.getVersion();
  if (ver !== pageContextCacheVersion) {
    pageContextCache.clear();
    pageContextCacheVersion = ver;
  }
  const key = `${pageId}:${sourceId ?? ''}`;
  const cached = pageContextCache.get(key);
  if (cached !== undefined) return cached;
  const [canvas, digest] = await Promise.all([storage.getCanvas(), storage.getTasteForPage(pageId)]);
  const ctx = buildPageContext({ frames: canvas.frames, pageId, sourceId, digest });
  if (pageContextCache.size >= 32) pageContextCache.clear();
  pageContextCache.set(key, ctx);
  return ctx;
}

type Rect = { x: number; y: number; w: number; h: number };

/** Next free slots in a row right of (or below) `source`, skipping frames already on the page. */
function slotPlanner(source: Frame, pageFrames: Frame[], placement: NewFramePlacement) {
  const occupied: Rect[] = pageFrames.map((f) => ({ x: f.x, y: f.y, w: f.width, h: f.height }));
  const overlaps = (r: Rect) =>
    occupied.some((o) => r.x < o.x + o.w + FRAME_GAP && r.x + r.w + FRAME_GAP > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
  // "right": a row starting after the source. "below": a row starting under it, aligned to its left edge.
  let x = placement === 'below' ? source.x : source.x + source.width + FRAME_GAP;
  const y = placement === 'below' ? source.y + source.height + FRAME_GAP * 2 : source.y;
  return (w: number, h: number): Rect => {
    const rect = { x, y, w, h };
    while (overlaps(rect)) rect.x += FRAME_GAP;
    occupied.push(rect);
    x = rect.x + rect.w + FRAME_GAP;
    return rect;
  };
}

const STREAM_THROTTLE_MS = 32;

/** AI screens on a taste page that use its self-hosted fonts get the extracted @font-face rules, so they render for real. */
async function withTasteFonts(pageId: string | undefined, html: string): Promise<string> {
  if (!pageId || html.includes('@font-face')) return html;
  const taste = await storage.getTasteForPage(pageId).catch(() => null);
  if (!taste?.fontFaceCss || !taste.fonts.some((f) => html.includes(f.family))) return html;
  return `<style>${taste.fontFaceCss}</style>${html}`;
}

/**
 * Turns AI progress into live canvas updates: new frames appear as ghosts in their final slots and fill in as the
 * HTML streams; patch edits stream-apply each completed `{find, replace}` patch straight to the live iframe DOM
 * the instant its closing brace arrives.
 */
function createStreamSession(
  source: Frame,
  label: string,
  opts: { keyPrefix?: string; fixedSlot?: Rect; targetHtml?: string } = {},
) {
  const keys: string[] = [];
  let warmed = false;
  const slots: Rect[] = [];
  let planner: ((w: number, h: number) => Rect) | null = null;
  let planning: Promise<void> | null = null;
  let lastSent = 0;
  let timer: NodeJS.Timeout | null = null;
  let latest: StreamProgress | null = null;
  // Streaming find/replace state for live DOM patching of the source frame.
  let workingHtml = source.html;
  let processedEdits = 0;
  let streamedEdit = false;

  const tryStreamEdits = (text: string) => {
    if (opts.keyPrefix || looksLikeNewFrames(text)) return;
    const completed = parseStreamingEdits(text);
    if (completed.length <= processedEdits) return;
    const fresh = completed.slice(processedEdits);
    processedEdits = completed.length;
    const { allowed } = scopeEdits(source.html, opts.targetHtml, fresh);
    let changed = false;
    for (const edit of allowed) {
      if (workingHtml.includes(edit.find)) {
        const next = workingHtml.replace(edit.find, () => edit.replace);
        if (next !== workingHtml) {
          workingHtml = next;
          changed = true;
        }
      }
    }
    if (changed) {
      streamedEdit = true;
      broadcast({ type: 'frame:live-patch', payload: { id: source.id, html: workingHtml } });
    }
  };

  const flush = async () => {
    timer = null;
    lastSent = Date.now();
    const p = latest;
    if (!p) return;
    if (!looksLikeNewFrames(p.text)) {
      if (opts.keyPrefix) return; // variants: only ghosts, the source label belongs to the whole batch
      broadcast({
        type: 'frame:agent-active',
        payload: { id: source.id, label, phase: p.phase, chars: p.text.length },
      });
      return;
    }
    if (!planner && opts.fixedSlot) {
      const fixed = opts.fixedSlot;
      planner = (w: number, h: number) => ({ x: fixed.x, y: fixed.y, w, h });
    }
    if (!planner) {
      planning ??= storage.getCanvas().then((canvas) => {
        const placement: NewFramePlacement = /"placement"\s*:\s*"below"/.test(p.text) ? 'below' : 'right';
        planner = slotPlanner(source, canvas.frames.filter((f) => f.pageId === source.pageId), placement);
      });
      await planning;
    }
    const frames = parseStreamingFrames(p.text);
    frames.forEach((f, i) => {
      if (!f.html && !f.name) return;
      if (!slots[i]) slots[i] = planner!(f.width ?? source.width, f.height ?? source.height);
      const key = `${opts.keyPrefix ?? source.id}:${i}`;
      if (!keys.includes(key)) keys.push(key);
      broadcast({
        type: 'frame:stream',
        payload: {
          key,
          pageId: source.pageId,
          x: slots[i].x,
          y: slots[i].y,
          width: slots[i].w,
          height: slots[i].h,
          name: f.name ?? 'Drafting…',
          background: f.background ?? source.background ?? '#ffffff',
          html: f.html,
        },
      });
    });
    broadcast({ type: 'frame:agent-active', payload: { id: source.id, label, phase: 'writing', chars: p.text.length } });
  };

  return {
    onProgress(p: StreamProgress) {
      latest = p;
      // Apply completed find/replace patches with zero throttle as soon as each closes.
      if (p.phase === 'writing') tryStreamEdits(p.text);
      // Start Chrome for measuring only once the model is writing new frames: launching it while the CLI boots
      // competes for CPU and delays the first token by seconds.
      if (!warmed && p.phase === 'writing' && looksLikeNewFrames(p.text)) {
        warmed = true;
        warmHeadlessBrowser();
      }
      if (timer) return;
      const wait = Math.max(0, STREAM_THROTTLE_MS - (Date.now() - lastSent));
      timer = setTimeout(() => void flush(), wait);
    },
    /** Slots already shown as ghosts, so final frames land exactly where they were drawn. */
    slots: () => slots.map((s) => ({ x: s.x, y: s.y })),
    end(failed = false) {
      if (timer) clearTimeout(timer);
      timer = null;
      latest = null;
      if (keys.length) broadcast({ type: 'frame:stream-end', payload: { keys } });
      if (failed && streamedEdit) {
        broadcast({ type: 'frame:live-patch', payload: { id: source.id, html: null } });
      }
    },
  };
}

/** Grow freshly created frames to their measured content height so nothing is cut off (runs in the background). */
async function fitNewFrameHeights(created: { frame: Frame; requested: number }[]) {
  try {
    const tokens = await storage.getTokens();
    await Promise.all(
      created.map(async ({ frame, requested }) => {
        const measured = await measureFrameHeight(frame.html, frame.width, tokens, frame.background);
        const h = Math.min(4000, Math.max(requested, measured ?? 0));
        if (h === frame.height) return;
        const current = await storage.getFrame(frame.id);
        if (!current || current.height !== frame.height) return; // the user already resized it
        const updated = await storage.updateFrame(frame.id, { height: h });
        if (updated) broadcast({ type: 'frame:upsert', payload: updated });
      }),
    );
  } catch {
    // measuring is best effort
  }
}

async function applyAnnotationResult(
  source: Frame,
  html: string,
  newFrames: NewFrameSpec[],
  placement: NewFramePlacement = 'right',
  presetSlots: { x: number; y: number }[] = [],
  note = '',
): Promise<{ updated: Frame | null; persisted: Promise<void> }> {
  let updated: Frame | null = null;
  let persisted: Promise<void> = Promise.resolve();
  if (html !== source.html) {
    // Update in-memory storage and broadcast immediately; disk write finishes in strict queue order off-path.
    const res = await storage.updateFrameDeferred(source.id, { html });
    if (res) {
      updated = res.frame;
      persisted = res.persisted.catch((err) => {
        console.error('[mache] deferred frame save failed:', err);
      });
      broadcast({ type: 'frame:upsert', payload: updated, source: 'agent' });
    }
  }
  if (newFrames.length === 0) {
    if (updated) {
      void addReview({ frameId: source.id, pageId: source.pageId, note, beforeHtml: source.html, createdFrameIds: [] }).catch(
        () => undefined,
      );
    }
    return { updated, persisted };
  }

  const canvas = await storage.getCanvas();
  const nextSlot = slotPlanner(
    source,
    canvas.frames.filter((f) => f.pageId === source.pageId),
    placement,
  );
  // Create the frames right away (where their ghosts were drawn) and fix heights afterwards: measuring waits on
  // web fonts and can take seconds, which shouldn't hold back the result.
  const created: { frame: Frame; requested: number }[] = [];
  for (const [i, spec] of newFrames.entries()) {
    const width = spec.width ?? source.width;
    const requested = Math.min(4000, spec.height ?? source.height);
    const rect = presetSlots[i] ? { ...presetSlots[i], w: width, h: requested } : nextSlot(width, requested);
    const frame = await storage.createFrame({
      pageId: source.pageId,
      name: spec.name,
      html: await withTasteFonts(source.pageId, spec.html),
      background: spec.background ?? source.background,
      x: rect.x,
      y: rect.y,
      width: rect.w,
      height: rect.h,
    });
    broadcast({ type: 'frame:upsert', payload: frame, source: 'agent' });
    created.push({ frame, requested });
  }
  void fitNewFrameHeights(created);
  void addReview({
    frameId: source.id,
    pageId: source.pageId,
    note,
    beforeHtml: updated ? source.html : undefined,
    createdFrameIds: created.map((c) => c.frame.id),
  }).catch(() => undefined);
  return { updated, persisted };
}

async function broadcastReviews() {
  broadcast({ type: 'reviews:sync', payload: { reviews: await reviews.list() } });
}

async function addReview(input: Parameters<ReviewQueue['add']>[0]) {
  if (await reviews.add(input)) await broadcastReviews();
}

wss.on('connection', async (socket) => {
  try {
    const payload = await storage.getCanvas();
    socket.send(JSON.stringify({ type: 'canvas:sync', payload } satisfies WsServerEvent));
    await reviews.prune(new Set(payload.frames.map((f) => f.id)));
    socket.send(
      JSON.stringify({ type: 'reviews:sync', payload: { reviews: await reviews.list() } } satisfies WsServerEvent),
    );
  } catch {
    // ignore startup race
  }
});

// Watch workspace files so external edits update the canvas live and invalidate caches.
const watcher = chokidar.watch(storage.workspaceDir, {
  ignoreInitial: true,
  ignored: [/\.tmp$/, /\.mache-perf\.jsonl$/, /\.mache-reviews\.json$/, /[\\/]library[\\/]/],
  awaitWriteFinish: { stabilityThreshold: 140, pollInterval: 50 },
});

let syncTimer: NodeJS.Timeout | null = null;
const scheduleFullSync = async (changedPath: string) => {
  if (path.basename(changedPath) === '.mache-ai.json') {
    invalidateAiConfigCache(storage.workspaceDir);
    return;
  }
  // Inside the "server just wrote" window the event is usually our own write, but an IDE or agent may have
  // edited a frame at the same moment: check frame files against what we hold before ignoring the event.
  if (storage.wasRecentlyWrittenByServer() && !(await storage.isExternalFrameEdit(changedPath))) return;
  storage.invalidateCache(changedPath);
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      const payload = await storage.getCanvas();
      broadcast({ type: 'canvas:sync', payload });
    } catch {
      // ignore transient invalid JSON
    }
  }, 160);
};

watcher.on('add', scheduleFullSync);
watcher.on('change', scheduleFullSync);
watcher.on('unlink', scheduleFullSync);

const shaderSchema = z
  .object({
    kind: z.enum(['mesh', 'grain', 'dithering', 'warp', 'paper', 'waves']),
    colors: z.array(z.string()).min(1).max(6),
    colorBack: z.string().optional(),
    speed: z.number(),
    scale: z.number(),
    opacity: z.number(),
  })
  .nullable();

// Canvas & Docs
app.get('/api/canvas', async (_req, res) => {
  res.json(await storage.getCanvas());
});

app.patch('/api/canvas', async (req, res) => {
  const parsed = z.object({ name: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  await storage.renameCanvas(parsed.data.name);
  const canvas = await storage.getCanvas();
  broadcast({ type: 'canvas:sync', payload: canvas });
  res.json(canvas);
});

app.put('/api/tokens', async (req, res) => {
  const parsed = z.object({ tokens: z.string() }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const tokens = await storage.updateTokens(parsed.data.tokens);
  broadcast({ type: 'tokens:update', payload: { tokens } });
  res.json({ tokens });
});

app.put('/api/design-md', async (req, res) => {
  const parsed = z.object({ designMd: z.string() }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const designMd = await storage.updateDesignMd(parsed.data.designMd);
  broadcast({ type: 'designmd:update', payload: { designMd } });
  res.json({ designMd });
});

// Pages
app.post('/api/pages', async (req, res) => {
  const parsed = z.object({ name: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const page = await storage.createPage(parsed.data.name);
  const canvas = await storage.getCanvas();
  broadcast({ type: 'page:sync', payload: { pages: canvas.pages } });
  res.status(201).json(page);
});

app.patch('/api/pages/:id', async (req, res) => {
  const parsed = z.object({ name: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const pages = await storage.renamePage(String(req.params.id), parsed.data.name);
  broadcast({ type: 'page:sync', payload: { pages } });
  res.json({ pages });
});

app.delete('/api/pages/:id', async (req, res) => {
  const pages = await storage.deletePage(String(req.params.id));
  const canvas = await storage.getCanvas();
  broadcast({ type: 'canvas:sync', payload: canvas });
  res.json({ pages });
});

// Frames
app.post('/api/frames', async (req, res) => {
  const parsed = z
    .object({
      id: z.string().optional(),
      pageId: z.string().optional(),
      name: z.string().optional(),
      caption: z.string().optional(),
      html: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      background: z.string().optional(),
      shader: shaderSchema.optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const frame = await storage.createFrame(parsed.data);
  broadcast({ type: 'frame:upsert', payload: frame });
  res.status(201).json(frame);
});

app.post('/api/frames/:id/duplicate', async (req, res) => {
  const frame = await storage.duplicateFrame(String(req.params.id));
  if (!frame) return void res.status(404).json({ error: 'Frame not found' });
  broadcast({ type: 'frame:upsert', payload: frame });
  res.status(201).json(frame);
});

app.post('/api/frames/generate', async (req, res) => {
  const parsed = z
    .object({
      pageId: z.string().optional(),
      prompt: z.string().min(2),
      width: z.number().optional().default(1080),
      height: z.number().optional().default(680),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

  const placeholderHtml = `<style>html,body{margin:0;height:100vh;display:grid;place-items:center;background:#ffffff;color:#888;font-family:Inter,sans-serif;font-size:13px;}</style><div>Drafting…</div>`;
  const frame = await storage.createFrame({
    pageId: parsed.data.pageId,
    name: parsed.data.prompt.slice(0, 28),
    caption: parsed.data.prompt.slice(0, 120),
    width: parsed.data.width,
    height: parsed.data.height,
    background: '#ffffff',
    html: placeholderHtml,
  });

  broadcast({ type: 'frame:upsert', payload: frame });
  broadcast({ type: 'frame:agent-active', payload: { id: frame.id, label: parsed.data.prompt.slice(0, 48) } });

  res.status(202).json(frame);

  const [tokens, designMd, pageContext] = await Promise.all([
    storage.getTokens(),
    storage.getDesignMd(),
    pageContextFor(frame.pageId, frame.id),
  ]);
  // Live-fill the placeholder while the model writes: the answer is {"name":…,"html":"…"}, read as a one-frame list.
  let lastStream = 0;
  let streamed = false;
  const streamIntoPlaceholder = (text: string) => {
    const now = Date.now();
    if (now - lastStream < STREAM_THROTTLE_MS) return;
    const start = text.indexOf('{');
    if (start < 0) return;
    const [f] = parseStreamingFrames(`{"frames":[${text.slice(start)}`);
    if (!f?.html) return;
    lastStream = now;
    streamed = true;
    broadcast({
      type: 'frame:stream',
      payload: {
        key: frame.id,
        frameId: frame.id,
        pageId: frame.pageId,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        name: f.name ?? frame.name,
        background: f.background ?? frame.background ?? '#ffffff',
        html: f.html,
      },
    });
  };
  const endPlaceholderStream = () => {
    if (streamed) broadcast({ type: 'frame:stream-end', payload: { keys: [frame.id] } });
  };

  generateFrameWithAi({
    workspaceDir: storage.workspaceDir,
    frameId: frame.id,
    prompt: parsed.data.prompt,
    width: parsed.data.width,
    height: parsed.data.height,
    tokens,
    designMd,
    pageContext,
    onProgress: (p) => streamIntoPlaceholder(p.text),
  })
    .then(async (result) => {
      broadcast({ type: 'frame:agent-active', payload: { id: null } });
      const saved = await storage.updateFrameDeferred(frame.id, {
        name: result.name,
        background: result.background,
        html: await withTasteFonts(frame.pageId, result.html),
      });
      if (saved) {
        broadcast({ type: 'frame:upsert', payload: saved.frame, source: 'agent' });
        void saved.persisted.catch((err) => console.error('[mache] deferred frame save failed:', err));
      }
      endPlaceholderStream();
      if (saved) {
        void addReview({
          frameId: saved.frame.id,
          pageId: saved.frame.pageId,
          note: parsed.data.prompt,
          createdFrameIds: [saved.frame.id],
        }).catch(() => undefined);
      }
      broadcast({
        type: 'agent:activity',
        payload: {
          tool: `${result.provider.replace('-cli', '')} · ${(result.totalMs / 1000).toFixed(1)}s`,
          summary: result.reply.slice(0, 64),
          timestamp: Date.now(),
        },
      });
    })
    .catch(async (err) => {
      endPlaceholderStream();
      const msg = err instanceof Error ? err.message : 'Generation failed';
      broadcast({ type: 'frame:agent-active', payload: { id: null } });
      await storage.updateFrame(frame.id, {
        html: `<style>html,body{margin:0;height:100vh;display:grid;place-items:center;padding:32px;background:#fff;color:#dc2626;font-family:Inter,sans-serif;font-size:13px;text-align:center;}</style><div>${msg}</div>`,
      });
      const failed = await storage.getFrame(frame.id);
      if (failed) broadcast({ type: 'frame:upsert', payload: failed });
      broadcast({
        type: 'agent:activity',
        payload: { tool: 'error', summary: msg.slice(0, 80), timestamp: Date.now() },
      });
    });
});

app.post('/api/frames/:id/prompt', async (req, res) => {
  const id = String(req.params.id);
  const parsed = z
    .object({
      prompt: z.string().min(2),
      selector: z.string().optional(),
      elementTag: z.string().optional(),
      elementHtml: z.string().max(20000).optional(),
      baseHtml: z.string().max(2_000_000).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });

  const stored = await storage.getFrame(id);
  if (!stored) return void res.status(404).json({ error: 'Frame not found' });
  // The browser's serialization of the same DOM, sent with a selection so the element snippet matches verbatim.
  const { elementHtml, baseHtml } = parsed.data;
  const frame =
    elementHtml && baseHtml && !stored.html.includes(elementHtml) && baseHtml.includes(elementHtml)
      ? { ...stored, html: baseHtml }
      : stored;

  const streamLabel = parsed.data.prompt.slice(0, 48);
  broadcast({ type: 'frame:agent-active', payload: { id: frame.id, label: streamLabel } });
  res.status(202).json({ ok: true });

  const reqStart = Date.now();
  let stream: ReturnType<typeof createStreamSession> | null = null;
  try {
    const [tokens, designMd, pageContext] = await Promise.all([
      storage.getTokens(),
      storage.getDesignMd(),
      parsed.data.selector ? Promise.resolve('') : pageContextFor(frame.pageId, frame.id),
    ]);
    stream = createStreamSession(frame, streamLabel, { targetHtml: parsed.data.elementHtml });
    const result = await runAnnotationWithAi({
      workspaceDir: storage.workspaceDir,
      frame,
      tokens,
      designMd,
      pageContext,
      onProgress: stream.onProgress,
      comment: {
        id: 'prompt',
        pageId: frame.pageId,
        frameId: frame.id,
        x: frame.x,
        y: frame.y,
        selector: parsed.data.selector,
        elementTag: parsed.data.elementTag,
        elementHtml: parsed.data.elementHtml,
        text: parsed.data.prompt,
        author: 'You',
        status: 'running',
        resolved: false,
        createdAt: Date.now(),
      },
    });
    const saveStart = Date.now();
    const slots = stream.slots();
    broadcast({ type: 'frame:agent-active', payload: { id: null } });
    const { updated } = await applyAnnotationResult(frame, result.html, result.newFrames, result.placement, slots, parsed.data.prompt);
    stream.end(!updated);
    const saveMs = Date.now() - saveStart;
    const totalMs = Date.now() - reqStart;
    broadcast({
      type: 'agent:activity',
      payload: {
        tool: `${result.perf.provider.replace('-cli', '')} · ${(totalMs / 1000).toFixed(1)}s`,
        summary: result.reply.slice(0, 64),
        timestamp: Date.now(),
      },
    });
    void appendPerfLog(storage.workspaceDir, { ...result.perf, saveMs, totalMs });
  } catch (err) {
    stream?.end(true);
    const msg = err instanceof Error ? err.message : 'Edit failed';
    broadcast({ type: 'frame:agent-active', payload: { id: null } });
    broadcast({ type: 'agent:activity', payload: { tool: 'error', summary: msg.slice(0, 80), timestamp: Date.now() } });
  }
});

app.patch('/api/frames/:id', async (req, res) => {
  const parsed = z
    .object({
      pageId: z.string().optional(),
      name: z.string().optional(),
      caption: z.string().optional(),
      html: z.string().optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      zIndex: z.number().optional(),
      background: z.string().optional(),
      shader: shaderSchema.optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const frame = await storage.updateFrame(String(req.params.id), parsed.data);
  if (!frame) return void res.status(404).json({ error: 'Frame not found' });
  broadcast({ type: 'frame:upsert', payload: frame });
  res.json(frame);
});

app.delete('/api/frames/:id', async (req, res) => {
  const id = String(req.params.id);
  const deleted = await storage.deleteFrame(id);
  if (!deleted) return void res.status(404).json({ error: 'Frame not found' });
  broadcast({ type: 'frame:delete', payload: { id } });
  res.json({ ok: true });
  const canvas = await storage.getCanvas();
  await reviews.prune(new Set(canvas.frames.map((f) => f.id)));
  await broadcastReviews();
});

app.get('/api/frames/:id/screenshot', async (req, res) => {
  try {
    const frame = await storage.getFrame(String(req.params.id));
    if (!frame) return void res.status(404).json({ error: 'Frame not found' });
    const tokens = await storage.getTokens();
    const scale = req.query.scale === '1' ? 1 : req.query.scale === '2' ? 2 : req.query.scale === '3' ? 3 : undefined;
    const png = await screenshotFrame(frame, tokens, scale);
    const download = req.query.download === '1';
    res.setHeader('Content-Type', 'image/png');
    res.setHeader(
      'Content-Disposition',
      `${download ? 'attachment' : 'inline'}; filename="${frame.id}${scale ? `@${scale}x` : ''}.png"`,
    );
    res.send(png);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Screenshot failed' });
  }
});

// Quick variants: N takes on a frame in parallel, each drawn live as a ghost in a row under it. Pick one to
// replace the original; the rest go away.
const VARIANT_DIRECTIONS = [
  'A bolder take: much bigger type, strong contrast (consider a dark background) and one striking focal point.',
  'A different layout structure for the same content: e.g. split two-column with a visual, or centered, or cards.',
  'A minimal take: remove secondary elements, lots of whitespace, quiet and premium.',
  'A playful take: richer colour use, shapes and illustration-like accents, still on brand.',
  'An editorial take: magazine-like typography, asymmetric grid, strong rhythm.',
];

app.post('/api/frames/:id/variants', async (req, res) => {
  const parsed = z
    .object({ prompt: z.string().max(2000).default(''), count: z.number().int().min(2).max(5).default(3) })
    .safeParse(req.body ?? {});
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const source = await storage.getFrame(String(req.params.id));
  if (!source) return void res.status(404).json({ error: 'Frame not found' });
  const { prompt, count } = parsed.data;
  res.status(202).json({ ok: true });

  const label = `${count} variants${prompt ? ` · ${prompt.slice(0, 32)}` : ''}`;
  broadcast({ type: 'frame:agent-active', payload: { id: source.id, label } });
  const [tokens, designMd, pageContext, canvas] = await Promise.all([
    storage.getTokens(),
    storage.getDesignMd(),
    pageContextFor(source.pageId, source.id),
    storage.getCanvas(),
  ]);
  // One row under the source, clear of other frames.
  const planner = slotPlanner(source, canvas.frames.filter((f) => f.pageId === source.pageId), 'below');
  const slots = Array.from({ length: count }, () => planner(source.width, source.height));
  const batch = `${source.id}~v${Date.now().toString(36)}`;

  const runs = slots.map(async (slot, i) => {
    const stream = createStreamSession(source, label, { keyPrefix: `${batch}${i}`, fixedSlot: slot });
    try {
      const result = await runAnnotationWithAi({
        workspaceDir: storage.workspaceDir,
        frame: source,
        tokens,
        designMd,
        pageContext,
        onProgress: stream.onProgress,
        comment: {
          id: 'variant',
          pageId: source.pageId,
          frameId: source.id,
          x: source.x,
          y: source.y,
          text:
            `Create exactly ONE new frame (new-frames mode): a variation of this whole screen` +
            (prompt ? ` that applies: "${prompt}"` : '') +
            `. Direction: ${VARIANT_DIRECTIONS[i % VARIANT_DIRECTIONS.length]} It must look clearly different from the current frame at a glance. ` +
            `Keep the same content, language and width (${source.width}px). Name it "${source.name} · ${String.fromCharCode(65 + i)}". ` +
            `Do not edit the current frame.`,
          author: 'You',
          status: 'running',
          resolved: false,
          createdAt: Date.now(),
        },
      });
      const spec = result.newFrames[0];
      if (!spec) return null;
      const frame = await storage.createFrame({
        pageId: source.pageId,
        name: spec.name || `${source.name} · ${String.fromCharCode(65 + i)}`,
        html: spec.html,
        background: spec.background ?? source.background,
        x: slot.x,
        y: slot.y,
        width: source.width,
        height: Math.min(4000, spec.height ?? source.height),
      });
      broadcast({ type: 'frame:upsert', payload: frame, source: 'agent' });
      void fitNewFrameHeights([{ frame, requested: frame.height }]);
      return frame.id;
    } catch (err) {
      console.error('[variants]', err instanceof Error ? err.message : err);
      return null;
    } finally {
      stream.end();
    }
  });
  const created = (await Promise.all(runs)).filter((id): id is string => Boolean(id));
  broadcast({ type: 'frame:agent-active', payload: { id: null } });
  await addReview({ kind: 'variants', frameId: source.id, pageId: source.pageId, note: prompt || label, createdFrameIds: created });
  broadcast({
    type: 'agent:activity',
    payload: {
      tool: 'variants',
      summary: created.length ? `${created.length} variants ready: pick one` : 'Variants failed',
      timestamp: Date.now(),
    },
  });
});

// Pick a variant: the source frame takes its design (revertible) and every variant frame is removed.
app.post('/api/reviews/:id/pick', async (req, res) => {
  const frameId = String((req.body as { frameId?: unknown } | undefined)?.frameId ?? '');
  const review = (await reviews.list()).find((r) => r.id === String(req.params.id));
  if (!review || review.kind !== 'variants' || !review.createdFrameIds.includes(frameId)) {
    return void res.status(404).json({ ok: false });
  }
  const [source, chosen] = await Promise.all([storage.getFrame(review.frameId), storage.getFrame(frameId)]);
  if (!source || !chosen) return void res.status(404).json({ ok: false });
  await reviews.take(review.id);
  const updated = await storage.updateFrame(source.id, {
    html: chosen.html,
    background: chosen.background,
    height: chosen.height,
  });
  if (updated) broadcast({ type: 'frame:upsert', payload: updated, source: 'agent' });
  for (const id of review.createdFrameIds) {
    await storage.deleteFrame(id);
    broadcast({ type: 'frame:delete', payload: { id } });
  }
  await addReview({ frameId: source.id, pageId: source.pageId, note: `Picked ${chosen.name}`, beforeHtml: source.html, createdFrameIds: [] });
  await broadcastReviews();
  res.json({ ok: true });
});

// AI review queue: Accept keeps the change, Revert undoes it.
app.get('/api/reviews', async (_req, res) => {
  res.json(await reviews.list());
});

app.post('/api/reviews/accept-all', async (_req, res) => {
  await reviews.clear();
  await broadcastReviews();
  res.json({ ok: true });
});

app.post('/api/reviews/:id/accept', async (req, res) => {
  const review = await reviews.take(String(req.params.id));
  await broadcastReviews();
  res.status(review ? 200 : 404).json({ ok: Boolean(review) });
});

app.post('/api/reviews/:id/revert', async (req, res) => {
  const review = await reviews.take(String(req.params.id));
  if (!review) return void res.status(404).json({ ok: false });
  for (const id of review.createdFrameIds) {
    if (await storage.getFrame(id)) {
      await storage.deleteFrame(id);
      broadcast({ type: 'frame:delete', payload: { id } });
    }
  }
  if (review.beforeHtml !== undefined && !review.createdFrameIds.includes(review.frameId)) {
    const restored = await storage.updateFrame(review.frameId, { html: review.beforeHtml });
    if (restored) broadcast({ type: 'frame:upsert', payload: restored, source: 'agent' });
    // Later AI edits on this frame were built on the reverted one.
    await reviews.dropNewerOnFrame(review.frameId, review.createdAt);
  }
  await broadcastReviews();
  res.json({ ok: true });
});

// Block library (controls / blocks / screens)
app.get('/api/library', async (_req, res) => {
  res.json(await library.list());
});

app.get('/api/library/item', async (req, res) => {
  const item = await library.get(String(req.query.id ?? ''));
  if (!item) return void res.status(404).json({ error: 'Not found' });
  res.json(item);
});

app.get('/api/library/thumb', async (req, res) => {
  try {
    const item = await library.get(String(req.query.id ?? ''));
    if (!item) return void res.status(404).json({ error: 'Not found' });
    let png = await library.cachedThumb(item.hash);
    if (!png) {
      const tokens = await storage.getTokens();
      // Render small pieces with breathing room; cap tall screens so the grid stays light.
      png = await screenshotFrame(
        { width: item.width, height: Math.min(item.height, 1200), html: item.html, background: item.background },
        tokens,
        item.width > 800 ? 0.5 : 1,
      );
      await library.storeThumb(item.hash, png);
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(png);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Thumbnail failed' });
  }
});

app.post('/api/library', async (req, res) => {
  const parsed = z
    .object({
      category: z.enum(LIBRARY_CATEGORIES),
      name: z.string().min(1).max(80),
      html: z.string().min(1).max(2_000_000),
      width: z.number().min(20).max(4000),
      height: z.number().min(20).max(8000),
      background: z.string().max(200).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  res.json(await library.save(parsed.data));
});

app.delete('/api/library', async (req, res) => {
  const ok = await library.remove(String(req.query.id ?? ''));
  res.status(ok ? 200 : 404).json({ ok });
});

// Ship: export frames as code (React component download, or a folder of HTML pages / React components).
const shipConfigFile = path.join(WORKSPACE_DIR, '.mache-ship.json');

app.get('/api/frames/:id/export.tsx', async (req, res) => {
  const frame = await storage.getFrame(String(req.params.id));
  if (!frame) return void res.status(404).json({ error: 'Frame not found' });
  const name = componentName(frame.name);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="${name}.tsx"`);
  res.send(frameToReact(frame, { name }));
});

app.get('/api/ship/config', async (_req, res) => {
  try {
    res.json(JSON.parse(await fs.readFile(shipConfigFile, 'utf8')));
  } catch {
    res.json({ dir: path.join(path.dirname(WORKSPACE_DIR), 'ship'), format: 'html' });
  }
});

app.post('/api/ship', async (req, res) => {
  const parsed = z
    .object({
      frameIds: z.array(z.string()).min(1).max(200),
      format: z.enum(['html', 'react']),
      dir: z.string().min(1).max(1000),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const dir = parsed.data.dir.replace(/^~(?=$|\/)/, os.homedir());
  if (!path.isAbsolute(dir)) return void res.status(400).json({ error: 'Use an absolute folder path' });
  // Never write into the workspace itself: shipped files would show up as frames.
  const rel = path.relative(storage.workspaceDir, path.resolve(dir));
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return void res.status(400).json({ error: 'Pick a folder outside the workspace' });
  }
  try {
    const canvas = await storage.getCanvas();
    const byId = new Map(canvas.frames.map((f) => [f.id, f]));
    const frames = parsed.data.frameIds.map((id) => byId.get(id)).filter((f): f is Frame => Boolean(f));
    if (frames.length === 0) return void res.status(404).json({ error: 'No frames found' });
    const result = await shipFrames({
      frames,
      format: parsed.data.format,
      dir,
      tokens: await storage.getTokens(),
      assetsDir: path.join(storage.workspaceDir, 'assets'),
    });
    await fs.writeFile(shipConfigFile, JSON.stringify({ dir, format: parsed.data.format }, null, 2));
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Ship failed' });
  }
});

// Standalone HTML: the frame with its tokens, background and fonts, ready to open or ship.
app.get('/api/frames/:id/export.html', async (req, res) => {
  const frame = await storage.getFrame(String(req.params.id));
  if (!frame) return void res.status(404).json({ error: 'Frame not found' });
  const tokens = await storage.getTokens();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${frame.id}.html"`);
  // Standalone means standalone: uploaded images are inlined.
  let html = frame.html;
  for (const m of new Set(Array.from(html.matchAll(/\/api\/assets\/([\w.-]+)/g), (x) => x[1]))) {
    try {
      const data = await fs.readFile(path.join(storage.workspaceDir, 'assets', path.basename(m)));
      const ext = m.split('.').pop() ?? 'png';
      const mime =
        ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : /^(woff2?|otf|ttf)$/.test(ext) ? `font/${ext}` : `image/${ext}`;
      html = html.split(`/api/assets/${m}`).join(`data:${mime};base64,${data.toString('base64')}`);
    } catch {
      // leave missing assets as they are
    }
  }
  res.send(buildDocument(tokens, html, frame.background, frame.name));
});

// Comments / Object Annotations
app.post('/api/comments', async (req, res) => {
  const parsed = z
    .object({
      pageId: z.string().optional(),
      frameId: z.string().optional(),
      x: z.number(),
      y: z.number(),
      relX: z.number().optional(),
      relY: z.number().optional(),
      selector: z.string().optional(),
      elementTag: z.string().optional(),
      elementHtml: z.string().max(20000).optional(),
      text: z.string().min(1),
      author: z.string().optional(),
      status: z.enum(['open', 'queued', 'running', 'resolved', 'error']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const pin = await storage.addComment(parsed.data);
  broadcast({ type: 'comment:upsert', payload: pin });
  if (pin.status === 'queued') {
    broadcast({
      type: 'agent:activity',
      payload: { tool: 'feedback', summary: `Queued: "${pin.text.slice(0, 40)}"`, timestamp: Date.now() },
    });
  }
  res.status(201).json(pin);
});

app.patch('/api/comments/:id', async (req, res) => {
  const parsed = z
    .object({
      text: z.string().optional(),
      resolved: z.boolean().optional(),
      status: z.enum(['open', 'queued', 'running', 'resolved', 'error']).optional(),
      reply: z.string().optional(),
      error: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const pin = await storage.updateComment(String(req.params.id), parsed.data);
  if (!pin) return void res.status(404).json({ error: 'Comment not found' });
  broadcast({ type: 'comment:upsert', payload: pin });
  res.json(pin);
});

app.post('/api/comments/:id/run', async (req, res) => {
  const id = String(req.params.id);
  const comment = await storage.getComment(id);
  if (!comment) return void res.status(404).json({ error: 'Comment not found' });
  if (!comment.frameId) {
    return void res.status(400).json({ error: 'Pin the annotation on a frame so AI knows what to edit.' });
  }
  const frame = await storage.getFrame(comment.frameId);
  if (!frame) return void res.status(404).json({ error: 'Target frame not found' });

  const running = await storage.updateComment(id, { status: 'running', error: '' });
  if (running) broadcast({ type: 'comment:upsert', payload: running });
  const streamLabel = comment.text.slice(0, 48);
  broadcast({
    type: 'frame:agent-active',
    payload: { id: frame.id, label: streamLabel },
  });
  broadcast({
    type: 'agent:activity',
    payload: { tool: 'mache-ai', summary: `Applying note to "${frame.name}"…`, timestamp: Date.now() },
  });

  const reqStart = Date.now();
  let stream: ReturnType<typeof createStreamSession> | null = null;
  try {
    const [tokens, designMd, pageContext] = await Promise.all([
      storage.getTokens(),
      storage.getDesignMd(),
      comment.selector ? Promise.resolve('') : pageContextFor(frame.pageId, frame.id),
    ]);
    stream = createStreamSession(frame, streamLabel, { targetHtml: comment.elementHtml });
    const result = await runAnnotationWithAi({
      workspaceDir: storage.workspaceDir,
      frame,
      tokens,
      designMd,
      pageContext,
      onProgress: stream.onProgress,
      comment,
    });
    const saveStart = Date.now();
    broadcast({ type: 'frame:agent-active', payload: { id: null } });
    const { updated: updatedFrame, persisted } = await applyAnnotationResult(
      frame,
      result.html,
      result.newFrames,
      result.placement,
      stream.slots(),
      comment.text,
    );
    stream.end(!updatedFrame);
    const saveMs = Date.now() - saveStart;
    const totalMs = Date.now() - reqStart;

    void appendPerfLog(storage.workspaceDir, {
      ...result.perf,
      saveMs,
      totalMs,
    });

    await persisted;
    const done = await storage.updateComment(id, {
      status: 'resolved',
      resolved: true,
      reply: result.reply,
      durationMs: totalMs,
      error: '',
    });
    if (done) broadcast({ type: 'comment:upsert', payload: done });
    broadcast({
      type: 'agent:activity',
      payload: {
        tool: `${result.perf.provider.replace('-cli', '')} · ${(totalMs / 1000).toFixed(1)}s`,
        summary: result.reply.slice(0, 64),
        timestamp: Date.now(),
      },
    });
    res.json({ comment: done, frame: updatedFrame, perf: { ...result.perf, saveMs, totalMs } });
  } catch (err) {
    stream?.end(true);
    const message = err instanceof Error ? err.message : 'AI edit failed';
    const failed = await storage.updateComment(id, { status: 'error', error: message });
    if (failed) broadcast({ type: 'comment:upsert', payload: failed });
    broadcast({ type: 'frame:agent-active', payload: { id: null } });
    res.status(500).json({ error: message });
  }
});

app.delete('/api/comments/:id', async (req, res) => {
  const id = String(req.params.id);
  const deleted = await storage.deleteComment(id);
  if (!deleted) return void res.status(404).json({ error: 'Comment not found' });
  broadcast({ type: 'comment:delete', payload: { id } });
  res.json({ ok: true });
});

// Built-in AI config & performance logs
app.get('/api/ai/perf', async (_req, res) => {
  res.json(await readPerfLogs(storage.workspaceDir, 30));
});

app.get('/api/ai/config', async (_req, res) => {
  res.json({ ...(await getAiConfigSummary(storage.workspaceDir)), defaults: DEFAULT_MODELS });
});

app.put('/api/ai/config', async (req, res) => {
  const parsed = z
    .object({
      provider: z.enum([
        'command-code-cli',
        'opencode-cli',
        'claude-cli',
        'gemini-cli',
        'codex-cli',
        'openai',
        'anthropic',
        'gemini',
        'openrouter',
      ]),
      model: z.string().optional(),
      apiKey: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  const isCli = parsed.data.provider.endsWith('-cli');
  if (!isCli && (!parsed.data.apiKey || parsed.data.apiKey.trim().length < 4)) {
    return void res.status(400).json({ error: 'API key is required for this provider.' });
  }
  await saveAiConfig(storage.workspaceDir, {
    provider: parsed.data.provider,
    model: parsed.data.model?.trim() || DEFAULT_MODELS[parsed.data.provider],
    ...(parsed.data.apiKey?.trim() ? { apiKey: parsed.data.apiKey.trim() } : {}),
  });
  res.json(await getAiConfigSummary(storage.workspaceDir));
});

// Image upload (drag & drop or paste): raw body, images only, content-hashed name so re-uploads dedupe.
const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};
app.post('/api/assets', express.raw({ type: Object.keys(IMAGE_EXT), limit: '15mb' }), async (req, res) => {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const ext = IMAGE_EXT[type];
  if (!ext || !Buffer.isBuffer(req.body) || req.body.length === 0) {
    return void res.status(400).json({ error: 'Send an image (png, jpg, webp, gif, svg or avif) up to 15 MB' });
  }
  const hash = crypto.createHash('sha1').update(req.body).digest('hex').slice(0, 16);
  const name = `${hash}.${ext}`;
  const dir = path.join(storage.workspaceDir, 'assets');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), req.body);
  res.json({ url: `/api/assets/${name}`, name });
});

// Static workspace assets (e.g. extracted taste hero screenshots)
app.get('/api/assets/:file', (req, res) => {
  const safe = path.basename(String(req.params.file));
  // Uploaded SVGs must never run script if opened directly.
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(storage.workspaceDir, 'assets', safe), { dotfiles: 'allow' });
});

// Taste Extractor
app.post('/api/taste/extract-url', async (req, res) => {
  const parsed = z
    .object({
      url: z.string().min(3),
      applyTokens: z.boolean().optional().default(true),
      deepAi: z.boolean().optional().default(true),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  try {
    const digest = await extractTasteFromUrl(parsed.data.url, storage.workspaceDir);
    const saved = await materializeTaste(digest, parsed.data.applyTokens);

    if (parsed.data.deepAi && saved.pageId) {
      const pageId = saved.pageId;
      const ground = saved.colors.find((c) => c.role === 'ground')?.hex ?? '#ffffff';
      const placeholderHtml = `<style>html,body{margin:0;height:100vh;display:grid;place-items:center;background:${ground};color:#888;font-family:Inter,sans-serif;font-size:13px;}</style><div>Drafting with AI…</div>`;
      // Below everything the taste board already holds (a tall palette pushes its second row down).
      const onPage = (await storage.getCanvas()).frames.filter((f) => f.pageId === pageId);
      const rowY = Math.max(1220, ...onPage.map((f) => f.y + f.height + 80));

      const sigFrame = await storage.createFrame({
        pageId,
        name: `Signature · ${saved.title}`,
        x: 60,
        y: rowY,
        width: 760,
        height: 460,
        background: ground,
        html: placeholderHtml,
      });
      const appFrame = await storage.createFrame({
        pageId,
        name: `Application · ${saved.title}`,
        x: 860,
        y: rowY,
        width: 480,
        height: 400,
        background: ground,
        html: placeholderHtml,
      });
      broadcast({ type: 'frame:upsert', payload: sigFrame });
      broadcast({ type: 'frame:upsert', payload: appFrame });
      broadcast({ type: 'frame:agent-active', payload: { id: sigFrame.id, label: 'Drafting Signature & Application…' } });

      // Run AI synthesis in background so user watches the Paper-style animation live!
      // Each piece streams into its own frame as it's written.
      const streamTo = (f: typeof sigFrame) => {
        let last = 0;
        return (html: string) => {
          const now = Date.now();
          if (now - last < STREAM_THROTTLE_MS || html.length < 120) return;
          last = now;
          broadcast({
            type: 'frame:stream',
            payload: { key: f.id, frameId: f.id, pageId: f.pageId, x: f.x, y: f.y, width: f.width, height: f.height, name: f.name, background: f.background ?? '#ffffff', html },
          });
        };
      };
      synthesizeTastePieces(storage.workspaceDir, saved, { onSignature: streamTo(sigFrame), onApplication: streamTo(appFrame) })
        .then(async ({ signatureHtml, applicationHtml }) => {
          broadcast({ type: 'frame:agent-active', payload: { id: null } });
          broadcast({ type: 'frame:stream-end', payload: { keys: [sigFrame.id, appFrame.id] } });
          const upSig = await storage.updateFrame(sigFrame.id, { html: signatureHtml });
          const upApp = await storage.updateFrame(appFrame.id, { html: applicationHtml });
          if (upSig) broadcast({ type: 'frame:upsert', payload: upSig, source: 'agent' });
          if (upApp) broadcast({ type: 'frame:upsert', payload: upApp, source: 'agent' });
          broadcast({
            type: 'agent:activity',
            payload: { tool: 'taste-ai', summary: `Built Signature & Application for ${saved.title}`, timestamp: Date.now() },
          });
        })
        .catch(() => {
          broadcast({ type: 'frame:agent-active', payload: { id: null } });
          broadcast({ type: 'frame:stream-end', payload: { keys: [sigFrame.id, appFrame.id] } });
        });
    }

    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Taste extraction failed' });
  }
});

app.post('/api/taste/extract-image', async (req, res) => {
  const parsed = z
    .object({
      title: z.string().min(1),
      colors: z.array(z.object({ hex: z.string(), share: z.number() })).min(1),
      applyTokens: z.boolean().optional().default(true),
    })
    .safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
  try {
    const digest = buildTasteFromImage(parsed.data);
    const saved = await materializeTaste(digest, parsed.data.applyTokens);
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Taste extraction failed' });
  }
});

// MCP endpoint (Streamable HTTP)
const mcpHandler = createMcpHandler(storage, broadcast, materializeTaste);
app.post('/mcp', mcpHandler);
app.get('/mcp', (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. Use POST for stateless MCP requests.' },
    id: null,
  });
});

// Production static files
if (process.env.NODE_ENV === 'production') {
  const distDir = path.resolve(rootDir, 'dist');
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

setAssetBase(`http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/`);
server.listen(PORT, HOST, () => {
  console.log(`${APP_NAME} server listening on http://${HOST}:${PORT}`);
  console.log(`  MCP endpoint : http://localhost:${PORT}/mcp`);
  console.log(`  Workspace    : ${storage.workspaceDir}`);
});

void warmCommandCodeDaemon(storage.workspaceDir);

// Flush queued disk writes and stop the Command Code daemons before exiting, so no edit is lost and no CLI is orphaned.
const shutdown = async () => {
  await Promise.allSettled([storage.flush(), shutdownCommandCodeDaemon()]);
  process.exit(0);
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
