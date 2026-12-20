import type { BridgeCommand } from '@shared/types';

/**
 * Parent side of Bridge v2: send a command to a frame's iframe and await its result.
 * Canvas registers each frame iframe here; App routes `mache:result` messages to `handleBridgeResult`.
 */

const iframes = new Map<string, HTMLIFrameElement>();
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }>();
let seq = 0;

const TIMEOUT_MS = 4000;

export function registerFrameIframe(frameId: string, el: HTMLIFrameElement | null): void {
  if (el) iframes.set(frameId, el);
  else iframes.delete(frameId);
}

export function runFrameCommand<T = unknown>(frameId: string, cmd: BridgeCommand): Promise<T> {
  const win = iframes.get(frameId)?.contentWindow;
  if (!win) return Promise.reject(new Error(`Frame "${frameId}" is not mounted`));
  const id = `c${++seq}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Bridge command "${cmd.op}" timed out`));
    }, TIMEOUT_MS);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    // Opaque-origin iframe: '*' is required; the iframe checks e.source === window.parent.
    win.postMessage({ type: 'mache:cmd', frameId, id, cmd }, '*');
  });
}

/** Resolve a pending command. Returns true if the message was a bridge result. */
export function handleBridgeResult(msg: { type?: unknown; id?: unknown; ok?: unknown; result?: unknown; error?: unknown }): boolean {
  if (msg.type !== 'mache:result' || typeof msg.id !== 'string') return false;
  const entry = pending.get(msg.id);
  if (!entry) return true;
  pending.delete(msg.id);
  window.clearTimeout(entry.timer);
  if (msg.ok) entry.resolve(msg.result);
  else entry.reject(new Error(typeof msg.error === 'string' ? msg.error : 'Bridge command failed'));
  return true;
}
