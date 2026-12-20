import { looksLikeNewFrames, parseStreamingFrames } from './streamParse.js';
import { sliceElementContext } from './elementContext.js';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCommandCodeDaemonPool, shutdownCommandCodeDaemon } from './ccDaemon.js';
import type { CommentPin, Frame } from '../shared/types.js';
import { rewriteKeepsOutside, scopeEdits } from './scopeGuard.js';

export type AiProvider =
  | 'command-code-cli'
  | 'opencode-cli'
  | 'claude-cli'
  | 'gemini-cli'
  | 'codex-cli'
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openrouter';

export interface AiConfig {
  provider: AiProvider;
  model: string;
  apiKey?: string;
}

export interface PerfEntry {
  timestamp: string;
  provider: AiProvider;
  model: string;
  frameId: string;
  commentId: string;
  note: string;
  promptChars: number;
  outputChars: number;
  firstByteMs: number | null;
  llmMs: number;
  parseMs: number;
  saveMs?: number;
  totalMs: number;
  ok: boolean;
  error?: string;
  /** Edits dropped by the selection scope guard (first 80 chars of each find). */
  scopeRejected?: string[];
}

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  'command-code-cli': 'deepseek/deepseek-v4.1-flash-fast',
  'opencode-cli': 'opencode/deepseek-v4.1-flash-free',
  'claude-cli': 'default',
  'gemini-cli': 'default',
  'codex-cli': 'default',
  anthropic: 'claude-sonnet-4-5-20250929',
  openai: 'gpt-4.1',
  gemini: 'gemini-2.5-flash',
  openrouter: 'anthropic/claude-sonnet-4',
};

function isCliInstalled(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let cachedLocalClis: AiProvider[] | null = null;
const aiConfigCache = new Map<string, AiConfig | null>();

export function detectLocalClis(): AiProvider[] {
  if (cachedLocalClis) return [...cachedLocalClis];
  const found: AiProvider[] = [];
  if (isCliInstalled('command-code')) found.push('command-code-cli');
  if (isCliInstalled('opencode')) found.push('opencode-cli');
  if (isCliInstalled('claude')) found.push('claude-cli');
  if (isCliInstalled('gemini')) found.push('gemini-cli');
  if (isCliInstalled('codex')) found.push('codex-cli');
  cachedLocalClis = found;
  return [...found];
}

export function invalidateAiConfigCache(workspaceDir?: string): void {
  if (workspaceDir) aiConfigCache.delete(path.resolve(workspaceDir));
  else aiConfigCache.clear();
}

function isCliProvider(provider: AiProvider): boolean {
  return provider.endsWith('-cli');
}

function configPath(workspaceDir: string): string {
  return path.join(workspaceDir, '.mache-ai.json');
}

function perfLogPath(workspaceDir: string): string {
  return path.join(workspaceDir, '.mache-perf.jsonl');
}

export async function appendPerfLog(workspaceDir: string, entry: PerfEntry): Promise<void> {
  await fs.appendFile(perfLogPath(workspaceDir), `${JSON.stringify(entry)}\n`, 'utf8').catch(() => undefined);
}

export async function readPerfLogs(workspaceDir: string, limit = 30): Promise<{
  entries: PerfEntry[];
  summary: Record<string, { runs: number; avgTotalMs: number; avgFirstByteMs: number | null; avgLlmMs: number }>;
}> {
  try {
    const raw = await fs.readFile(perfLogPath(workspaceDir), 'utf8');
    const all = raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as PerfEntry);

    const groups = new Map<string, PerfEntry[]>();
    for (const e of all) {
      if (!e.ok) continue;
      const key = `${e.provider} · ${e.model}`;
      const list = groups.get(key) ?? [];
      list.push(e);
      groups.set(key, list);
    }

    const summary: Record<string, { runs: number; avgTotalMs: number; avgFirstByteMs: number | null; avgLlmMs: number }> = {};
    for (const [key, list] of groups.entries()) {
      const avg = (nums: number[]) => Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
      const ttfbs = list.map((e) => e.firstByteMs).filter((n): n is number => n !== null);
      summary[key] = {
        runs: list.length,
        avgTotalMs: avg(list.map((e) => e.totalMs)),
        avgFirstByteMs: ttfbs.length ? avg(ttfbs) : null,
        avgLlmMs: avg(list.map((e) => e.llmMs)),
      };
    }

    return { entries: all.slice(-limit).reverse(), summary };
  } catch {
    return { entries: [], summary: {} };
  }
}

