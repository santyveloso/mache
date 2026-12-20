import type { SelectedElement } from '../../shared/types';
import { useCanvasStore } from '../store/canvasStore';
import { runFrameCommand } from './bridgeClient';
import { notify } from './elementActions';
import { parseQuickEdit } from './quickEdit';

/**
 * Try to do the prompt instantly in the browser. Returns true when it was handled (no AI call needed).
 * `element` is the selected layer in `frameId`, or null for frame-level edits.
 */
export async function tryQuickEdit(prompt: string, frameId: string, element: SelectedElement | null): Promise<boolean> {
  const edit = parseQuickEdit(prompt, element);
  if (!edit) return false;
  const t0 = performance.now();
  try {
    if (edit.frameBackground) {
      await useCanvasStore.getState().commitFrame(frameId, { background: edit.frameBackground });
    } else if (element?.mid) {
      const mid = element.mid;
      if (edit.remove) await runFrameCommand(frameId, { op: 'remove', mid });
      else {
        if (Object.keys(edit.styles).length) await runFrameCommand(frameId, { op: 'set-style', mid, styles: edit.styles });
        if (edit.text !== undefined) await runFrameCommand(frameId, { op: 'set-text', mid, text: edit.text });
        if (edit.hidden) await runFrameCommand(frameId, { op: 'set-hidden', mid, hidden: true });
        // Note: mutating bridge ops already re-emit selection & computed styles to the inspector.
      }
    } else {
      return false;
    }
  } catch {
    return false;
  }
  notify(`⚡ Instant · ${edit.summary} · ${Math.round(performance.now() - t0)}ms`);
  return true;
}
