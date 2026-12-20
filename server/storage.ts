import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CanvasMeta,
  CanvasStatePayload,
  CommentPin,
  Frame,
  FrameMeta,
  PageMeta,
  TasteDigest,
} from '../shared/types.js';

const DEFAULT_TOKENS = `/* Shared design tokens injected into every frame.
 * Edit here, in your code editor, or via the MCP \`update_tokens\` tool. */
:root {
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;

  --surface: #ffffff;
  --surface-muted: #f5f4f0;
  --ink: #161614;
  --ink-muted: #66655e;
  --border: rgba(22, 22, 20, 0.1);
  --accent: #d94e28;
  --accent-soft: #fdece6;
  --radius-md: 12px;
  --radius-lg: 20px;
}

* { box-sizing: border-box; }

html, body {
  margin: 0;
  padding: 0;
  font-family: var(--font-sans);
  color: var(--ink);
  background: transparent;
  -webkit-font-smoothing: antialiased;
}
`;

const DEFAULT_DESIGN_MD = `# DESIGN.md

## Feels
Warm, tactile drafting-paper studio; sharp hairlines, restrained accent, real web primitives.

## Rules
- Keep every frame as clean, readable HTML/CSS sharing \`tokens.css\`.
- Prefer semantic CSS variables (\`--surface\`, \`--ink\`, \`--accent\`) over hardcoded colors.
- Use \`1px\` translucent hairlines (\`var(--border)\`) instead of heavy drop shadows.
- Run **Extract Taste** on a URL or image to populate measured tokens and rules automatically.
`;

const STARTER_EMPTY_HTML = `<style>
  .frame {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 32px;
    text-align: center;
    color: var(--ink-muted);
    background: var(--surface);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 18px;
    font-weight: 600;
    color: var(--ink);
    letter-spacing: -0.02em;
  }
  p { margin: 0; font-size: 13px; }
</style>
<div class="frame">
  <div>
    <h2>New Frame</h2>
    <p>Double-click to inspect elements, edit HTML on the right, or ask an MCP agent.</p>
  </div>
</div>
`;

function sanitizeId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `item-${crypto.randomBytes(3).toString('hex')}`;
}

export class FileStorage {
  readonly workspaceDir: string;
  readonly framesDir: string;
  readonly canvasFile: string;
  readonly tokensFile: string;
  readonly designMdFile: string;
  readonly tasteFile: string;
  readonly tastesDir: string;

  private lastInternalWrite = 0;
  private writeQueue: Promise<unknown> = Promise.resolve();

  // In-memory read caches: invalidated by internal mutations and by external file watcher events.
  private metaCache: CanvasMeta | null = null;
  private frameHtmlCache = new Map<string, string>();
  private tokensCache: string | null = null;
  private designMdCache: string | null = null;
  private tasteCache: TasteDigest | null | undefined = undefined;
  private pageTasteCache = new Map<string, TasteDigest | null>();
  private version = 0;
  private pendingFrameWrites = new Map<string, number>();

  /** Serialize read-modify-write cycles on canvas.json so concurrent requests don't drop updates. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  /** Wait for all queued disk writes to finish (used by graceful shutdown and tests). */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  /**
   * True when a frame file on disk differs from what the server holds and no server write for it is pending:
   * an IDE or agent edited it. Used inside the "just wrote" window, where the watcher can't tell writes apart.
   */
  async isExternalFrameEdit(changedPath: string): Promise<boolean> {
    const resolved = path.resolve(changedPath);
    if (!resolved.startsWith(`${this.framesDir}${path.sep}`) || !resolved.endsWith('.html')) return false;
    const id = path.basename(resolved, '.html');
    if (this.pendingFrameWrites.has(id)) return false;
    const cached = this.frameHtmlCache.get(id);
    if (cached === undefined) return false;
    const disk = await fs.readFile(resolved, 'utf8').catch(() => null);
    return disk !== null && disk !== cached;
  }