export async function loadAiConfig(workspaceDir: string): Promise<AiConfig | null> {
  const key = path.resolve(workspaceDir);
  if (aiConfigCache.has(key)) return aiConfigCache.get(key) ?? null;

  let resolved: AiConfig | null = null;
  try {
    const raw = await fs.readFile(configPath(workspaceDir), 'utf8');
    const parsed = JSON.parse(raw) as Partial<AiConfig>;
    if (parsed.provider && (isCliProvider(parsed.provider) || parsed.apiKey)) {
      resolved = {
        provider: parsed.provider,
        model: parsed.model || DEFAULT_MODELS[parsed.provider],
        apiKey: parsed.apiKey,
      };
    }
  } catch {
    // fallback below
  }

  if (!resolved) {
    if (process.env.ANTHROPIC_API_KEY) {
      resolved = { provider: 'anthropic', model: process.env.MACHE_MODEL || DEFAULT_MODELS.anthropic, apiKey: process.env.ANTHROPIC_API_KEY };
    } else if (process.env.OPENAI_API_KEY) {
      resolved = { provider: 'openai', model: process.env.MACHE_MODEL || DEFAULT_MODELS.openai, apiKey: process.env.OPENAI_API_KEY };
    } else if (process.env.GEMINI_API_KEY) {
      resolved = { provider: 'gemini', model: process.env.MACHE_MODEL || DEFAULT_MODELS.gemini, apiKey: process.env.GEMINI_API_KEY };
    } else if (process.env.OPENROUTER_API_KEY) {
      resolved = { provider: 'openrouter', model: process.env.MACHE_MODEL || DEFAULT_MODELS.openrouter, apiKey: process.env.OPENROUTER_API_KEY };
    } else {
      const clis = detectLocalClis();
      if (clis.length > 0) {
        resolved = { provider: clis[0], model: DEFAULT_MODELS[clis[0]] };
      }
    }
  }

  aiConfigCache.set(key, resolved);
  return resolved;
}

