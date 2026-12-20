import { useCanvasStore } from '../store/canvasStore';
import { runFrameCommand } from './bridgeClient';
import { notify } from './elementActions';

async function upload(file: Blob): Promise<string> {
  const res = await fetch('/api/assets', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
  const body = (await res.json()) as { url?: string; error?: string };
  if (!res.ok || !body.url) throw new Error(body.error ?? 'Upload failed');
  return body.url;
}

function naturalSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 800, h: img.naturalHeight || 600 });
    img.onerror = () => resolve({ w: 800, h: 600 });
    img.src = url;
  });
}

/**
 * Put images on the canvas. Into a frame: after the selected layer (or at the end). Otherwise each image
 * becomes its own frame at `at` (canvas coordinates) or to the right of the page.
 */
export async function placeImages(files: File[], opts: { at?: { x: number; y: number }; intoFrameId?: string } = {}) {
  const images = files.filter((f) => f.type.startsWith('image/'));
  if (images.length === 0) return;
  const s = useCanvasStore.getState();
  try {
    for (const [i, file] of images.entries()) {
      const url = await upload(file);
      const alt = file.name ? file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : '';
      const element = s.frameMode === 'inspect' ? s.selectedElement : null;
      const target = opts.intoFrameId ?? (opts.at ? null : (element?.frameId ?? s.selectedId));
      if (target) {
        const anchor = !opts.intoFrameId && element?.mid && element.frameId === target ? element.mid : null;
        const html = `<img src="${url}" alt="${alt.replace(/"/g, '')}" style="display:block;max-width:100%;height:auto">`;
        const mids = await runFrameCommand<string[]>(target, { op: 'insert-after', mid: anchor, html });
        if (mids[0]) {
          const st = useCanvasStore.getState();
          if (st.selectedId !== target) st.selectFrame(target);
          st.setFrameMode('inspect');
          await runFrameCommand(target, { op: 'select', mid: mids[0] });
        }
        continue;
      }
      const { w, h } = await naturalSize(url);
      const width = Math.min(1280, w);
      const height = Math.round((h / w) * width);
      const pageFrames = s.frames.filter((f) => f.pageId === s.activePageId);
      const at = opts.at
        ? { x: opts.at.x + i * 40, y: opts.at.y + i * 40 }
        : {
            x: pageFrames.length ? Math.max(...pageFrames.map((f) => f.x + f.width)) + 80 : 0,
            y: pageFrames.length ? Math.min(...pageFrames.map((f) => f.y)) : 0,
          };
      await s.createFrame({
        name: alt || 'Image',
        html: `<img src="${url}" alt="${alt.replace(/"/g, '')}" style="display:block;width:100%;height:auto">`,
        background: '#ffffff',
        width,
        height,
        x: Math.round(at.x),
        y: Math.round(at.y),
      });
    }
  } catch (e) {
    notify(e instanceof Error ? e.message : 'Could not add image');
  }
}