  /** Monotonic counter bumped whenever canvas frames, pages, or taste change. */
  getVersion(): number {
    return this.version;
  }

  /**
   * Drop cached files after an external disk edit (e.g. from chokidar).
   * Pass a changed file path to invalidate narrowly, or omit to clear all caches.
   */
  invalidateCache(changedPath?: string): void {
    if (!changedPath) {
      this.metaCache = null;
      this.frameHtmlCache.clear();
      this.tokensCache = null;
      this.designMdCache = null;
      this.tasteCache = undefined;
      this.pageTasteCache.clear();
      this.version += 1;
      return;
    }
    const resolved = path.resolve(changedPath);
    if (resolved === this.tokensFile) {
      this.tokensCache = null;
    } else if (resolved === this.designMdFile) {
      this.designMdCache = null;
    } else if (resolved === this.canvasFile) {
      this.metaCache = null;
      this.version += 1;
    } else if (resolved === this.tasteFile || resolved.startsWith(`${this.tastesDir}${path.sep}`)) {
      this.tasteCache = undefined;
      this.pageTasteCache.clear();
      this.version += 1;
    } else if (resolved.startsWith(`${this.framesDir}${path.sep}`) && resolved.endsWith('.html')) {
      const id = path.basename(resolved, '.html');
      this.frameHtmlCache.delete(id);
      this.version += 1;
    } else {
      this.metaCache = null;
      this.frameHtmlCache.clear();
      this.tokensCache = null;
      this.designMdCache = null;
      this.tasteCache = undefined;
      this.pageTasteCache.clear();
      this.version += 1;
    }
  }