export async function saveAiConfig(workspaceDir: string, cfg: AiConfig): Promise<void> {
  await fs.writeFile(configPath(workspaceDir), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  aiConfigCache.set(path.resolve(workspaceDir), cfg);
}

export async function getAiConfigSummary(workspaceDir: string): Promise<{
  configured: boolean;
  provider?: AiProvider;
  model?: string;
  availableClis: AiProvider[];
}> {
  const [cfg, availableClis] = await Promise.all([loadAiConfig(workspaceDir), Promise.resolve(detectLocalClis())]);
  if (!cfg) return { configured: false, availableClis };
  return { configured: true, provider: cfg.provider, model: cfg.model, availableClis };
}

const NO_TOOLS_RULE =
  'CRITICAL: Do NOT call any tools, do NOT read/write files, do NOT run commands, and do NOT write any intro text like "I will check...". All context is already inline below. Start your response with { and end with }.';

export interface NewFrameSpec {
  name: string;
  html: string;
  background?: string;
  width?: number;
  height?: number;
}

export type NewFramePlacement = 'right' | 'below';

const PAGE_CONTEXT_RULE = `PAGE CONTEXT (when given) is this canvas page's brand guide and reference frames. It is the source of truth: use its exact hex colors, font families (put any listed font links in a <link> tag at the top of the HTML), type scale, radii and button/component styles. It overrides generic tokens.css values such as --accent. If a reference is an image you cannot see, rely on the brand guide. A font family with no font link that is not a system font is a proprietary face you cannot load: use the linked font closest to it instead.`;

const MAX_NEW_FRAMES = 6;
// Creating whole frames produces far more output than a patch.
const ANNOTATION_TIMEOUT_MS = 180_000;

function buildSystemPrompt(width: number, hasPageContext: boolean): string {
  return `You work on one HTML/CSS design frame. Decide what the user's note asks for:
A) change THIS frame, or B) create NEW frames (more/extra/next/another screens, pages, sections, steps or variants, in any language, e.g. "create 2 more after this hero", "cria mais 2 screens").
${NO_TOOLS_RULE}
A) Prefer minimal exact search/replace patches (fastest):
{"edits":[{"find":"exact substring from HTML","replace":"replacement"}],"reply":"1 short sentence in the user's language"}
Only if replacing most of the frame:
{"html":"<full updated body HTML/CSS>","reply":"1 short sentence in the user's language"}
Each "find" must match the HTML verbatim.
B) Leave this frame untouched and return:
{"placement":"right","frames":[{"name":"2-3 word title","background":"#hex","width":${width},"height":680,"html":"<style>...</style><div>...</div>"}],"reply":"1 short sentence in the user's language"}
Return exactly the number of frames requested (default 1, max ${MAX_NEW_FRAMES}). Each is a complete standalone frame with its own new content — never a copy of this frame. Default width ${width}px; use 390 for mobile/phone screens, 1280 for wide desktop. "placement" is "below" if the user asks for the frames under/below this one, else "right".
SELECTION: when the user message has a TARGET ELEMENT, the note is about that element only. Use mode A with "edits" whose "find" text is copied from inside the TARGET ELEMENT snippet. Never change other elements, the page wrapper or CSS rules for classes used elsewhere; to restyle the target, add a new class to it (e.g. "sel-dots") and append rules for that class just before </style>. "this", "este", "esta", "aqui" mean the target.
Visual language: ${hasPageContext ? 'follow PAGE CONTEXT when given, otherwise continue this frame\'s fonts, colors, spacing and components.' : 'continue this frame\'s fonts, colors, spacing and components.'}${hasPageContext ? `\n${PAGE_CONTEXT_RULE}` : ''}`;
}

function buildElementSystemPrompt(hasPageContext: boolean, hasStyleBlock: boolean): string {
  return `You edit ONE selected HTML/CSS element inside a design frame.
${NO_TOOLS_RULE}
Return minimal exact search/replace patches only:
{"edits":[{"find":"exact verbatim substring","replace":"replacement"}],"reply":"1 short sentence in the user's language"}
Rules:
- Each "find" must match verbatim inside TARGET ELEMENT${hasStyleBlock ? ' or a single CSS rule in ELEMENT CSS (never span across /* ... */), or be "</style>" to append rules for a new class' : ''}.
- Edit ONLY the target element. Never change CSS rules for classes shared elsewhere; to restyle the target, add a new class (e.g. "sel-glow") to it and ${hasStyleBlock ? 'append rules for that class just before </style>' : 'use inline style or prepend a scoped <style>'}.
- "this", "este", "esta", "aqui" mean the target.
- Match the frame's visual language (fonts, palette, spacing, radii, tokens.css).${hasPageContext ? `\n${PAGE_CONTEXT_RULE}` : ''}`;
}

export function buildAnnotationPrompts(input: {
  frame: Frame;
  tokens: string;
  designMd: string;
  comment: CommentPin;
  pageContext?: string;
}): { system: string; user: string } {
  const hasPageContext = Boolean(input.pageContext);
  const frameLine = `Frame: "${input.frame.name}" (${input.frame.width}×${input.frame.height})`;
  const snippet = input.comment.elementHtml && input.frame.html.includes(input.comment.elementHtml)
    ? input.comment.elementHtml
    : null;

  const isQuickEdit = Boolean(input.comment.selector) || input.comment.text.length < 140;
  const compactTokens = input.tokens
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, isQuickEdit ? 600 : 1400);
  const compactDesign = isQuickEdit || input.pageContext ? '' : input.designMd.trim().slice(0, 700);

  // When a single element is selected in a larger frame, send the element + matching CSS + frame visual system
  // instead of thousands of chars of unrelated sibling markup.
  const slice = snippet
    ? sliceElementContext({
        frameHtml: input.frame.html,
        elementHtml: snippet,
        promptText: input.comment.text,
      })
    : null;

  if (slice && snippet) {
    const system = buildElementSystemPrompt(hasPageContext, slice.hasStyleBlock);
    const lines = [
      `${frameLine}${input.frame.caption ? `\nCaption: "${input.frame.caption}"` : ''}`,
      `Note: "${input.comment.text}"`,
    ];
    if (input.pageContext) lines.push(`PAGE CONTEXT:\n${input.pageContext}`);
    if (slice.designSummary) lines.push(`Frame visual system: ${slice.designSummary}`);
    if (slice.fontLinks.length) lines.push(`Font links: ${slice.fontLinks.join(' ')}`);
    if (compactTokens) lines.push(`tokens: ${compactTokens}`);
    if (slice.parentTag) lines.push(`PARENT (for layout context only, do not edit): ${slice.parentTag}`);
    if (slice.hasStyleBlock) lines.push(`ELEMENT CSS:\n${slice.css}`);
    lines.push(`TARGET ELEMENT (<${input.comment.elementTag ?? 'el'}>):\n${snippet}`);
    return { system, user: lines.join('\n') };
  }

  const target = snippet
    ? `${frameLine}\nTARGET ELEMENT (the user selected this <${input.comment.elementTag ?? 'el'}>; edit only it):\n${snippet}`
    : input.comment.selector
      ? `${frameLine}\nTarget: <${input.comment.elementTag ?? 'el'}> (${input.comment.selector}) — edit only this element`
      : frameLine;

  const system = buildSystemPrompt(input.frame.width, hasPageContext);
  const user = `${target}${input.frame.caption ? `\nCaption: "${input.frame.caption}"` : ''}
Note: "${input.comment.text}"
${input.pageContext ? `PAGE CONTEXT:\n${input.pageContext}\n` : ''}${compactTokens ? `tokens: ${compactTokens}\n` : ''}${compactDesign ? `DESIGN.md:\n${compactDesign}\n` : ''}HTML:
${input.frame.html}`;
  return { system, user };
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object') return direct as Record<string, unknown>;
  } catch {
    // continue scanning
  }

  // Try fenced JSON blocks
  const fenceMatches = Array.from(raw.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi));
  for (let i = fenceMatches.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(fenceMatches[i][1]) as Record<string, unknown>;
    } catch {
      // continue
    }
  }

  // Try balanced brace scanning from first { to last }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1)) as Record<string, unknown>;
    } catch {
      // continue
    }
  }

  // New-frames answers with a small JSON slip (raw newline in a string, bad escape, missing closer): recover the
  // frames with the tolerant streaming parser rather than failing the whole request.
  if (looksLikeNewFrames(trimmed)) {
    const frames = parseStreamingFrames(trimmed).filter((f) => f.htmlDone && f.html.trim());
    if (frames.length > 0) {
      const placement = /"placement"\s*:\s*"below"/.test(trimmed) ? 'below' : 'right';
      return { placement, frames, reply: 'Created new frames.' };
    }
  }

  // Fallback: if model returned fenced HTML instead of JSON
  const htmlFence = raw.match(/```html\s*([\s\S]*?)\s*```/i);
  if (htmlFence && htmlFence[1].trim()) {
    return { html: htmlFence[1].trim(), reply: 'Updated frame.' };
  }

  throw new Error(`Model did not return valid JSON. Got: ${trimmed.slice(0, 120)}`);
}

