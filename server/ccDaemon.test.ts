import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandCodeDaemonPool,
  buildAcpSpawnArgs,
  extractAcpChunkText,
  readConfigOptionValue,
  type AcpProcessLike,
  type AcpSpawner,
} from './ccDaemon.js';

interface FakeAcpHooks {
  onPrompt?: (
    sid: string,
    text: string,
    emit: (msg: Record<string, unknown>) => void,
    reply: (result: Record<string, unknown>) => void,
    meta: { model: string; effort: string },
  ) => void;
}

class FakeAcpProc extends EventEmitter implements AcpProcessLike {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  received: Record<string, unknown>[] = [];
  private seq = 0;
  private sessions = new Map<string, { model: string; effort: string }>();

  constructor(private readonly hooks: FakeAcpHooks = {}) {
    super();
    let buf = '';
    this.stdin.on('data', (chunk) => {
      buf += String(chunk);
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.handle(JSON.parse(line) as Record<string, unknown>);
        nl = buf.indexOf('\n');
      }
    });
  }

  send(msg: Record<string, unknown>): void {
    if (!this.killed) this.stdout.write(`${JSON.stringify(msg)}\n`);
  }

  private handle(msg: Record<string, unknown>): void {
    this.received.push(msg);
    const id = msg.id;
    const method = msg.method;
    const params = (msg.params ?? {}) as Record<string, unknown>;

    if (method === 'initialize') {
      this.send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
      return;
    }
    if (method === 'session/new') {
      const sid = `s-${++this.seq}`;
      this.sessions.set(sid, { model: 'deepseek/deepseek-v4.1-flash', effort: 'low' });
      this.send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId: sid,
          configOptions: [
            { id: 'model', currentValue: 'deepseek/deepseek-v4.1-flash' },
            { id: 'effort', currentValue: 'low' },
          ],
        },
      });
      return;
    }
    if (method === 'session/set_config_option') {
      const sid = String(params.sessionId ?? '');
      const s = this.sessions.get(sid);
      if (s && params.configId === 'model') s.model = String(params.value);
      if (s && params.configId === 'effort') s.effort = String(params.value);
      this.send({
        jsonrpc: '2.0',
        id,
        result: {
          configOptions: [
            { id: 'model', currentValue: s?.model ?? '' },
            { id: 'effort', currentValue: s?.effort ?? '' },
          ],
        },
      });
      return;
    }
    if (method === 'session/close') {
      this.sessions.delete(String(params.sessionId ?? ''));
      this.send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'session/prompt') {
      const sid = String(params.sessionId ?? '');
      const promptArr = params.prompt as { text?: string }[] | undefined;
      const text = promptArr?.[0]?.text ?? '';
      const meta = this.sessions.get(sid) ?? { model: '', effort: '' };
      if (this.hooks.onPrompt) {
        this.hooks.onPrompt(
          sid,
          text,
          (m) => this.send(m),
          (result) => this.send({ jsonrpc: '2.0', id, result }),
          meta,
        );
      } else {
        this.send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `{"ok":"${text}"}` } },
          },
        });
        this.send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      }
    }
  }

  kill(): boolean {
    if (this.killed) return false;
    this.killed = true;
    this.emit('exit', 0, 'SIGTERM');
    return true;
  }

  crash(): void {
    this.killed = true;
    this.stderr.write('fatal crash\n');
    this.emit('exit', 1, null);
  }
}

describe('ccDaemon helpers', () => {
  it('builds lean and safe-mode ACP args cleanly', () => {
    expect(buildAcpSpawnArgs({ lean: true, leanModPath: '/tmp/lean.ts' })).toEqual([
      '--no-session',
      '--no-skills',
      '--no-plugins',
      '--no-auto-update',
      '--skip-onboarding',
      '--mod',
      '/tmp/lean.ts',
      'acp',
    ]);
    expect(buildAcpSpawnArgs({ lean: false, leanModPath: '/tmp/lean.ts' })).toContain('--safe-mode');
    expect(buildAcpSpawnArgs({ lean: false, leanModPath: '/tmp/lean.ts' })).not.toContain('--mod');
  });

  it('extracts text chunks across ACP schema variants', () => {
    expect(extractAcpChunkText({ content: { type: 'text', text: 'abc' } })).toBe('abc');
    expect(extractAcpChunkText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).toBe('ab');
    expect(extractAcpChunkText({ text: 'raw' })).toBe('raw');
    expect(extractAcpChunkText({ delta: 'd' })).toBe('d');
    expect(extractAcpChunkText({})).toBe('');
  });

  it('reads model and effort config values from session/new results', () => {
    expect(
      readConfigOptionValue(
        {
          configOptions: [
            { id: 'model', currentValue: 'deepseek/deepseek-v4.1-flash-fast' },
            { id: 'effort', currentValue: 'off' },
          ],
        },
        'effort',
      ),
    ).toBe('off');
    expect(readConfigOptionValue({ models: { currentModelId: 'foo/bar' } }, 'model')).toBe('foo/bar');
  });
});

