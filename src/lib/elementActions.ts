import type { BridgeCommand, Frame } from '@shared/types';
import { useCanvasStore } from '../store/canvasStore';
import { runFrameCommand } from './bridgeClient';

/**
 * Editor actions on elements inside frames (and on frames when no element is selected).
 * Shared by keyboard shortcuts (App + keys forwarded from iframes) and the right-click menu.
 */

type Clip =
  | { kind: 'element'; html: string; portable: string; frameId: string }
  | { kind: 'frames'; frames: Pick<Frame, 'name' | 'html' | 'background' | 'width' | 'height' | 'x' | 'y'>[] };

let clip: Clip | null = null;
let styleClip: Record<string, string> | null = null;

export const clipboardState = {
  hasElement: () => clip?.kind === 'element',
  hasAny: () => clip !== null,
  hasStyle: () => styleClip !== null,
};

const store = () => useCanvasStore.getState();

function current(): { frameId: string; mid: string } | null {
  const el = store().selectedElement;
  return el?.mid ? { frameId: el.frameId, mid: el.mid } : null;
}

async function cmd<T = unknown>(frameId: string, c: BridgeCommand): Promise<T> {
  return runFrameCommand<T>(frameId, c);
}

async function select(frameId: string, mid: string | null) {
  if (mid === null) return;
  const s = store();
  if (s.selectedId !== frameId) s.selectFrame(frameId);
  if (s.frameMode !== 'inspect') s.setFrameMode('inspect');
  await cmd(frameId, { op: 'select', mid });
}

function writeSystemClipboard(text: string) {
  navigator.clipboard?.writeText(text).catch(() => undefined);
}

export function notify(message: string) {
  useCanvasStore.setState({ activity: { tool: 'editor', summary: message, timestamp: Date.now() } });
  window.setTimeout(() => {
    if (useCanvasStore.getState().activity?.summary === message) useCanvasStore.setState({ activity: null });
  }, 3000);
}

export const actions = {
  async remove() {
    const c = current();
    if (!c) return;
    const mids = store().selectedMids.length > 0 ? store().selectedMids : [c.mid];
    for (const mid of mids) await cmd(c.frameId, { op: 'remove', mid }).catch(() => undefined);
  },

  async duplicate() {
    const c = current();
    if (!c) return;
    const copy = await cmd<string>(c.frameId, { op: 'duplicate', mid: c.mid });
    await select(c.frameId, copy);
  },

  async nav(to: 'child' | 'parent' | 'next' | 'prev') {
    const c = current();
    if (!c) return;
    const target = await cmd<string | null>(c.frameId, { op: 'nav', mid: c.mid, to });
    if (target) await select(c.frameId, target);
  },

  /** Enter on a frame (no element selected): start inspecting its first layer. */
  async enterFrame(frameId: string) {
    const tree = store().frameTrees[frameId];
    const first = tree?.[0]?.mid ?? null;
    store().setFrameMode('inspect');
    if (first) await cmd(frameId, { op: 'select', mid: first }).catch(() => undefined);
  },

  async copy() {
    const c = current();
    if (c) {
      const html = await cmd<string>(c.frameId, { op: 'outer-html', mid: c.mid });
      const portable = await cmd<string>(c.frameId, { op: 'outer-html', mid: c.mid, portable: true });
      clip = { kind: 'element', html, portable, frameId: c.frameId };
      writeSystemClipboard(html);
      return;
    }
    const s = store();
    const frames = s.frames.filter((f) => s.selectedIds.includes(f.id));
    if (frames.length === 0) return;
    clip = {
      kind: 'frames',
      frames: frames.map(({ name, html, background, width, height, x, y }) => ({
        name,
        html,
        background,
        width,
        height,
        x,
        y,
      })),
    };
    writeSystemClipboard(frames.map((f) => f.html).join('\n\n'));
  },

  async paste() {
    if (!clip) return;
    const s = store();
    if (clip.kind === 'element') {
      const c = current();
      const frameId = c?.frameId ?? s.selectedId;
      if (!frameId) return;
      // Same frame: the CSS is already there. Another frame: bring the rules along.
      const html = frameId === clip.frameId ? clip.html : clip.portable;
      const mids = await cmd<string[]>(frameId, { op: 'insert-after', mid: c?.mid ?? null, html });
      await select(frameId, mids[0] ?? null);
      return;
    }
    // Frames: paste to the right of the originals, on the active page.
    const minX = Math.min(...clip.frames.map((f) => f.x));
    const maxRight = Math.max(...clip.frames.map((f) => f.x + f.width));
    const created: string[] = [];
    for (const f of clip.frames) {
      const frame = await s.createFrame({ ...f, x: maxRight + 60 + (f.x - minX) });
      created.push(frame.id);
    }
    store().setSelectedIds(created);
  },

  async copyStyle() {
    const c = current();
    if (!c) return;
    styleClip = await cmd<Record<string, string>>(c.frameId, { op: 'get-style', mid: c.mid });
  },

  async pasteStyle() {
    const c = current();
    if (!c || !styleClip) return;
    const mids = store().selectedMids.length > 0 ? store().selectedMids : [c.mid];
    for (const mid of mids) await cmd(c.frameId, { op: 'paste-style', mid, styles: styleClip });
  },

  async group() {
    const c = current();
    if (!c) return;
    const mids = store().selectedMids.length > 0 ? store().selectedMids : [c.mid];
    try {
      const g = await cmd<string>(c.frameId, { op: 'group', mids });
      await select(c.frameId, g);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not group');
    }
  },

  async ungroup() {
    const c = current();
    if (!c) return;
    try {
      const kids = await cmd<string[]>(c.frameId, { op: 'ungroup', mid: c.mid });
      if (kids.length > 0) await cmd(c.frameId, { op: 'select-many', mids: kids });
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not ungroup');
    }
  },

  async reorder(to: 'front' | 'forward' | 'backward' | 'back') {
    const c = current();
    if (!c) return;
    await cmd(c.frameId, { op: 'reorder', mid: c.mid, to });
  },

  /** Copy the selected element's HTML, or the whole frame's. */
  async copyCode(frameId?: string) {
    const c = current();
    if (c && (!frameId || c.frameId === frameId)) {
      writeSystemClipboard(await cmd<string>(c.frameId, { op: 'outer-html', mid: c.mid }));
      return;
    }
    const id = frameId ?? store().selectedId;
    const frame = store().frames.find((f) => f.id === id);
    if (frame) writeSystemClipboard(frame.html);
  },
};