function parseNewFrames(value: unknown): NewFrameSpec[] {
  if (!Array.isArray(value)) return [];
  const specs: NewFrameSpec[] = [];
  for (const item of value.slice(0, MAX_NEW_FRAMES)) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    if (typeof f.html !== 'string' || !f.html.trim()) continue;
    specs.push({
      name: typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 60) : `Screen ${specs.length + 1}`,
      html: f.html,
      ...(typeof f.background === 'string' && f.background.trim() ? { background: f.background.trim() } : {}),
      ...(typeof f.width === 'number' && Number.isFinite(f.width) ? { width: Math.min(2560, Math.max(240, f.width)) } : {}),
      ...(typeof f.height === 'number' && Number.isFinite(f.height) ? { height: Math.min(4000, Math.max(100, f.height)) } : {}),
    });
  }
  return specs;
}

function parseJsonResponse(
  raw: string,
  originalHtml: string,
  targetHtml?: string,
): {
  html: string;
  reply: string;
  newFrames: NewFrameSpec[];
  placement: NewFramePlacement;
  scopeRejected?: string[];
} {
  const parsed = extractJsonObject(raw) as {
    html?: string;
    reply?: string;
    edits?: { find?: string; replace?: string }[];
    frames?: unknown;
    placement?: unknown;
  };
  const newFrames = parseNewFrames(parsed.frames);
  const placement: NewFramePlacement = parsed.placement === 'below' ? 'below' : 'right';
  const reply =
    typeof parsed.reply === 'string' && parsed.reply.trim()
      ? parsed.reply.trim()
      : newFrames.length > 0
        ? `Created ${newFrames.length} new frame${newFrames.length > 1 ? 's' : ''}.`
        : 'Updated frame.';

  let outOfScope = 0;
  const scopeRejected: string[] = [];
  if (Array.isArray(parsed.edits) && parsed.edits.length > 0) {
    const valid = parsed.edits.filter(
      (e): e is { find: string; replace: string } =>
        typeof e.find === 'string' && e.find.length > 0 && typeof e.replace === 'string',
    );
    const { allowed, rejected } = scopeEdits(originalHtml, targetHtml, valid);
    outOfScope = rejected.length;
    scopeRejected.push(...rejected.map((e) => e.find.slice(0, 80)));
    let next = originalHtml;
    let applied = 0;
    for (const edit of allowed) {
      if (typeof edit.find === 'string' && edit.find.length > 0 && typeof edit.replace === 'string') {
        if (next.includes(edit.find)) {
          next = next.replace(edit.find, () => edit.replace!);
          applied += 1;
        }
      }
    }
    if (applied > 0) return { html: next, reply, newFrames, placement, ...(scopeRejected.length ? { scopeRejected } : {}) };
  }

  if (typeof parsed.html === 'string' && parsed.html.trim()) {
    if (rewriteKeepsOutside(originalHtml, targetHtml, parsed.html)) {
      return { html: parsed.html, reply, newFrames, placement };
    }
    outOfScope += 1;
  }
  if (newFrames.length > 0) return { html: originalHtml, reply, newFrames, placement };
  if (outOfScope > 0) {
    throw new Error('The AI tried to change elements outside your selection, so nothing was applied. Try again or rephrase.');
  }
  throw new Error('Model response did not match any edit, include updated HTML, or create frames.');
}