describe('CommandCodeDaemonPool', () => {
  const pools: CommandCodeDaemonPool[] = [];

  afterEach(async () => {
    while (pools.length) {
      await pools.pop()!.shutdown();
    }
  });

  it('pre-warms sessions, streams chunks, closes used sessions, and switches effort on demand', async () => {
    const procs: FakeAcpProc[] = [];
    const seenMeta: { model: string; effort: string }[] = [];
    const spawner: AcpSpawner = () => {
      const p = new FakeAcpProc({
        onPrompt: (sid, text, emit, reply, meta) => {
          seenMeta.push({ ...meta });
          emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } } },
          });
          emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"a":' } } },
          });
          emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `"${text}"}` } } },
          });
          reply({ stopReason: 'end_turn' });
        },
      });
      procs.push(p);
      return p;
    };

    const pool = new CommandCodeDaemonPool({
      workerCount: 1,
      warmSessionsPerWorker: 2,
      defaultModel: 'deepseek/deepseek-v4.1-flash-fast',
      defaultEffort: 'off',
      spawner,
    });
    pools.push(pool);

    await pool.warmUp();
    // Wait briefly for background warm sessions to configure.
    await new Promise((r) => setTimeout(r, 30));

    const phases: string[] = [];
    const r1 = await pool.runPrompt('hello', 'deepseek/deepseek-v4.1-flash-fast', 'off', 5000, (p) => {
      phases.push(`${p.phase}:${p.text}`);
    });
    expect(r1.stdout).toBe('{"a":"hello"}');
    expect(r1.firstByteMs).not.toBeNull();
    expect(phases).toEqual(['thinking:', 'writing:{"a":', 'writing:{"a":"hello"}']);
    expect(seenMeta[0]).toEqual({ model: 'deepseek/deepseek-v4.1-flash-fast', effort: 'off' });

    // Second prompt requests effort='low' -> session updates effort before running, uses a fresh sessionId.
    const r2 = await pool.runPrompt('deep', 'deepseek/deepseek-v4.1-flash-fast', 'low', 5000);
    expect(r2.stdout).toBe('{"a":"deep"}');
    expect(seenMeta[1]).toEqual({ model: 'deepseek/deepseek-v4.1-flash-fast', effort: 'low' });

    const methods = procs[0].received.map((m) => m.method);
    expect(methods.filter((m) => m === 'initialize')).toHaveLength(1);
    expect(methods.filter((m) => m === 'session/close').length).toBeGreaterThanOrEqual(2);
  });

  it('cancels unexpected permission requests and sends session/cancel on timeout', async () => {
    const procs: FakeAcpProc[] = [];
    const spawner: AcpSpawner = () => {
      const p = new FakeAcpProc({
        onPrompt: (sid, text, emit, reply) => {
          if (text === 'perm') {
            emit({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: sid } });
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"ok":true}' } } },
            });
            reply({ stopReason: 'end_turn' });
          }
          // For 'hang', never reply so timeout fires.
        },
      });
      procs.push(p);
      return p;
    };

    const pool = new CommandCodeDaemonPool({ workerCount: 1, warmSessionsPerWorker: 1, spawner });
    pools.push(pool);

    const ok = await pool.runPrompt('perm', 'deepseek/deepseek-v4.1-flash-fast', 'off', 2000);
    expect(ok.stdout).toBe('{"ok":true}');
    const permReply = procs[0].received.find((m) => m.id === 99);
    expect(permReply?.result).toEqual({ outcome: { outcome: 'cancelled' } });

    await expect(pool.runPrompt('hang', 'deepseek/deepseek-v4.1-flash-fast', 'off', 80)).rejects.toThrow(/timed out/i);
    expect(procs[0].received.some((m) => m.method === 'session/cancel')).toBe(true);
  });

  it('recovers cleanly by respawning after a worker crash', async () => {
    const procs: FakeAcpProc[] = [];
    const spawner: AcpSpawner = () => {
      const p = new FakeAcpProc({
        onPrompt: (sid, text, emit, reply) => {
          if (text === 'crash') {
            setTimeout(() => p.crash(), 10);
            return;
          }
          emit({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"recovered":true}' } } },
          });
          reply({ stopReason: 'end_turn' });
        },
      });
      procs.push(p);
      return p;
    };

    const pool = new CommandCodeDaemonPool({ workerCount: 1, warmSessionsPerWorker: 1, spawner });
    pools.push(pool);

    await expect(pool.runPrompt('crash', 'deepseek/deepseek-v4.1-flash-fast', 'off', 2000)).rejects.toThrow(/exited/i);
    const res = await pool.runPrompt('ok', 'deepseek/deepseek-v4.1-flash-fast', 'off', 2000);
    expect(res.stdout).toBe('{"recovered":true}');
    expect(procs.length).toBeGreaterThanOrEqual(2);
  });
});