  constructor(workspaceDir: string) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.framesDir = path.join(this.workspaceDir, 'frames');
    this.canvasFile = path.join(this.workspaceDir, 'canvas.json');
    this.tokensFile = path.join(this.workspaceDir, 'tokens.css');
    this.designMdFile = path.join(this.workspaceDir, 'DESIGN.md');
    this.tasteFile = path.join(this.workspaceDir, 'taste.json');
    this.tastesDir = path.join(this.workspaceDir, 'tastes');
  }

  wasRecentlyWrittenByServer(windowMs = 400): boolean {
    return Date.now() - this.lastInternalWrite < windowMs;
  }

  private markWrite(): void {
    this.lastInternalWrite = Date.now();
  }

  private framePath(id: string): string {
    return path.join(this.framesDir, `${path.basename(id)}.html`);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.framesDir, { recursive: true });

    try {
      await fs.access(this.tokensFile);
    } catch {
      this.markWrite();
      await fs.writeFile(this.tokensFile, DEFAULT_TOKENS, 'utf8');
    }

    try {
      await fs.access(this.designMdFile);
    } catch {
      this.markWrite();
      await fs.writeFile(this.designMdFile, DEFAULT_DESIGN_MD, 'utf8');
    }

    try {
      await fs.access(this.canvasFile);
      // Migrate v1 -> v2 if needed
      const meta = await this.readMeta();
      await this.writeMeta(meta);
    } catch {
      const initialMeta: CanvasMeta = {
        version: 2,
        name: 'Untitled Canvas',
        pages: [{ id: 'main', name: 'Page 1' }],
        frames: [],
        comments: [],
      };
      await this.writeMeta(initialMeta);
    }
  }

  private async readMeta(): Promise<CanvasMeta> {
    if (this.metaCache) return this.metaCache;
    const raw = await fs.readFile(this.canvasFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CanvasMeta> & { version?: number };
    const pages: PageMeta[] =
      parsed.pages && parsed.pages.length > 0 ? parsed.pages : [{ id: 'main', name: 'Page 1' }];
    const defaultPageId = pages[0].id;
    const frames: FrameMeta[] = (parsed.frames ?? []).map((f) => ({
      ...f,
      pageId: f.pageId ?? defaultPageId,
    }));
    const comments: CommentPin[] = (parsed.comments ?? []).map((c) => ({
      ...c,
      pageId: c.pageId ?? defaultPageId,
      status: c.status ?? (c.resolved ? 'resolved' : 'open'),
      resolved: c.resolved ?? c.status === 'resolved',
    }));
    this.metaCache = {
      version: 2,
      name: parsed.name ?? 'Untitled Canvas',
      pages,
      frames,
      comments,
    };
    return this.metaCache;
  }

  private async writeMeta(meta: CanvasMeta): Promise<void> {
    this.metaCache = meta;
    this.markWrite();
    const tmp = `${this.canvasFile}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.canvasFile);
    this.markWrite();
  }

  private async readFrameHtml(id: string, fallback = ''): Promise<string> {
    const cached = this.frameHtmlCache.get(id);
    if (cached !== undefined) return cached;
    try {
      const html = await fs.readFile(this.framePath(id), 'utf8');
      this.frameHtmlCache.set(id, html);
      return html;
    } catch {
      return fallback;
    }
  }

  async getTokens(): Promise<string> {
    if (this.tokensCache !== null) return this.tokensCache;
    const val = await fs.readFile(this.tokensFile, 'utf8').catch(() => '');
    this.tokensCache = val;
    return val;
  }

  async updateTokens(tokens: string): Promise<string> {
    this.tokensCache = tokens;
    this.markWrite();
    await fs.writeFile(this.tokensFile, tokens, 'utf8');
    this.markWrite();
    return tokens;
  }

  async getDesignMd(): Promise<string> {
    if (this.designMdCache !== null) return this.designMdCache;
    const val = await fs.readFile(this.designMdFile, 'utf8').catch(() => '');
    this.designMdCache = val;
    return val;
  }

  async updateDesignMd(designMd: string): Promise<string> {
    this.designMdCache = designMd;
    this.markWrite();
    await fs.writeFile(this.designMdFile, designMd, 'utf8');
    this.markWrite();
    return designMd;
  }

  async getTaste(): Promise<TasteDigest | null> {
    if (this.tasteCache !== undefined) return this.tasteCache;
    try {
      const raw = await fs.readFile(this.tasteFile, 'utf8');
      const parsed = JSON.parse(raw) as TasteDigest;
      this.tasteCache = parsed;
      return parsed;
    } catch {
      this.tasteCache = null;
      return null;
    }
  }

  async saveTaste(digest: TasteDigest): Promise<TasteDigest> {
    this.tasteCache = digest;
    if (digest.pageId) this.pageTasteCache.set(digest.pageId, digest);
    this.version += 1;
    this.markWrite();
    await fs.writeFile(this.tasteFile, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
    if (digest.pageId) {
      // Keep every page's digest: taste.json only holds the latest extraction.
      await fs.mkdir(this.tastesDir, { recursive: true });
      await fs.writeFile(this.pageTastePath(digest.pageId), `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
    }
    this.markWrite();
    return digest;
  }

  private pageTastePath(pageId: string): string {
    return path.join(this.tastesDir, `${path.basename(pageId)}.json`);
  }

  /** The taste digest extracted onto a given page, if any. */
  async getTasteForPage(pageId: string): Promise<TasteDigest | null> {
    if (this.pageTasteCache.has(pageId)) return this.pageTasteCache.get(pageId) ?? null;
    let found: TasteDigest | null = null;
    try {
      found = JSON.parse(await fs.readFile(this.pageTastePath(pageId), 'utf8')) as TasteDigest;
    } catch {
      const latest = await this.getTaste();
      found = latest?.pageId === pageId ? latest : null;
    }
    this.pageTasteCache.set(pageId, found);
    return found;
  }

  async getCanvas(): Promise<CanvasStatePayload> {
    const [meta, tokens, designMd, taste] = await Promise.all([
      this.readMeta(),
      this.getTokens(),
      this.getDesignMd(),
      this.getTaste(),
    ]);

    const frames: Frame[] = await Promise.all(
      meta.frames.map(async (f) => {
        const html = await this.readFrameHtml(f.id, STARTER_EMPTY_HTML);
        return { ...f, html };
      }),
    );

    return {
      name: meta.name,
      workspaceDir: this.workspaceDir,
      tokens,
      designMd,
      pages: meta.pages,
      frames: frames.sort((a, b) => a.zIndex - b.zIndex),
      comments: meta.comments,
      taste,
    };
  }

  async getFrame(id: string): Promise<Frame | null> {
    const meta = await this.readMeta();
    const found = meta.frames.find((f) => f.id === id);
    if (!found) return null;
    const html = await this.readFrameHtml(found.id, '');
    return { ...found, html };
  }

  async createPage(name: string, id?: string): Promise<PageMeta> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const base = sanitizeId(id ?? name);
      let pageId = base;
      let i = 2;
      while (meta.pages.some((p) => p.id === pageId)) {
        pageId = `${base}-${i++}`;
      }
      const page: PageMeta = { id: pageId, name: name.trim() || `Page ${meta.pages.length + 1}` };
      meta.pages.push(page);
      this.version += 1;
      await this.writeMeta(meta);
      return page;
    });
  }

  async renamePage(id: string, name: string): Promise<PageMeta[]> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      meta.pages = meta.pages.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
      this.version += 1;
      await this.writeMeta(meta);
      return meta.pages;
    });
  }

  async deletePage(id: string): Promise<PageMeta[]> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      if (meta.pages.length <= 1) return meta.pages;
      const removedFrames = meta.frames.filter((f) => f.pageId === id);
      meta.pages = meta.pages.filter((p) => p.id !== id);
      meta.frames = meta.frames.filter((f) => f.pageId !== id);
      meta.comments = meta.comments.filter((c) => c.pageId !== id);
      for (const f of removedFrames) this.frameHtmlCache.delete(f.id);
      this.pageTasteCache.delete(id);
      this.version += 1;
      await this.writeMeta(meta);
      await Promise.all(removedFrames.map((f) => fs.unlink(this.framePath(f.id)).catch(() => undefined)));
      await fs.unlink(this.pageTastePath(id)).catch(() => undefined);
      return meta.pages;
    });
  }

  async createFrame(input: {
    id?: string;
    pageId?: string;
    name?: string;
    caption?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    background?: string;
    shader?: FrameMeta['shader'];
    html?: string;
  }): Promise<Frame> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const pageId = input.pageId && meta.pages.some((p) => p.id === input.pageId)
        ? input.pageId
        : meta.pages[0].id;

      const baseId = sanitizeId(input.id ?? input.name ?? `frame-${meta.frames.length + 1}`);
      let id = baseId;
      let suffix = 2;
      while (meta.frames.some((f) => f.id === id)) {
        id = `${baseId}-${suffix++}`;
      }

      const pageFrames = meta.frames.filter((f) => f.pageId === pageId);
      const maxZ = pageFrames.reduce((acc, f) => Math.max(acc, f.zIndex), 0);
      const rightmost = pageFrames.reduce((acc, f) => Math.max(acc, f.x + f.width), 20);

      const frameMeta: FrameMeta = {
        id,
        pageId,
        name: input.name?.trim() || `Frame ${pageFrames.length + 1}`,
        ...(input.caption !== undefined ? { caption: input.caption } : {}),
        x: Math.round(input.x ?? rightmost + 60),
        y: Math.round(input.y ?? 80),
        width: Math.max(120, Math.round(input.width ?? 480)),
        height: Math.max(100, Math.round(input.height ?? 360)),
        zIndex: maxZ + 1,
        background: input.background ?? '#ffffff',
        ...(input.shader !== undefined ? { shader: input.shader } : {}),
      };

      const html = input.html ?? STARTER_EMPTY_HTML;
      this.frameHtmlCache.set(id, html);
      this.version += 1;
      this.markWrite();
      await fs.writeFile(this.framePath(id), html, 'utf8');
      meta.frames.push(frameMeta);
      await this.writeMeta(meta);

      return { ...frameMeta, html };
    });
  }

  async duplicateFrame(id: string): Promise<Frame | null> {
    const source = await this.getFrame(id);
    if (!source) return null;
    return this.createFrame({
      pageId: source.pageId,
      name: `${source.name} Copy`,
      x: source.x + 40,
      y: source.y + 40,
      width: source.width,
      height: source.height,
      background: source.background,
      shader: source.shader ?? undefined,
      html: source.html,
    });
  }

  private applyFrameMetaPatch(current: FrameMeta, patch: Partial<Omit<Frame, 'id'>>): { updatedMeta: FrameMeta; metaChanged: boolean } {
    const updatedMeta: FrameMeta = {
      ...current,
      ...(patch.pageId !== undefined ? { pageId: patch.pageId } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.caption !== undefined ? { caption: patch.caption } : {}),
      ...(patch.x !== undefined ? { x: Math.round(patch.x) } : {}),
      ...(patch.y !== undefined ? { y: Math.round(patch.y) } : {}),
      ...(patch.width !== undefined ? { width: Math.max(120, Math.round(patch.width)) } : {}),
      ...(patch.height !== undefined ? { height: Math.max(100, Math.round(patch.height)) } : {}),
      ...(patch.zIndex !== undefined ? { zIndex: patch.zIndex } : {}),
      ...(patch.background !== undefined ? { background: patch.background } : {}),
      ...(patch.shader !== undefined ? { shader: patch.shader } : {}),
    };
    const metaChanged =
      updatedMeta.pageId !== current.pageId ||
      updatedMeta.name !== current.name ||
      updatedMeta.caption !== current.caption ||
      updatedMeta.x !== current.x ||
      updatedMeta.y !== current.y ||
      updatedMeta.width !== current.width ||
      updatedMeta.height !== current.height ||
      updatedMeta.zIndex !== current.zIndex ||
      updatedMeta.background !== current.background ||
      JSON.stringify(updatedMeta.shader ?? null) !== JSON.stringify(current.shader ?? null);
    return { updatedMeta, metaChanged };
  }

  /**
   * Update a frame in memory immediately so callers can broadcast pixels right away, while queueing
   * the disk write onto `writeQueue` in strict order so no write is ever lost or reordered.
   */
  async updateFrameDeferred(
    id: string,
    patch: Partial<Omit<Frame, 'id'>>,
  ): Promise<{ frame: Frame; persisted: Promise<void> } | null> {
    const meta = await this.readMeta();
    const index = meta.frames.findIndex((f) => f.id === id);
    if (index === -1) return null;

    const { updatedMeta, metaChanged } = this.applyFrameMetaPatch(meta.frames[index], patch);
    const html = patch.html !== undefined ? patch.html : await this.readFrameHtml(id, '');

    if (metaChanged) meta.frames[index] = updatedMeta;
    if (patch.html !== undefined) this.frameHtmlCache.set(id, html);
    if (metaChanged || patch.html !== undefined) {
      this.version += 1;
      this.markWrite();
    }

    if (patch.html !== undefined) this.pendingFrameWrites.set(id, (this.pendingFrameWrites.get(id) ?? 0) + 1);
    const persisted = this.withLock(async () => {
      try {
        if (metaChanged) {
          // The cache may have been dropped by an external change since: re-read and re-apply, never skip.
          const current = await this.readMeta();
          const i = current.frames.findIndex((f) => f.id === id);
          if (i !== -1) {
            current.frames[i] = this.applyFrameMetaPatch(current.frames[i], patch).updatedMeta;
            await this.writeMeta(current);
          }
        }
        if (patch.html !== undefined) {
          this.markWrite();
          await fs.writeFile(this.framePath(id), html, 'utf8');
          this.markWrite();
        }
      } finally {
        if (patch.html !== undefined) {
          const left = (this.pendingFrameWrites.get(id) ?? 1) - 1;
          if (left > 0) this.pendingFrameWrites.set(id, left);
          else this.pendingFrameWrites.delete(id);
        }
      }
    });

    return { frame: { ...updatedMeta, html }, persisted };
  }

  async updateFrame(id: string, patch: Partial<Omit<Frame, 'id'>>): Promise<Frame | null> {
    const res = await this.updateFrameDeferred(id, patch);
    if (!res) return null;
    await res.persisted;
    return res.frame;
  }

  async deleteFrame(id: string): Promise<boolean> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const next = meta.frames.filter((f) => f.id !== id);
      if (next.length === meta.frames.length) return false;
      meta.frames = next;
      this.frameHtmlCache.delete(id);
      this.version += 1;
      await this.writeMeta(meta);
      this.markWrite();
      await fs.unlink(this.framePath(id)).catch(() => undefined);
      this.markWrite();
      return true;
    });
  }

  async listComments(pageId?: string): Promise<CommentPin[]> {
    const meta = await this.readMeta();
    return pageId ? meta.comments.filter((c) => c.pageId === pageId) : meta.comments;
  }

  async addComment(input: {
    pageId?: string;
    frameId?: string;
    x: number;
    y: number;
    relX?: number;
    relY?: number;
    selector?: string;
    elementTag?: string;
    elementHtml?: string;
    text: string;
    author?: string;
    status?: CommentPin['status'];
  }): Promise<CommentPin> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const pageId = input.pageId && meta.pages.some((p) => p.id === input.pageId)
        ? input.pageId
        : meta.pages[0].id;
      const status = input.status ?? 'open';
      const pin: CommentPin = {
        id: `c-${crypto.randomBytes(4).toString('hex')}`,
        pageId,
        ...(input.frameId ? { frameId: input.frameId } : {}),
        x: Math.round(input.x),
        y: Math.round(input.y),
        ...(input.relX !== undefined ? { relX: Math.round(input.relX) } : {}),
        ...(input.relY !== undefined ? { relY: Math.round(input.relY) } : {}),
        ...(input.selector ? { selector: input.selector } : {}),
        ...(input.elementTag ? { elementTag: input.elementTag } : {}),
        ...(input.elementHtml ? { elementHtml: input.elementHtml } : {}),
        text: input.text.trim(),
        author: input.author?.trim() || 'You',
        status,
        resolved: status === 'resolved',
        createdAt: Date.now(),
      };
      meta.comments.push(pin);
      await this.writeMeta(meta);
      return pin;
    });
  }

  async getComment(id: string): Promise<CommentPin | null> {
    const meta = await this.readMeta();
    return meta.comments.find((c) => c.id === id) ?? null;
  }

  async updateComment(
    id: string,
    patch: {
      text?: string;
      resolved?: boolean;
      status?: CommentPin['status'];
      reply?: string;
      durationMs?: number;
      error?: string;
    },
  ): Promise<CommentPin | null> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const idx = meta.comments.findIndex((c) => c.id === id);
      if (idx === -1) return null;
      const curr = meta.comments[idx];
      const nextStatus =
        patch.status ?? (patch.resolved !== undefined ? (patch.resolved ? 'resolved' : 'open') : curr.status);
      meta.comments[idx] = {
        ...curr,
        ...patch,
        status: nextStatus,
        resolved: nextStatus === 'resolved',
      };
      await this.writeMeta(meta);
      return meta.comments[idx];
    });
  }

  async deleteComment(id: string): Promise<boolean> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      const next = meta.comments.filter((c) => c.id !== id);
      if (next.length === meta.comments.length) return false;
      meta.comments = next;
      await this.writeMeta(meta);
      return true;
    });
  }

  async renameCanvas(name: string): Promise<void> {
    return this.withLock(async () => {
      const meta = await this.readMeta();
      meta.name = name.trim() || 'Untitled Canvas';
      await this.writeMeta(meta);
    });
  }
}
