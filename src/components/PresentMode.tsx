import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { answerAssetRequest } from '../lib/assetCache';
import { buildFrameSrcDoc } from '../lib/iframeBridge';
import { useCanvasStore } from '../store/canvasStore';

/**
 * Present: the clickable prototype, full screen. Starts on the selected frame (or the page's first);
 * clicking a linked element (data-link) goes to its frame; ← → step through the page; Esc leaves.
 */
export function PresentMode() {
  const open = useCanvasStore((s) => s.overlay === 'present');
  const setOverlay = useCanvasStore((s) => s.setOverlay);
  const frames = useCanvasStore((s) => s.frames);
  const tokens = useCanvasStore((s) => s.tokens);
  const activePageId = useCanvasStore((s) => s.activePageId);
  const selectedId = useCanvasStore((s) => s.selectedId);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const pageFrames = useMemo(
    () =>
      frames
        .filter((f) => f.pageId === activePageId)
        .sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x)),
    [frames, activePageId],
  );

  useEffect(() => {
    if (open) setCurrentId(pageFrames.some((f) => f.id === selectedId) ? selectedId : (pageFrames[0]?.id ?? null));
    // only when opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const frame = pageFrames.find((f) => f.id === currentId) ?? null;
  const index = frame ? pageFrames.indexOf(frame) : -1;

  useEffect(() => {
    if (!open) return;
    const go = (d: number) => {
      const next = pageFrames[index + d];
      if (next) setCurrentId(next.id);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverlay(null);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const msg = e.data;
      if (msg?.type === 'mache:resolve-assets') {
        void answerAssetRequest(iframeRef.current?.contentWindow, msg.frameId, msg.urls);
        return;
      }
      if (msg?.type === 'mache:navigate' && typeof msg.target === 'string' && pageFrames.some((f) => f.id === msg.target)) {
        setCurrentId(msg.target);
      } else if (msg?.type === 'mache:key') {
        if (msg.key === 'Escape') setOverlay(null);
        else if (msg.key === 'ArrowRight') go(1);
        else if (msg.key === 'ArrowLeft') go(-1);
      }
    };
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('keydown', onKey);
    window.addEventListener('message', onMsg);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('message', onMsg);
      window.removeEventListener('resize', onResize);
    };
  }, [open, pageFrames, index, setOverlay]);

  const srcDoc = useMemo(
    () => (frame ? buildFrameSrcDoc(`present:${frame.id}`, tokens, frame.html, false, 0) : ''),
    [frame, tokens],
  );

  if (!open) return null;

  // Fit the frame's width to the screen (never upscale); it scrolls vertically like a real page.
  const scale = frame ? Math.min(1, (size.w - 48) / frame.width) : 1;

  return (
    <div className="fixed inset-0 z-[180] flex flex-col bg-[#0e0e0d]">
      <div className="flex h-11 shrink-0 items-center justify-between px-4 text-[12px] text-neutral-400">
        <span className="font-medium text-neutral-200">
          {frame?.name ?? 'Nothing to present'}
          <span className="ml-2 text-neutral-500 tabular-nums">
            {index + 1} / {pageFrames.length}
          </span>
        </span>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous screen" onClick={() => index > 0 && setCurrentId(pageFrames[index - 1].id)} className="rounded-md p-1.5 hover:bg-white/10">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Next screen"
            onClick={() => index < pageFrames.length - 1 && setCurrentId(pageFrames[index + 1].id)}
            className="rounded-md p-1.5 hover:bg-white/10"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Exit present mode" onClick={() => setOverlay(null)} className="ml-2 flex items-center gap-1 rounded-md px-2 py-1 hover:bg-white/10">
            <X className="h-4 w-4" /> Esc
          </button>
        </div>
      </div>
      <div className="flex flex-1 items-start justify-center overflow-hidden pb-6">
        <AnimatePresence mode="wait">
          {frame && (
            <motion.div
              key={frame.id}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              style={{
                width: frame.width,
                height: (size.h - 44 - 24) / scale,
                transform: `scale(${scale})`,
                transformOrigin: 'top center',
                background: frame.background,
              }}
              className="shrink-0 overflow-hidden rounded-md shadow-[0_30px_80px_rgba(0,0,0,0.5)]"
            >
              <iframe ref={iframeRef} title={frame.name} sandbox="allow-scripts" srcDoc={srcDoc} className="h-full w-full border-0" />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
