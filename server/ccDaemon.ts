import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type { Readable, Writable } from 'node:stream';

/**
 * Warm pool of persistent `command-code acp` JSON-RPC daemon workers.
 *
 * Eliminates the ~500 ms per-request cold CLI spawn + lean-mod transpile + fresh TLS setup by:
 * 1. Keeping 1..N `command-code ... --mod cc-mod/lean.ts acp` child processes alive over stdio.
 * 2. Pre-warming fresh ACP sessions (`session/new` + `session/set_config_option` for model & effort)
 *    so incoming requests dispatch `session/prompt` in <1 ms with a guaranteed fresh context.
 * 3. Running multiple concurrent prompts on separate sessions, cancelling on timeout (`session/cancel`),
 *    closing finished sessions (`session/close`), and restarting workers automatically on crash.
 */

export interface DaemonProgress {
  phase: 'thinking' | 'writing';
  text: string;
}

export interface AcpProcessLike extends EventEmitter {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals | number): boolean;
  killed: boolean;
}

export type AcpSpawner = (bin: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => AcpProcessLike;

export interface AcpPoolOptions {
  workerCount?: number;
  warmSessionsPerWorker?: number;
  defaultModel?: string;
  defaultEffort?: 'off' | 'low';
  lean?: boolean;
  leanModPath?: string;
  cwd?: string;
  initTimeoutMs?: number;
  spawner?: AcpSpawner;
}

interface PendingRpc {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface WarmSession {
  sessionId: string;
  model: string | null;
  effort: string | null;
}

interface ActivePrompt {
  started: number;
  firstByteMs: number | null;
  text: string;
  onProgress?: (p: DaemonProgress) => void;
}

/** Build the CLI arguments for a persistent ACP daemon worker. */
export function buildAcpSpawnArgs(opts: { lean: boolean; leanModPath?: string }): string[] {
  return [
    '--no-session',
    '--no-skills',
    '--no-plugins',
    '--no-auto-update',
    '--skip-onboarding',
    ...(opts.lean && opts.leanModPath ? ['--mod', opts.leanModPath] : ['--safe-mode']),
    'acp',
  ];
}

/** Extract streamed text from an ACP `session/update` payload (tolerates minor schema variants). */
export function extractAcpChunkText(update: Record<string, unknown> | undefined): string {
  if (!update) return '';
  const content = update.content;
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const t = (content as { text?: unknown }).text;
    if (typeof t === 'string') return t;
  }
  if (Array.isArray(content)) {
    let out = '';
    for (const part of content) {
      if (typeof part === 'string') out += part;
      else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        out += (part as { text: string }).text;
      }
    }
    if (out) return out;
  }
  if (typeof update.text === 'string') return update.text;
  if (typeof update.delta === 'string') return update.delta;
  return '';
}

/** Extract current value for a given config option id (e.g. `model`, `effort`) from `session/new`. */
export function readConfigOptionValue(result: Record<string, unknown>, id: string): string | null {
  const opts = result.configOptions;
  if (Array.isArray(opts)) {
    for (const item of opts) {
      if (item && typeof item === 'object' && (item as { id?: unknown }).id === id) {
        const val = (item as { currentValue?: unknown }).currentValue;
        if (typeof val === 'string') return val;
      }
    }
  }
  if (id === 'model' && result.models && typeof result.models === 'object') {
    const cur = (result.models as { currentModelId?: unknown }).currentModelId;
    if (typeof cur === 'string') return cur;
  }
  return null;
}

const defaultSpawner: AcpSpawner = (bin, args, opts) =>
  spawn(bin, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: opts.cwd,
    env: opts.env,
  }) as ChildProcessWithoutNullStreams;