function runLocalCli(
  bin: string,
  args: string[],
  stdinText: string,
  timeoutMs = 90_000,
): Promise<{ stdout: string; firstByteMs: number | null }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let firstByteMs: number | null = null;
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: os.tmpdir(),
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${bin} timed out after ${timeoutMs / 1000}s.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (firstByteMs === null) firstByteMs = Date.now() - started;
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to launch ${bin}: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`${bin} exited with code ${code}: ${stderr.trim().slice(0, 220)}`));
        return;
      }
      resolve({ stdout, firstByteMs });
    });

    if (stdinText) child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export type StreamProgress = { phase: 'thinking' | 'writing'; text: string };

/** Reasoning effort for command-code: thinking slows small edits down without making them better. */
const CREATE_INTENT =
  /\b(cria|crie|criar|gera|gerar|create|generate|make|faz(?:er)?|more|mais|outr[oa]s?|another|new|nov[oa]s?|screens?|ecr[ãa]s?|telas?|pages?|p[áa]ginas?|variant\w*|vers(?:ões|ao|ão|ions?)|flows?)\b/i;

export function effortFor(note: string, hasSelection: boolean): 'off' | 'low' {
  if (hasSelection) return 'off';
  // Thinking only for long briefs; screens from a short ask come out as well without it and start ~5s sooner.
  return note.length > 400 && CREATE_INTENT.test(note) ? 'low' : 'off';
}

/**
 * Run command-code with NDJSON output so text arrives token by token.
 * `onProgress` gets the text written so far; the resolved value is the final text.
 */
// Lean mode: a Command Code mod (cc-mod/lean.ts) swaps the CLI's coding-agent system prompt and tool schemas
// (~14k tokens on every request) for one line. Mâché's design prompt is in the user turn, so nothing design-related
// is lost; the request drops to a few hundred tokens of overhead. MACHE_CC_LEAN=0 turns it off.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEAN_MOD = [path.join(HERE, '..', 'cc-mod', 'lean.ts'), path.join(HERE, '..', '..', 'cc-mod', 'lean.ts')].find((p) =>
  existsSync(p),
);
let leanBroken = false;

// Warm Command Code daemon (ACP over stdio): skips the ~0.5s CLI start on every request. Measured on flash-fast:
// edits 2.8s -> 1.7s, first pixels 2.2s -> 1.2s. MACHE_CC_DAEMON=0 turns it off; any daemon error falls back to spawn.
const daemonEnabled = () => process.env.MACHE_CC_DAEMON !== '0';
const daemonWorkers = () => Math.min(4, Math.max(1, Number(process.env.MACHE_CC_DAEMON_WORKERS) || 2));
const daemonPool = (model: string | undefined) =>
  getCommandCodeDaemonPool({
    workerCount: daemonWorkers(),
    defaultModel: model || DEFAULT_MODELS['command-code-cli'],
    lean: Boolean(LEAN_MOD) && !leanBroken && process.env.MACHE_CC_LEAN !== '0',
    leanModPath: LEAN_MOD,
  });

export { shutdownCommandCodeDaemon };

/** Start the daemon pool in the background at server boot, when Command Code is the provider. */
export async function warmCommandCodeDaemon(workspaceDir: string): Promise<void> {
  if (!daemonEnabled()) return;
  const cfg = await loadAiConfig(workspaceDir).catch(() => null);
  if (cfg && cfg.provider !== 'command-code-cli') return;
  await daemonPool(cfg?.model)
    .warmUp()
    .catch((err) => {
      console.warn('[mache] Command Code daemon warm-up failed (will spawn per request):', err instanceof Error ? err.message : err);
    });
}

