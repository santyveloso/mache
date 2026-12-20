import { useCanvasStore } from '../store/canvasStore';
import { runFrameCommand } from './bridgeClient';
import { notify } from './elementActions';

export interface LibraryListItem {
  id: string;
  category: 'controls' | 'blocks' | 'screens';
  name: string;
  width: number;
  height: number;
  background: string;
  builtIn: boolean;
  hash: string;
}

async function fetchHtml(id: string): Promise<string> {
  const res = await fetch(`/api/library/item?id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Library item not found');
  return ((await res.json()) as { html: string }).html;
}

/** Free spot to the right of the active page's frames. */
function nextSlot(): { x: number; y: number } {
  const s = useCanvasStore.getState();
  const frames = s.frames.filter((f) => f.pageId === s.activePageId);
  if (frames.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.max(...frames.map((f) => f.x + f.width)) + 80,
    y: Math.min(...frames.map((f) => f.y)),
  };
}

/**
 * Use a library item. Screens always become a new frame. Blocks and controls go after the selected layer,
 * else at the end of the selected frame, else into a new frame. `at` (canvas coordinates) places a new frame
 * and `intoFrameId` targets a frame directly (drag and drop). Returns the id of a frame it created.
 */
export async function insertLibraryItem(
  item: LibraryListItem,
  opts: { at?: { x: number; y: number }; intoFrameId?: string } = {},
): Promise<string | null> {
  const s = useCanvasStore.getState();
  try {
    const html = await fetchHtml(item.id);
    const element = s.frameMode === 'inspect' ? s.selectedElement : null;
    const targetFrame =
      item.category === 'screens' ? null : (opts.intoFrameId ?? (element?.mid ? element.frameId : s.selectedId));

    if (targetFrame) {
      const anchor = !opts.intoFrameId && element?.mid && element.frameId === targetFrame ? element.mid : null;
      const mids = await runFrameCommand<string[]>(targetFrame, { op: 'insert-after', mid: anchor, html });
      const st = useCanvasStore.getState();
      if (st.selectedId !== targetFrame) st.selectFrame(targetFrame);
      st.setFrameMode('inspect');
      if (mids[0]) await runFrameCommand(targetFrame, { op: 'select', mid: mids[0] });
      return null;
    }

    const at = opts.at ?? nextSlot();
    const frame = await s.createFrame({
      name: item.name,
      html,
      background: item.background,
      width: item.width,
      height: item.height,
      x: Math.round(at.x),
      y: Math.round(at.y),
    });
    return frame.id;
  } catch (e) {
    notify(e instanceof Error ? e.message : 'Could not insert from library');
    return null;
  }
}