class AcpWorker {
  private proc: AcpProcessLike | null = null;
  private nextId = 1;
  private buffer = '';
  private stderrTail = '';
  private pending = new Map<number, PendingRpc>();
  private activePrompts = new Map<string, ActivePrompt>();
  private readySessions: WarmSession[] = [];
  private warmingCount = 0;
  private starting: Promise<void> | null = null;
  private alive = false;
  private closed = false;
  private crashCount = 0;
  private restartTimer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: Required<Omit<AcpPoolOptions, 'leanModPath'>> & { leanModPath?: string }) {}

  get activeCount(): number {
    return this.activePrompts.size;
  }

  get warmCount(): number {
    return this.readySessions.length;
  }

  get isAlive(): boolean {
    return this.alive && !this.closed;
  }

  async ensureStarted(): Promise<void> {
    if (this.closed) throw new Error('ACP daemon pool is shut down.');
    if (this.alive && this.proc) return;
    if (this.starting) return this.starting;
    this.starting = this.startInternal().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async startInternal(): Promise<void> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const args = buildAcpSpawnArgs({ lean: this.opts.lean, leanModPath: this.opts.leanModPath });
    const proc = this.opts.spawner('command-code', args, { cwd: this.opts.cwd, env: process.env });
    this.proc = proc;
    this.buffer = '';
    this.stderrTail = '';
    this.alive = false;
    this.readySessions = [];
    this.warmingCount = 0;

    proc.stdout.on('data', (chunk) => {
      if (this.proc !== proc) return;
      this.buffer += String(chunk);
      let nl = this.buffer.indexOf('\n');
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        this.handleLine(line);
        nl = this.buffer.indexOf('\n');
      }
    });

    proc.stderr.on('data', (chunk) => {
      if (this.proc !== proc) return;
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-600);
    });

    const onDead = (reason: string) => {
      if (this.proc !== proc) return;
      this.alive = false;
      this.proc = null;
      this.readySessions = [];
      this.warmingCount = 0;
      const err = new Error(`command-code acp exited (${reason})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-200)}` : ''}`);
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.activePrompts.clear();
      if (!this.closed) {
        this.crashCount += 1;
        const backoff = Math.min(5000, 200 * 2 ** Math.min(4, this.crashCount - 1));
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.closed) void this.warmUp().catch(() => undefined);
        }, backoff);
        this.restartTimer.unref?.();
      }
    };

    proc.on('error', (err) => onDead(err.message));
    proc.on('exit', (code, sig) => onDead(sig ? `signal ${sig}` : `code ${code ?? 'unknown'}`));

    await this.rpc(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'mache', version: '0.1.0' },
      },
      this.opts.initTimeoutMs,
    );
    this.alive = true;
    this.crashCount = 0;
  }

  private writeJson(payload: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      throw new Error('command-code acp stdin is not writable');
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private rpc(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`command-code acp ${method} timed out after ${timeoutMs / 1000}s.`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    try {
      this.writeJson({ jsonrpc: '2.0', method, params });
    } catch {
      // best effort
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    // Server-initiated request (e.g., unexpected permission prompt): immediately decline so it can never hang.
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        try {
          this.writeJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } },
          });
        } catch {
          // ignore
        }
      } else {
        try {
          this.writeJson({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
          });
        } catch {
          // ignore
        }
      }
      return;
    }

    // Notification (streaming deltas, config updates, available commands).
    if (typeof msg.method === 'string') {
      if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
        const params = msg.params as { sessionId?: unknown; update?: Record<string, unknown> };
        const sid = typeof params.sessionId === 'string' ? params.sessionId : '';
        const active = sid ? this.activePrompts.get(sid) : undefined;
        if (!active) return;
        const update = params.update;
        const kind = typeof update?.sessionUpdate === 'string' ? update.sessionUpdate : '';
        if (kind === 'agent_thought_chunk' || kind === 'thought_chunk') {
          active.onProgress?.({ phase: 'thinking', text: active.text });
          return;
        }
        if (kind === 'agent_message_chunk' || kind === 'message_chunk') {
          const delta = extractAcpChunkText(update);
          if (delta) {
            if (active.firstByteMs === null) active.firstByteMs = Date.now() - active.started;
            active.text += delta;
            active.onProgress?.({ phase: 'writing', text: active.text });
          }
        }
      }
      return;
    }

    // JSON-RPC response to one of our requests.
    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: unknown; code?: unknown };
        entry.reject(new Error(`ACP error ${errObj.code ?? ''}: ${String(errObj.message ?? 'Unknown error')}`.trim()));
      } else {
        entry.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>);
      }
    }
  }

  private async createConfiguredSession(model: string | undefined, effort: 'off' | 'low'): Promise<WarmSession> {
    const res = await this.rpc('session/new', { cwd: this.opts.cwd, mcpServers: [] }, this.opts.initTimeoutMs);
    const sessionId = typeof res.sessionId === 'string' ? res.sessionId : '';
    if (!sessionId) throw new Error('command-code acp session/new did not return a sessionId');

    const session: WarmSession = {
      sessionId,
      model: readConfigOptionValue(res, 'model'),
      effort: readConfigOptionValue(res, 'effort'),
    };
    await this.configureSession(session, model, effort);
    return session;
  }

  private async configureSession(session: WarmSession, model: string | undefined, effort: 'off' | 'low'): Promise<void> {
    const targetModel = model && model !== 'default' ? model : undefined;
    if (targetModel && session.model !== targetModel) {
      const r = await this.rpc(
        'session/set_config_option',
        { sessionId: session.sessionId, configId: 'model', value: targetModel },
        this.opts.initTimeoutMs,
      );
      session.model = readConfigOptionValue(r, 'model') ?? targetModel;
    }
    if (session.effort !== effort) {
      const r = await this.rpc(
        'session/set_config_option',
        { sessionId: session.sessionId, configId: 'effort', value: effort },
        this.opts.initTimeoutMs,
      );
      session.effort = readConfigOptionValue(r, 'effort') ?? effort;
    }
  }

  async warmUp(): Promise<void> {
    if (this.closed) return;
    await this.ensureStarted();
    this.scheduleReplenish();
  }

  private scheduleReplenish(): void {
    if (this.closed || !this.alive) return;
    const needed = this.opts.warmSessionsPerWorker - (this.readySessions.length + this.warmingCount);
    for (let i = 0; i < needed; i += 1) {
      this.warmingCount += 1;
      void this.createConfiguredSession(this.opts.defaultModel, this.opts.defaultEffort)
        .then((session) => {
          this.warmingCount = Math.max(0, this.warmingCount - 1);
          if (this.closed || !this.alive) {
            this.closeSessionQuietly(session.sessionId);
            return;
          }
          this.readySessions.push(session);
        })
        .catch(() => {
          this.warmingCount = Math.max(0, this.warmingCount - 1);
        });
    }
  }

  private closeSessionQuietly(sessionId: string): void {
    if (!this.alive || !this.proc) return;
    void this.rpc('session/close', { sessionId }, 3_000).catch(() => undefined);
  }

  async runPrompt(
    prompt: string,
    model: string | undefined,
    effort: 'off' | 'low',
    timeoutMs: number,
    onProgress?: (p: DaemonProgress) => void,
  ): Promise<{ stdout: string; firstByteMs: number | null }> {
    const started = Date.now();
    await this.ensureStarted();

    // Pop a pre-warmed session (matching model/effort if available) or create one on demand.
    const targetModel = model && model !== 'default' ? model : undefined;
    let idx = this.readySessions.findIndex(
      (s) => (!targetModel || s.model === targetModel) && s.effort === effort,
    );
    if (idx < 0 && this.readySessions.length > 0) idx = 0;

    let session: WarmSession;
    if (idx >= 0) {
      session = this.readySessions.splice(idx, 1)[0];
      await this.configureSession(session, model, effort);
    } else {
      session = await this.createConfiguredSession(model, effort);
    }

    const active: ActivePrompt = { started, firstByteMs: null, text: '', onProgress };
    this.activePrompts.set(session.sessionId, active);

    // Replenish a fresh warm session shortly after dispatching this prompt so the next request is instant too.
    const replenishTimer = setTimeout(() => this.scheduleReplenish(), 15);
    replenishTimer.unref?.();

    try {
      const result = await this.rpc(
        'session/prompt',
        {
          sessionId: session.sessionId,
          prompt: [{ type: 'text', text: prompt }],
        },
        timeoutMs,
      );
      let out = active.text;
      if (!out.trim()) {
        const fallback = extractAcpChunkText(result);
        if (fallback) {
          if (active.firstByteMs === null) active.firstByteMs = Date.now() - started;
          out = fallback;
        }
      }
      if (!out.trim()) {
        const stopReason = typeof result.stopReason === 'string' ? result.stopReason : 'empty';
        throw new Error(`command-code acp returned empty response (stopReason: ${stopReason}).`);
      }
      return { stdout: out, firstByteMs: active.firstByteMs };
    } catch (err) {
      if (err instanceof Error && /timed out/i.test(err.message)) {
        this.notify('session/cancel', { sessionId: session.sessionId });
      }
      throw err;
    } finally {
      this.activePrompts.delete(session.sessionId);
      this.closeSessionQuietly(session.sessionId);
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.alive = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const err = new Error('command-code acp daemon shut down');
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.activePrompts.clear();
    this.readySessions = [];
    const proc = this.proc;
    this.proc = null;
    if (proc && !proc.killed) {
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
}

export class CommandCodeDaemonPool {
  private readonly workers: AcpWorker[];
  private rr = 0;

  constructor(opts: AcpPoolOptions = {}) {
    const workerCount = Math.min(4, Math.max(1, opts.workerCount ?? 2));
    const resolved = {
      workerCount,
      warmSessionsPerWorker: Math.max(1, opts.warmSessionsPerWorker ?? 2),
      defaultModel: opts.defaultModel ?? 'deepseek/deepseek-v4.1-flash-fast',
      defaultEffort: opts.defaultEffort ?? ('off' as const),
      lean: opts.lean ?? true,
      leanModPath: opts.leanModPath,
      cwd: opts.cwd ?? os.tmpdir(),
      initTimeoutMs: opts.initTimeoutMs ?? 10_000,
      spawner: opts.spawner ?? defaultSpawner,
    };
    this.workers = Array.from({ length: workerCount }, () => new AcpWorker(resolved));
  }

  /** Pre-boot all workers and pre-warm fresh sessions in the background. */
  async warmUp(): Promise<void> {
    await Promise.allSettled(this.workers.map((w) => w.warmUp()));
  }

  private pickWorker(): AcpWorker {
    // Prefer an alive worker with the fewest active prompts (and a pre-warmed session ready).
    let best = this.workers[this.rr % this.workers.length];
    let bestScore = Infinity;
    for (let i = 0; i < this.workers.length; i += 1) {
      const idx = (this.rr + i) % this.workers.length;
      const w = this.workers[idx];
      const score = (w.isAlive ? 0 : 100) + w.activeCount * 10 - (w.warmCount > 0 ? 5 : 0);
      if (score < bestScore) {
        best = w;
        bestScore = score;
      }
    }
    this.rr = (this.rr + 1) % this.workers.length;
    return best;
  }

  async runPrompt(
    prompt: string,
    model: string | undefined,
    effort: 'off' | 'low',
    timeoutMs: number,
    onProgress?: (p: DaemonProgress) => void,
  ): Promise<{ stdout: string; firstByteMs: number | null }> {
    const worker = this.pickWorker();
    return worker.runPrompt(prompt, model, effort, timeoutMs, onProgress);
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.shutdown()));
  }
}

let singletonPool: CommandCodeDaemonPool | null = null;
let singletonKey = '';

export function getCommandCodeDaemonPool(opts: {
  workerCount: number;
  defaultModel: string;
  lean: boolean;
  leanModPath?: string;
}): CommandCodeDaemonPool {
  const key = `${opts.workerCount}:${opts.lean}:${opts.leanModPath ?? ''}`;
  if (singletonPool && singletonKey === key) return singletonPool;
  if (singletonPool) {
    void singletonPool.shutdown().catch(() => undefined);
  }
  singletonPool = new CommandCodeDaemonPool({
    workerCount: opts.workerCount,
    warmSessionsPerWorker: 2,
    defaultModel: opts.defaultModel,
    defaultEffort: 'off',
    lean: opts.lean,
    leanModPath: opts.leanModPath,
  });
  singletonKey = key;
  return singletonPool;
}

export async function shutdownCommandCodeDaemon(): Promise<void> {
  if (!singletonPool) return;
  const pool = singletonPool;
  singletonPool = null;
  singletonKey = '';
  await pool.shutdown();
}