async function runCommandCodeStreaming(
  prompt: string,
  model: string | undefined,
  effort: 'off' | 'low',
  timeoutMs: number,
  onProgress?: (p: StreamProgress) => void,
): Promise<{ stdout: string; firstByteMs: number | null }> {
  const lean = Boolean(LEAN_MOD) && !leanBroken && process.env.MACHE_CC_LEAN !== '0';
  if (daemonEnabled()) {
    try {
      return await daemonPool(model).runPrompt(prompt, model, effort, timeoutMs, onProgress);
    } catch (err) {
      if (err instanceof Error && /timed out/i.test(err.message)) throw err;
      console.warn('[mache] Command Code daemon call failed, spawning the CLI:', err instanceof Error ? err.message : err);
    }
  }
  if (!lean) return runCommandCodeOnce(prompt, model, effort, timeoutMs, onProgress, false);
  try {
    return await runCommandCodeOnce(prompt, model, effort, timeoutMs, onProgress, true);
  } catch (err) {
    // A CLI update that breaks the mod must never break editing: fall back to the plain CLI from now on.
    if (err instanceof Error && /timed out/i.test(err.message)) throw err;
    leanBroken = true;
    console.warn('[mache] lean Command Code mod failed, using the plain CLI:', err instanceof Error ? err.message : err);
    return runCommandCodeOnce(prompt, model, effort, timeoutMs, onProgress, false);
  }
}

