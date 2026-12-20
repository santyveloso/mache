import type { LayerNode } from '@shared/types';
import { useCanvasStore } from '../store/canvasStore';
import { runFrameCommand } from './bridgeClient';
import { notify } from './elementActions';

export const LIBRARY_CHANGED = 'mache:library-changed';

function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function exportFramePng(frameId: string, scale = 2) {
  download(`/api/frames/${encodeURIComponent(frameId)}/screenshot?scale=${scale}&download=1`);
}

export function exportFrameHtml(frameId: string) {
  download(`/api/frames/${encodeURIComponent(frameId)}/export.html`);
}

function findName(nodes: LayerNode[] | undefined, mid: string): string | null {
  for (const n of nodes ?? []) {
    if (n.mid === mid) return n.name;
    const inner = findName(n.children, mid);
    if (inner) return inner;
  }
  return null;
}

/**
 * Save the selected element (as a block or control, by size) or a frame (as a screen) to the library.
 * Saves straight away with a sensible name: renaming is cheaper than a dialog every time.
 */
export async function saveToLibrary(kind: 'element' | 'frame', frameId?: string) {
  const s = useCanvasStore.getState();
  try {
    let body: Record<string, unknown>;
    if (kind === 'element') {
      const el = s.selectedElement;
      if (!el?.mid) return;
      const html = await runFrameCommand<string>(el.frameId, { op: 'outer-html', mid: el.mid, portable: true });
      const size = await runFrameCommand<{ width: number; height: number }>(el.frameId, { op: 'measure', mid: el.mid });
      const raw = findName(s.frameTrees[el.frameId], el.mid) ?? el.tag;
      const name = raw.replace(/^[.#]/, '').replace(/[-_]+/g, ' ').trim() || el.tag;
      const frame = s.frames.find((f) => f.id === el.frameId);
      body = {
        category: size.width >= 600 ? 'blocks' : 'controls',
        name: name.charAt(0).toUpperCase() + name.slice(1),
        html,
        // Controls get some room around them in the thumbnail.
        width: Math.max(size.width + (size.width < 600 ? 64 : 0), 120),
        height: Math.max(size.height + (size.width < 600 ? 64 : 0), 60),
        background: frame?.background,
      };
      if (size.width < 600) body.html = `<div style="padding:32px">${html}</div>`;
    } else {
      const frame = s.frames.find((f) => f.id === (frameId ?? s.selectedId));
      if (!frame) return;
      body = {
        category: 'screens',
        name: frame.name,
        html: frame.html,
        width: frame.width,
        height: frame.height,
        background: frame.background,
      };
    }
    const res = await fetch('/api/library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('Save failed');
    const item = (await res.json()) as { name: string; category: string };
    window.dispatchEvent(new Event(LIBRARY_CHANGED));
    notify(`Saved “${item.name}” to ${item.category}`);
  } catch (e) {
    notify(e instanceof Error ? e.message : 'Could not save to library');
  }
}