export interface EditorKey {
  key: string;
  code?: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

/**
 * Element/frame shortcuts. Returns true when the key was handled.
 * Undo/redo, tools and zoom stay in App's own handler.
 */
export function handleEditorKey(k: EditorKey): boolean {
  const s = store();
  const hasElement = s.frameMode === 'inspect' && Boolean(s.selectedElement?.mid);
  const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  const code = k.code ?? '';
  const is = (letter: string) => key === letter || code === 'Key' + letter.toUpperCase();
  const bracket = code === 'BracketRight' || key === ']' || key === '}' ? ']' : code === 'BracketLeft' || key === '[' || key === '{' ? '[' : '';

  if (k.mod && is('c')) {
    if (k.alt) void actions.copyStyle();
    else void actions.copy();
    return hasElement || s.selectedIds.length > 0;
  }
  if (k.mod && is('v')) {
    if (k.alt) void actions.pasteStyle();
    else void actions.paste();
    return true;
  }
  if (!hasElement) {
    if (key === 'Enter' && !k.mod && s.selectedIds.length === 1) {
      void actions.enterFrame(s.selectedIds[0]);
      return true;
    }
    return false;
  }
  if (key === 'Delete' || key === 'Backspace') {
    void actions.remove();
    return true;
  }
  if (k.mod && is('d')) {
    void actions.duplicate();
    return true;
  }
  if (k.mod && is('g')) {
    void (k.shift ? actions.ungroup() : actions.group());
    return true;
  }
  if (k.mod && bracket) {
    const up = bracket === ']';
    void actions.reorder(k.alt ? (up ? 'front' : 'back') : up ? 'forward' : 'backward');
    return true;
  }
  if (key === 'Enter' && !k.mod) {
    void actions.nav(k.shift ? 'parent' : 'child');
    return true;
  }
  if (key === 'Tab') {
    void actions.nav(k.shift ? 'prev' : 'next');
    return true;
  }
  return false;
}