function runCommandCodeOnce(
  prompt: string,
  model: string | undefined,
  effort: 'off' | 'low',
  timeoutMs: number,
  onProgress: ((p: StreamProgress) => void) | undefined,
  lean: boolean,
): Promise<{ stdout: string; firstByteMs: number | null }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const args = [
      '-p', prompt, '--output-format', 'json', '--effort', effort, '--no-session', '--no-skills',
      '--no-plugins', '--no-auto-update', '--skip-onboarding', '--max-turns', '1',
      // --safe-mode would refuse --mod; keep it for the plain path.
      ...(lean && LEAN_MOD ? ['--mod', LEAN_MOD] : ['--safe-mode']),
    ];
    if (model && model !== 'default') args.push('-m', model);
    const child = spawn('command-code', args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: os.tmpdir(), env: process.env });

    let firstByteMs: number | null = null;
    let buffer = '';
    let text = '';
    let finalText: string | null = null;
    let errorText = '';
    let stderr = '';
    let settled = false;
    const finishResolve = (out: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout: out, firstByteMs });
    };
    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finishReject(new Error(`command-code timed out after ${timeoutMs / 1000}s.`));
    }, timeoutMs);

    const handleLine = (line: string) => {
      if (settled || !line.trim()) return;
      let msg: { type?: string; event?: { type?: string; delta?: string }; finalText?: string; subtype?: string; error?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.type === 'result') {
        if (typeof msg.finalText === 'string') finalText = msg.finalText;
        if (msg.subtype && msg.subtype !== 'success') {
          errorText = msg.error ?? msg.subtype;
        } else {
          const out = finalText ?? text;
          if (out.trim()) {
            // The final payload is complete; resolve immediately instead of waiting for CLI process teardown.
            child.unref();
            finishResolve(out);
          }
        }
        return;
      }
      const ev = msg.event;
      if (!ev) return;
      if (ev.type === 'thinking_delta') onProgress?.({ phase: 'thinking', text });
      if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
        if (firstByteMs === null) firstByteMs = Date.now() - started;
        text += ev.delta;
        onProgress?.({ phase: 'writing', text });
      }
    };

    child.stdout.on('data', (chunk) => {
      if (settled) return;
      buffer += String(chunk);
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk) => {
      if (!settled) stderr += String(chunk);
    });
    child.on('error', (err) => {
      finishReject(new Error(`Failed to launch command-code: ${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      handleLine(buffer);
      if (settled) return;
      const out = finalText ?? text;
      if (!out.trim()) {
        finishReject(new Error(`command-code ${errorText ? `failed: ${errorText}` : `exited with code ${code}`}: ${stderr.trim().slice(0, 220)}`));
        return;
      }
      finishResolve(out);
    });
  });
}

export async function generateFrameWithAi(input: {
  workspaceDir: string;
  frameId: string;
  prompt: string;
  width: number;
  height: number;
  tokens: string;
  designMd: string;
  pageContext?: string;
  onProgress?: (p: StreamProgress) => void;
}): Promise<{ name: string; html: string; background: string; reply: string; totalMs: number; provider: string }> {
  const cfg = await loadAiConfig(input.workspaceDir);
  if (!cfg) {
    throw new Error('No AI provider configured. Open MCP → Built-in AI to pick a local CLI or API key.');
  }

  const system = `You are a world-class UI design engineer. Create a single self-contained HTML/CSS frame (${input.width}×${input.height}px) matching the prompt and workspace tokens/DESIGN.md.
${NO_TOOLS_RULE}
JSON shape:
{"name":"Short 2-3 word title","background":"#ffffff","html":"<style>...</style><div>...</div>","reply":"1 short sentence in the user's language"}
Use modern editorial craft, clean typography, subtle hairlines, and CSS variables from tokens.css.${input.pageContext ? `\n${PAGE_CONTEXT_RULE}` : ''}`;

  const compactTokens = input.tokens.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n{2,}/g, '\n').trim().slice(0, 1400);
  const compactDesign = input.pageContext ? '' : input.designMd.trim().slice(0, 700);
  const user = `Prompt: "${input.prompt}"\nSize: ${input.width}×${input.height}px${input.pageContext ? `\n\nPAGE CONTEXT:\n${input.pageContext}` : ''}${compactTokens ? `\n\ntokens.css:\n${compactTokens}` : ''}${compactDesign ? `\n\nDESIGN.md:\n${compactDesign}` : ''}`;
  const fullPrompt = `${system}\n\n${user}`;
  const started = Date.now();

  try {
    let firstByteMs: number | null = null;
    // Thinking adds seconds without better screens on short prompts (plan-velocidade.md); long briefs keep it.
    const raw = await runRawPrompt(
      input.workspaceDir,
      system,
      user,
      input.onProgress,
      (ms) => {
        firstByteMs = ms;
      },
      input.prompt.length > 400 ? 'low' : 'off',
      cfg,
    );
    const llmMs = Date.now() - started;
    const parsed = extractJsonObject(raw) as {
      name?: string;
      background?: string;
      html?: string;
      reply?: string;
    };
    if (!parsed.html || typeof parsed.html !== 'string') {
      throw new Error('Model did not return frame HTML.');
    }
    const totalMs = Date.now() - started;
    void appendPerfLog(input.workspaceDir, {
      timestamp: new Date().toISOString(),
      provider: cfg.provider,
      model: cfg.model,
      frameId: input.frameId,
      commentId: 'generate',
      note: input.prompt.slice(0, 80),
      promptChars: fullPrompt.length,
      outputChars: raw.length,
      firstByteMs,
      llmMs,
      parseMs: totalMs - llmMs,
      totalMs,
      ok: true,
    });
    return {
      name: parsed.name?.trim() || input.prompt.slice(0, 28),
      background: parsed.background?.trim() || '#ffffff',
      html: parsed.html,
      reply: parsed.reply?.trim() || 'Created frame.',
      totalMs,
      provider: cfg.provider,
    };
  } catch (err) {
    const totalMs = Date.now() - started;
    await appendPerfLog(input.workspaceDir, {
      timestamp: new Date().toISOString(),
      provider: cfg.provider,
      model: cfg.model,
      frameId: input.frameId,
      commentId: 'generate',
      note: input.prompt.slice(0, 80),
      promptChars: fullPrompt.length,
      outputChars: 0,
      firstByteMs: null,
      llmMs: totalMs,
      parseMs: 0,
      totalMs,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export async function runRawPrompt(
  workspaceDir: string,
  system: string,
  user: string,
  onProgress?: (p: StreamProgress) => void,
  onFirstByte?: (ms: number | null) => void,
  effort: 'off' | 'low' = 'low',
  preloadedCfg?: AiConfig,
): Promise<string> {
  const cfg = preloadedCfg ?? (await loadAiConfig(workspaceDir));
  if (!cfg) throw new Error('No AI provider configured.');
  const fullPrompt = `${system}\n\n${user}`;
  if (cfg.provider === 'command-code-cli') {
    const res = await runCommandCodeStreaming(fullPrompt, cfg.model, effort, 120_000, onProgress);
    onFirstByte?.(res.firstByteMs);
    return res.stdout;
  }
  if (cfg.provider === 'opencode-cli') {
    const args = ['run', '--archived'];
    if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
    args.push('--', fullPrompt);
    return (await runLocalCli('opencode', args, '', 120_000)).stdout;
  }
  if (cfg.provider === 'claude-cli') {
    const args = ['-p', '--output-format', 'text', '--append-system-prompt', system];
    if (cfg.model && cfg.model !== 'default') args.push('--model', cfg.model);
    return (await runLocalCli('claude', args, user, 120_000)).stdout;
  }
  if (cfg.provider === 'gemini-cli') {
    const args = ['-p', fullPrompt];
    if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
    return (await runLocalCli('gemini', args, '', 120_000)).stdout;
  }
  if (cfg.provider === 'codex-cli') {
    const args = ['exec', '--skip-git-repo-check', '-'];
    if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
    return (await runLocalCli('codex', args, fullPrompt, 120_000)).stdout;
  }
  // Fallback: reuse runAnnotationWithAi for API-key providers via a dummy call path
  throw new Error(`Direct synthesis only supports local CLI providers right now (active: ${cfg.provider}).`);
}

export async function runAnnotationWithAi(input: {
  workspaceDir: string;
  frame: Frame;
  tokens: string;
  designMd: string;
  comment: CommentPin;
  pageContext?: string;
  onProgress?: (p: StreamProgress) => void;
}): Promise<{
  html: string;
  reply: string;
  newFrames: NewFrameSpec[];
  placement: NewFramePlacement;
  perf: Omit<PerfEntry, 'saveMs' | 'totalMs'>;
}> {
  const cfg = await loadAiConfig(input.workspaceDir);
  if (!cfg) {
    throw new Error(
      'No AI provider configured. Click MCP → Built-in AI to pick a local CLI or add an API key.',
    );
  }

  const { system, user } = buildAnnotationPrompts(input);
  const fullPrompt = `${system}\n\n${user}`;
  const llmStart = Date.now();

  let raw = '';
  let firstByteMs: number | null = null;

  try {
    if (cfg.provider === 'command-code-cli') {
      const effort = effortFor(input.comment.text, Boolean(input.comment.selector));
      const res = await runCommandCodeStreaming(fullPrompt, cfg.model, effort, ANNOTATION_TIMEOUT_MS, input.onProgress);
      raw = res.stdout;
      firstByteMs = res.firstByteMs;
    } else if (cfg.provider === 'opencode-cli') {
      const args = ['run', '--archived'];
      if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
      args.push('--', fullPrompt);
      const res = await runLocalCli('opencode', args, '', ANNOTATION_TIMEOUT_MS);
      raw = res.stdout;
      firstByteMs = res.firstByteMs;
    } else if (cfg.provider === 'claude-cli') {
      const args = ['-p', '--output-format', 'text', '--append-system-prompt', system];
      if (cfg.model && cfg.model !== 'default') args.push('--model', cfg.model);
      const res = await runLocalCli('claude', args, user, ANNOTATION_TIMEOUT_MS);
      raw = res.stdout;
      firstByteMs = res.firstByteMs;
    } else if (cfg.provider === 'gemini-cli') {
      const args = ['-p', fullPrompt];
      if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
      const res = await runLocalCli('gemini', args, '', ANNOTATION_TIMEOUT_MS);
      raw = res.stdout;
      firstByteMs = res.firstByteMs;
    } else if (cfg.provider === 'codex-cli') {
      const args = ['exec', '--skip-git-repo-check', '-'];
      if (cfg.model && cfg.model !== 'default') args.push('-m', cfg.model);
      const res = await runLocalCli('codex', args, fullPrompt, ANNOTATION_TIMEOUT_MS);
      raw = res.stdout;
      firstByteMs = res.firstByteMs;
    } else {
      if (!cfg.apiKey) throw new Error(`Missing API key for ${cfg.provider}.`);

      if (cfg.provider === 'anthropic') {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': cfg.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 16000,
            system,
            messages: [{ role: 'user', content: user }],
          }),
        });
        firstByteMs = Date.now() - llmStart;
        if (!res.ok) throw new Error(`Anthropic error ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = (await res.json()) as { content: { type: string; text?: string }[] };
        raw = data.content.find((c) => c.type === 'text')?.text ?? '';
      } else if (cfg.provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        });
        firstByteMs = Date.now() - llmStart;
        if (!res.ok) throw new Error(`Gemini error ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      } else {
        const endpoint =
          cfg.provider === 'openrouter'
            ? 'https://openrouter.ai/api/v1/chat/completions'
            : 'https://api.openai.com/v1/chat/completions';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
        });
        firstByteMs = Date.now() - llmStart;
        if (!res.ok) throw new Error(`${cfg.provider} error ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        raw = data.choices?.[0]?.message?.content ?? '';
      }
    }

    const llmMs = Date.now() - llmStart;
    const parseStart = Date.now();
    const parsed = parseJsonResponse(raw, input.frame.html, input.comment.elementHtml);
    const parseMs = Date.now() - parseStart;

    return {
      ...parsed,
      perf: {
        timestamp: new Date().toISOString(),
        provider: cfg.provider,
        model: cfg.model,
        frameId: input.frame.id,
        commentId: input.comment.id,
        note: input.comment.text.slice(0, 80),
        promptChars: fullPrompt.length,
        outputChars: raw.length,
        firstByteMs,
        llmMs,
        parseMs,
        ok: true,
        ...(parsed.scopeRejected ? { scopeRejected: parsed.scopeRejected } : {}),
      },
    };
  } catch (err) {
    const llmMs = Date.now() - llmStart;
    await appendPerfLog(input.workspaceDir, {
      timestamp: new Date().toISOString(),
      provider: cfg.provider,
      model: cfg.model,
      frameId: input.frame.id,
      commentId: input.comment.id,
      note: input.comment.text.slice(0, 80),
      promptChars: fullPrompt.length,
      outputChars: raw.length,
      firstByteMs,
      llmMs,
      parseMs: 0,
      totalMs: llmMs,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
