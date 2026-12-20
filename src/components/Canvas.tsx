import type { CommentPin, Frame } from '@shared/types';
import { boundsOf, scaleGroup, type GroupItem, type ResizeHandle } from '../lib/groupResize';
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Loader2,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createFrameHtmlSyncState, reconcileFrameHtml } from '../lib/frameHtmlSync';
import { buildFrameSrcDoc } from '../lib/iframeBridge';
import { snapFramePosition, snapToGrid } from '../lib/snap';
import { useCanvasStore } from '../store/canvasStore';
import { ShaderBackdrop } from './ShaderBackdrop';
import { registerFrameIframe } from '../lib/bridgeClient';
import { GhostFrame, StreamIframe } from './StreamingFrame';
import { FlowArrows } from './FlowArrows';
import { FrameReviewBadge } from './ReviewQueue';
import { placeImages } from '../lib/imageActions';
import { insertLibraryItem, type LibraryListItem } from '../lib/libraryActions';
import { LIBRARY_DRAG_TYPE } from './LibraryPanel';


const HANDLES: { id: ResizeHandle; className: string }[] = [
  { id: 'nw', className: '-top-1.5 -left-1.5 cursor-nwse-resize' },
  { id: 'n', className: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'ne', className: '-top-1.5 -right-1.5 cursor-nesw-resize' },
  { id: 'e', className: 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize' },
  { id: 'se', className: '-right-1.5 -bottom-1.5 cursor-nwse-resize' },
  { id: 's', className: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'sw', className: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
  { id: 'w', className: 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize' },
];

interface CanvasProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  iframeMapRef: React.MutableRefObject<Map<string, HTMLIFrameElement>>;
  selfHtmlRef: React.MutableRefObject<Map<string, string>>;
}

const DOT_MATRIX_COLS = 18;
const DOT_DELAYS = Array.from({ length: DOT_MATRIX_COLS * 2 }, (_, i) => ((i * 7 + (i % 3) * 5) % 14) * 0.08);

function DotMatrixStrip() {
  return (
    <span className="inline-grid grid-cols-18 gap-[2.5px] py-0.5" aria-label="Agent drafting">
      {DOT_DELAYS.map((delay, i) => (
        <span
          key={i}
          style={{ animationDelay: `${delay.toFixed(2)}s` }}
          className="dot-matrix-cell h-[2.5px] w-[2.5px] rounded-[0.5px] bg-[#3b82f6]"
        />
      ))}
    </span>
  );
}

function FrameSurfaceIframe({
  frame,
  tokens,
  inspectActive,
  pointerPassThrough,
  revealEntry,
  iframeMapRef,
  selfHtmlRef,
}: {
  frame: Frame;
  tokens: string;
  inspectActive: boolean;
  pointerPassThrough: boolean;
  revealEntry?: { nonce: number; html: string };
  iframeMapRef: React.MutableRefObject<Map<string, HTMLIFrameElement>>;
  selfHtmlRef: React.MutableRefObject<Map<string, string>>;
}) {
  const historyVersion = useCanvasStore((s) => s.historyVersion);
  const livePatchHtml = useCanvasStore((s) => s.livePatches[frame.id]);
  const hasShader = Boolean(frame.shader);
  const revealNonce = revealEntry && revealEntry.html === frame.html ? revealEntry.nonce : 0;

  const iframeElRef = useRef<HTMLIFrameElement | null>(null);
  const iframeLoadedRef = useRef(false);
  const syncStateRef = useRef(
    createFrameHtmlSyncState({
      frameHtml: frame.html,
      historyVersion,
      revealNonce,
      tokens,
      hasShader,
    }),
  );

  // Pure reconciliation: safe under React 19 StrictMode double-renders.
  const { nextState, decision } = reconcileFrameHtml(syncStateRef.current, {
    frameHtml: frame.html,
    livePatchHtml,
    lastSelfHtml: selfHtmlRef.current.get(frame.id),
    historyVersion,
    revealNonce,
    tokens,
    hasShader,
    iframeLoaded: iframeLoadedRef.current,
  });

  const activeNonce =
    revealEntry && revealEntry.html === nextState.srcDocHtml ? revealEntry.nonce : 0;

  const srcDoc = useMemo(
    () =>
      buildFrameSrcDoc(frame.id, tokens, nextState.srcDocHtml, hasShader, activeNonce) +
      (nextState.reloadNonce ? `<!--r${nextState.reloadNonce}-->` : ''),
    [frame.id, tokens, nextState.srcDocHtml, hasShader, activeNonce, nextState.reloadNonce],
  );
  const prevSrcDocRef = useRef(srcDoc);

  useLayoutEffect(() => {
    syncStateRef.current = nextState;
    if (decision.clearSelf) selfHtmlRef.current.delete(frame.id);
    if (prevSrcDocRef.current !== srcDoc) {
      prevSrcDocRef.current = srcDoc;
      iframeLoadedRef.current = false;
      return;
    }
    if (decision.kind === 'patch' && iframeLoadedRef.current) {
      iframeElRef.current?.contentWindow?.postMessage(
        { type: 'mache:patch-html', frameId: frame.id, html: decision.html },
        '*',
      );
    }
  });

  return (
    <iframe
      ref={(el) => {
        iframeElRef.current = el;
        if (el) iframeMapRef.current.set(frame.id, el);
        else iframeMapRef.current.delete(frame.id);
        registerFrameIframe(frame.id, el);
      }}
      onLoad={(e) => {
        iframeLoadedRef.current = true;
        if (inspectActive) {
          e.currentTarget.contentWindow?.postMessage(
            { type: 'mache:set-inspect', frameId: frame.id, enabled: true },
            '*',
          );
        }
        // If a live patch arrived while the iframe was still loading, apply it now without another reload.
        if (syncStateRef.current.liveHtml !== syncStateRef.current.srcDocHtml) {
          e.currentTarget.contentWindow?.postMessage(
            { type: 'mache:patch-html', frameId: frame.id, html: syncStateRef.current.liveHtml },
            '*',
          );
        }
      }}
      title={frame.name}
      // No allow-same-origin: frame HTML runs in an opaque origin and cannot call /api.
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      className={`relative z-10 h-full w-full border-0 ${
        pointerPassThrough ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
    />
  );
}

export function Canvas({ containerRef, iframeMapRef, selfHtmlRef }: CanvasProps) {
  const {
    frames,
    comments,
    activePageId,
    tokens,
    selectedId,
    selectedIds,
    frameMode,
    agentActiveFrameId,
    agentActiveLabel,
    agentPhase,
    agentChars,
    streamFrames,
    frameLinks,
    revealByFrame,
    activeCommentId,
    tool,
    viewport,
    smoothViewport,
    guides,
    darkMode,
    selectFrame,
    setSelectedIds,
    toggleSelectFrame,
    setFrameMode,
    setActiveCommentId,
    setViewport,
    setGuides,
    pushHistory,
    updateFrameLocal,
    commitFrame,
    createFrame,
    addComment,
    queueComment,
    runComment,
    toggleResolveComment,
    deleteComment,
  } = useCanvasStore();

  const pageFrames = useMemo(
    () => frames.filter((f) => f.pageId === activePageId),
    [frames, activePageId],
  );
  const pageComments = useMemo(
    () => comments.filter((c) => c.pageId === activePageId && !c.resolved && c.status !== 'resolved'),
    [comments, activePageId],
  );

  const [spaceDown, setSpaceDown] = useState(false);
  const [drawingRect, setDrawingRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [pendingComment, setPendingComment] = useState<{
    x: number;
    y: number;
    frameId?: string;
    frameName?: string;
    relX?: number;
    relY?: number;
    text: string;
  } | null>(null);
  const [copiedPinId, setCopiedPinId] = useState<string | null>(null);
  const [resizingId, setResizingId] = useState<string | null>(null);

  const interaction = useRef<
    | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | {
        kind: 'drag';
        id: string;
        startX: number;
        startY: number;
        origX: number;
        origY: number;
        width: number;
        height: number;
        group: { id: string; origX: number; origY: number }[];
        moved: boolean;
      }
    | { kind: 'resize'; id: string; handle: ResizeHandle; startX: number; startY: number; orig: { x: number; y: number; width: number; height: number } }
    | { kind: 'group-resize'; handle: ResizeHandle; startX: number; startY: number; orig: GroupItem[] }
    | { kind: 'draw'; startWorldX: number; startWorldY: number }
    | { kind: 'marquee'; startWorldX: number; startWorldY: number; additive: boolean; initialIds: string[] }
    | null
  >(null);

  // Sync inspect mode into active iframe
  useEffect(() => {
    for (const [id, iframe] of iframeMapRef.current.entries()) {
      iframe.contentWindow?.postMessage(
        { type: 'mache:set-inspect', frameId: id, enabled: id === selectedId && frameMode === 'inspect' },
        '*',
      );
    }
  }, [selectedId, frameMode, iframeMapRef]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const sx = clientX - (rect?.left ?? 0);
    const sy = clientY - (rect?.top ?? 0);
    return {
      x: (sx - viewport.x) / viewport.zoom,
      y: (sy - viewport.y) / viewport.zoom,
    };
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTypingTarget(e.target)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const isZoom = e.ctrlKey || e.metaKey;
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;

      setViewport((prev) => {
        if (isZoom) {
          const factor = Math.exp(-e.deltaY * 0.004);
          const nextZoom = Math.min(4, Math.max(0.1, prev.zoom * factor));
          const scale = nextZoom / prev.zoom;
          return {
            zoom: nextZoom,
            x: cx - (cx - prev.x) * scale,
            y: cy - (cy - prev.y) * scale,
          };
        }
        return { ...prev, x: prev.x - e.deltaX, y: prev.y - e.deltaY };
      }, false);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [containerRef, setViewport]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || tool === 'hand' || spaceDown) {
      e.currentTarget.setPointerCapture(e.pointerId);
      interaction.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origX: viewport.x,
        origY: viewport.y,
      };
      return;
    }

    if (tool === 'comment' && e.button === 0) {
      const pt = screenToWorld(e.clientX, e.clientY);
      const hitFrame = [...pageFrames]
        .reverse()
        .find((f) => pt.x >= f.x && pt.x <= f.x + f.width && pt.y >= f.y && pt.y <= f.y + f.height);
      setPendingComment({
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        ...(hitFrame
          ? {
              frameId: hitFrame.id,
              frameName: hitFrame.name,
              relX: Math.round(pt.x - hitFrame.x),
              relY: Math.round(pt.y - hitFrame.y),
            }
          : {}),
        text: '',
      });
      setActiveCommentId(null);
      return;
    }

    if (tool === 'frame' && e.button === 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const pt = screenToWorld(e.clientX, e.clientY);
      const sx = snapToGrid(pt.x);
      const sy = snapToGrid(pt.y);
      interaction.current = { kind: 'draw', startWorldX: sx, startWorldY: sy };
      setDrawingRect({ x: sx, y: sy, width: 0, height: 0 });
      return;
    }

    if (tool === 'select' && e.button === 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const pt = screenToWorld(e.clientX, e.clientY);
      if (!e.shiftKey) selectFrame(null);
      setActiveCommentId(null);
      setPendingComment(null);
      interaction.current = {
        kind: 'marquee',
        startWorldX: pt.x,
        startWorldY: pt.y,
        additive: e.shiftKey,
        initialIds: e.shiftKey ? [...selectedIds] : [],
      };
      setMarqueeRect({ x: pt.x, y: pt.y, width: 0, height: 0 });
      return;
    }

    selectFrame(null);
    setActiveCommentId(null);
    setPendingComment(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = interaction.current;
    if (!state) return;

    if (state.kind === 'pan') {
      setViewport(
        (prev) => ({
          ...prev,
          x: state.origX + (e.clientX - state.startX),
          y: state.origY + (e.clientY - state.startY),
        }),
        false,
      );
      return;
    }

    if (state.kind === 'drag') {
      const dx = (e.clientX - state.startX) / viewport.zoom;
      const dy = (e.clientY - state.startY) / viewport.zoom;
      if (!state.moved && Math.hypot(dx, dy) < 2) return;
      if (!state.moved) {
        state.moved = true;
        pushHistory();
      }

      const movingIds = new Set(state.group.map((g) => g.id));
      const others = pageFrames.filter((f) => !movingIds.has(f.id));
      const snapped = snapFramePosition(
        { x: state.origX + dx, y: state.origY + dy, width: state.width, height: state.height },
        others,
        viewport.zoom,
        e.altKey,
      );
      const deltaX = snapped.x - state.origX;
      const deltaY = snapped.y - state.origY;
      setGuides(snapped.guides);
      for (const item of state.group) {
        updateFrameLocal(item.id, { x: item.origX + deltaX, y: item.origY + deltaY });
      }
      return;
    }

    if (state.kind === 'resize') {
      const dx = (e.clientX - state.startX) / viewport.zoom;
      const dy = (e.clientY - state.startY) / viewport.zoom;
      let { x, y, width, height } = state.orig;
      const minW = 120;
      const minH = 100;

      if (state.handle.includes('e')) width = Math.max(minW, state.orig.width + dx);
      if (state.handle.includes('s')) height = Math.max(minH, state.orig.height + dy);
      if (state.handle.includes('w')) {
        const nextW = Math.max(minW, state.orig.width - dx);
        x = state.orig.x + (state.orig.width - nextW);
        width = nextW;
      }
      if (state.handle.includes('n')) {
        const nextH = Math.max(minH, state.orig.height - dy);
        y = state.orig.y + (state.orig.height - nextH);
        height = nextH;
      }

      if (!e.altKey) {
        x = snapToGrid(x);
        y = snapToGrid(y);
        width = Math.max(minW, snapToGrid(width));
        height = Math.max(minH, snapToGrid(height));
      } else {
        x = Math.round(x);
        y = Math.round(y);
        width = Math.round(width);
        height = Math.round(height);
      }

      updateFrameLocal(state.id, { x, y, width, height });
      return;
    }

    if (state.kind === 'group-resize') {
      const dx = (e.clientX - state.startX) / viewport.zoom;
      const dy = (e.clientY - state.startY) / viewport.zoom;
      for (const item of scaleGroup(state.orig, state.handle, dx, dy, e.shiftKey)) {
        updateFrameLocal(item.id, { x: item.x, y: item.y, width: item.width, height: item.height });
      }
      return;
    }

    if (state.kind === 'marquee') {
      const pt = screenToWorld(e.clientX, e.clientY);
      const rect = {
        x: Math.min(state.startWorldX, pt.x),
        y: Math.min(state.startWorldY, pt.y),
        width: Math.abs(pt.x - state.startWorldX),
        height: Math.abs(pt.y - state.startWorldY),
      };
      setMarqueeRect(rect);
      if (rect.width > 3 || rect.height > 3) {
        const hits = pageFrames
          .filter(
            (f) =>
              f.x < rect.x + rect.width &&
              f.x + f.width > rect.x &&
              f.y < rect.y + rect.height &&
              f.y + f.height > rect.y,
          )
          .map((f) => f.id);
        const next = state.additive ? Array.from(new Set([...state.initialIds, ...hits])) : hits;
        setSelectedIds(next);
      }
      return;
    }

    if (state.kind === 'draw') {
      const pt = screenToWorld(e.clientX, e.clientY);
      const ex = snapToGrid(pt.x);
      const ey = snapToGrid(pt.y);
      setDrawingRect({
        x: Math.min(state.startWorldX, ex),
        y: Math.min(state.startWorldY, ey),
        width: Math.abs(ex - state.startWorldX),
        height: Math.abs(ey - state.startWorldY),
      });
    }
  };

  // Library drag and drop: onto a frame → append to it; onto empty canvas → new frame at the drop point.
  const handleLibraryDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(LIBRARY_DRAG_TYPE) && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const handleLibraryDrop = (e: React.DragEvent) => {
    const raw = e.dataTransfer.getData(LIBRARY_DRAG_TYPE);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (!raw && files.length === 0) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = (e.clientX - rect.left - viewport.x) / viewport.zoom;
    const y = (e.clientY - rect.top - viewport.y) / viewport.zoom;
    const hit = [...pageFrames]
      .reverse()
      .find((f) => x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height);
    if (!raw) {
      void placeImages(files, hit ? { intoFrameId: hit.id } : { at: { x, y } });
      return;
    }
    const item = JSON.parse(raw) as LibraryListItem;
    void insertLibraryItem(item, hit && item.category !== 'screens' ? { intoFrameId: hit.id } : { at: { x, y } });
  };

  const handlePointerUp = async () => {
    const state = interaction.current;
    interaction.current = null;
    setGuides([]);
    setResizingId(null);
    setMarqueeRect(null);

    if (!state) return;

    if (state.kind === 'drag' && state.moved) {
      const latestFrames = useCanvasStore.getState().frames;
      await Promise.all(
        state.group.map((item) => {
          const frame = latestFrames.find((f) => f.id === item.id);
          return frame ? commitFrame(frame.id, { x: frame.x, y: frame.y }) : Promise.resolve();
        }),
      );
    } else if (state.kind === 'resize') {
      const frame = useCanvasStore.getState().frames.find((f) => f.id === state.id);
      if (frame) {
        await commitFrame(frame.id, { x: frame.x, y: frame.y, width: frame.width, height: frame.height });
      }
    } else if (state.kind === 'group-resize') {
      const latestFrames = useCanvasStore.getState().frames;
      await Promise.all(
        state.orig.map((item) => {
          const frame = latestFrames.find((f) => f.id === item.id);
          return frame
            ? commitFrame(frame.id, { x: frame.x, y: frame.y, width: frame.width, height: frame.height })
            : Promise.resolve();
        }),
      );
    } else if (state.kind === 'draw' && drawingRect) {
      const rect = drawingRect;
      setDrawingRect(null);
      await createFrame(rect.width >= 40 && rect.height >= 40 ? rect : { x: rect.x, y: rect.y, width: 480, height: 360 });
    }
  };

  const startDragFrame = (e: React.PointerEvent, frame: Frame) => {
    if (e.button === 1 || e.button === 2 || tool === 'hand' || spaceDown) return;
    if (tool === 'comment') return;
    e.stopPropagation();
    if (selectedId === frame.id && frameMode !== 'frame') return;

    if (e.shiftKey) {
      toggleSelectFrame(frame.id);
      return;
    }

    const activeSelection = selectedIds.includes(frame.id) ? selectedIds : [frame.id];
    if (!selectedIds.includes(frame.id)) {
      selectFrame(frame.id);
    }

    const group = activeSelection
      .map((id) => pageFrames.find((f) => f.id === id))
      .filter((f): f is Frame => Boolean(f))
      .map((f) => ({ id: f.id, origX: f.x, origY: f.y }));

    containerRef.current?.setPointerCapture(e.pointerId);
    interaction.current = {
      kind: 'drag',
      id: frame.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: frame.x,
      origY: frame.y,
      width: frame.width,
      height: frame.height,
      group,
      moved: false,
    };
  };

  const startResizeFrame = (e: React.PointerEvent, frame: Frame, handle: ResizeHandle) => {
    e.stopPropagation();
    pushHistory();
    setResizingId(frame.id);
    containerRef.current?.setPointerCapture(e.pointerId);
    interaction.current = {
      kind: 'resize',
      id: frame.id,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      orig: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
    };
  };

  const groupFrames = useMemo(
    () => (selectedIds.length > 1 ? pageFrames.filter((f) => selectedIds.includes(f.id)) : []),
    [pageFrames, selectedIds],
  );
  const groupBounds = groupFrames.length > 1 ? boundsOf(groupFrames) : null;

  const startResizeGroup = (e: React.PointerEvent, handle: ResizeHandle) => {
    e.stopPropagation();
    if (groupFrames.length < 2) return;
    pushHistory();
    containerRef.current?.setPointerCapture(e.pointerId);
    interaction.current = {
      kind: 'group-resize',
      handle,
      startX: e.clientX,
      startY: e.clientY,
      orig: groupFrames.map((f) => ({ id: f.id, x: f.x, y: f.y, width: f.width, height: f.height })),
    };
  };

  const dotSpacing = Math.max(12, 24 * viewport.zoom);
  const bgStyle = useMemo(
    () => ({
      backgroundColor: darkMode ? '#10100f' : '#f4f3ef',
      backgroundImage: `radial-gradient(circle, ${
        darkMode ? 'rgba(255, 255, 255, 0.11)' : 'rgba(22, 22, 20, 0.14)'
      } 1px, transparent 1px)`,
      backgroundSize: `${dotSpacing}px ${dotSpacing}px`,
      backgroundPosition: `${viewport.x % dotSpacing}px ${viewport.y % dotSpacing}px`,
    }),
    [darkMode, dotSpacing, viewport.x, viewport.y],
  );

  const cursorClass =
    tool === 'hand' || spaceDown
      ? 'cursor-grab active:cursor-grabbing'
      : tool === 'frame' || tool === 'comment'
        ? 'cursor-crosshair'
        : 'cursor-default';

  return (
    <div
      ref={containerRef}
      style={bgStyle}
      onPointerDown={handleCanvasPointerDown}
      onDragOver={handleLibraryDragOver}
      onDrop={handleLibraryDrop}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={`relative h-full w-full overflow-hidden transition-colors duration-300 select-none ${cursorClass}`}
    >
      <div
        style={{
          transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
          transformOrigin: '0 0',
        }}
        className={`absolute top-0 left-0 will-change-transform ${smoothViewport ? 'viewport-smooth' : ''}`}
      >
        {pageFrames.map((frame) => {
          const selected = selectedIds.includes(frame.id);
          const isSingleSelected = selected && selectedIds.length === 1;
          const activeMode = isSingleSelected ? frameMode : 'frame';
          const pointerPassThrough = activeMode === 'inspect' || activeMode === 'play';
          const agentActive = frame.id === agentActiveFrameId;

          return (
            <div
              key={frame.id}
              style={{
                transform: `translate3d(${frame.x}px, ${frame.y}px, 0)`,
                width: frame.width,
                height: frame.height,
                zIndex: selected ? 999 : frame.zIndex,
              }}
              onPointerDown={(e) => startDragFrame(e, frame)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const st = useCanvasStore.getState();
                if (!st.selectedIds.includes(frame.id)) selectFrame(frame.id);
                st.setContextMenu({ x: e.clientX, y: e.clientY, kind: 'frame', frameId: frame.id });
              }}
              onDoubleClick={(e) => {
                if (tool === 'comment') return;
                e.stopPropagation();
                selectFrame(frame.id);
                setFrameMode(activeMode === 'inspect' ? 'frame' : 'inspect');
              }}
              className="group absolute top-0 left-0"
            >
              {/* Frame label + quick annotate button */}
              <div
                onPointerDown={(e) => {
                  if (pointerPassThrough) setFrameMode('frame');
                  startDragFrame(e, frame);
                }}
                style={{
                  transform: `scale(${1 / Math.max(viewport.zoom, 0.5)})`,
                  transformOrigin: 'bottom left',
                }}
                className={`absolute -top-6 left-0 flex cursor-grab items-center gap-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  agentActive
                    ? 'text-[#3b82f6]'
                    : selected
                      ? 'text-[#d94e28]'
                      : darkMode
                        ? 'text-neutral-500 group-hover:text-neutral-300'
                        : 'text-neutral-500 group-hover:text-neutral-800'
                }`}
              >
                <span>{frame.name}</span>
                {!agentActive && <FrameReviewBadge frameId={frame.id} />}
                {agentActive && <DotMatrixStrip />}
                {agentActive && agentActiveLabel && (
                  <span className="max-w-44 truncate text-[10px] font-normal text-[#3b82f6]/80">
                    {agentActiveLabel}
                  </span>
                )}
                {agentActive && agentPhase && (
                  <span className="tabular-nums text-[10px] font-normal text-[#3b82f6]/70">
                    {agentPhase === 'thinking'
                      ? 'thinking…'
                      : `writing · ${agentChars >= 1000 ? `${(agentChars / 1000).toFixed(1)}k` : agentChars}`}
                  </span>
                )}
                {activeMode === 'inspect' && (
                  <span className="rounded bg-[#d94e28] px-1.5 py-0.5 text-[9px] text-white">
                    Inspect
                  </span>
                )}
                {activeMode === 'play' && (
                  <span className="rounded bg-neutral-900 px-1.5 py-0.5 text-[9px] text-white">
                    Play
                  </span>
                )}
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveCommentId(null);
                    setPendingComment({
                      x: frame.x + frame.width + 14,
                      y: frame.y,
                      frameId: frame.id,
                      frameName: frame.name,
                      relX: frame.width + 14,
                      relY: 0,
                      text: '',
                    });
                  }}
                  title="Add feedback note on this frame"
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition ${
                    selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                  } ${
                    darkMode
                      ? 'bg-white/10 text-neutral-200 hover:bg-[#d94e28] hover:text-white'
                      : 'bg-black/6 text-neutral-700 hover:bg-[#d94e28] hover:text-white'
                  }`}
                >
                  <MessageSquarePlus className="h-2.5 w-2.5" />
                  Note
                </button>
              </div>

              {/* Artboard surface */}
              <div
                style={{ background: frame.background ?? '#ffffff' }}
                className={`relative h-full w-full overflow-hidden rounded-[2px] transition-shadow duration-200 ${
                  agentActive
                    ? 'shadow-[0_0_0_2px_#3b82f6,0_12px_36px_rgba(59,130,246,0.18)]'
                    : selected
                      ? 'shadow-[0_14px_38px_rgba(0,0,0,0.12)] ring-2 ring-[#d94e28]'
                      : darkMode
                        ? 'shadow-[0_12px_36px_rgba(0,0,0,0.45)] ring-1 ring-white/12 group-hover:ring-white/30'
                        : 'shadow-[0_1px_3px_rgba(0,0,0,0.06),0_12px_32px_rgba(0,0,0,0.06)] ring-1 ring-black/10 group-hover:ring-black/25'
                }`}
              >
                {frame.shader && (
                  <ShaderBackdrop config={frame.shader} width={frame.width} height={frame.height} />
                )}
                <FrameSurfaceIframe
                  frame={frame}
                  tokens={tokens}
                  inspectActive={selected && frameMode === 'inspect'}
                  pointerPassThrough={pointerPassThrough}
                  revealEntry={revealByFrame[frame.id]}
                  iframeMapRef={iframeMapRef}
                  selfHtmlRef={selfHtmlRef}
                />
                {streamFrames[frame.id] && (
                  <div className="absolute inset-0 z-20" style={{ background: streamFrames[frame.id].background }}>
                    <StreamIframe streamKey={frame.id} html={streamFrames[frame.id].html} tokens={tokens} />
                  </div>
                )}
              </div>

              {/* Resize handles */}
              {isSingleSelected &&
                activeMode === 'frame' &&
                HANDLES.map((h) => (
                  <div
                    key={h.id}
                    onPointerDown={(e) => startResizeFrame(e, frame, h.id)}
                    className={`absolute h-3 w-3 rounded-[3px] border-[1.5px] border-[#d94e28] bg-white shadow-xs transition-transform hover:scale-125 ${h.className}`}
                  />
                ))}

              {/* Live size badge */}
              {(selected || resizingId === frame.id) && (
                <div
                  style={{
                    transform: `translateX(-50%) scale(${1 / Math.max(viewport.zoom, 0.5)})`,
                    transformOrigin: 'top center',
                  }}
                  className="tabular-nums absolute -bottom-7 left-1/2 rounded-md bg-[#d94e28] px-1.5 py-0.5 font-mono text-[10px] font-medium whitespace-nowrap text-white shadow-sm"
                >
                  {frame.width} × {frame.height}
                </div>
              )}

              {/* Elyx-style semantic caption below frame */}
              {frame.caption && !selected && (
                <div
                  style={{
                    transform: `scale(${1 / Math.max(viewport.zoom, 0.55)})`,
                    transformOrigin: 'top left',
                    maxWidth: frame.width,
                  }}
                  className={`pointer-events-none absolute -bottom-6 left-0 truncate text-[11px] ${
                    darkMode ? 'text-neutral-500' : 'text-neutral-500'
                  }`}
                >
                  {frame.caption}
                </div>
              )}
            </div>
          );
        })}

        {/* Pinned annotations (follow anchored frame when dragged) */}
        {pageComments.map((pin: CommentPin, idx) => {
          const open = activeCommentId === pin.id;
          const anchor = pin.frameId ? pageFrames.find((f) => f.id === pin.frameId) : undefined;
          const px = anchor && pin.relX !== undefined ? anchor.x + pin.relX : pin.x;
          const py = anchor && pin.relY !== undefined ? anchor.y + pin.relY : pin.y;
          const status = pin.status ?? (pin.resolved ? 'resolved' : 'open');

          const pinColor =
            status === 'running'
              ? 'bg-emerald-500 animate-pulse'
              : status === 'resolved'
                ? 'bg-emerald-600'
                : status === 'queued'
                  ? 'bg-amber-500'
                  : status === 'error'
                    ? 'bg-red-500'
                    : 'bg-[#d94e28]';

          const copyPrompt = async () => {
            const target = anchor ? `frame "${anchor.name}" (${anchor.id})` : 'canvas';
            const el = pin.elementTag ? ` on <${pin.elementTag}> (${pin.selector})` : '';
            const prompt = `Apply Mâché feedback (${pin.id}) to ${target}${el}: "${pin.text}". Then call resolve_comment with id "${pin.id}" and a short reply.`;
            await navigator.clipboard.writeText(prompt);
            setCopiedPinId(pin.id);
            window.setTimeout(() => setCopiedPinId(null), 1600);
          };

          return (
            <div
              key={pin.id}
              style={{
                transform: `translate3d(${px}px, ${py}px, 0) scale(${1 / Math.max(viewport.zoom, 0.05)})`,
                transformOrigin: 'top left',
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className={`absolute top-0 left-0 ${open ? 'z-[1005]' : 'z-[1001]'}`}
            >
              <button
                type="button"
                onClick={() => setActiveCommentId(open ? null : pin.id)}
                className={`flex h-7 w-7 items-center justify-center rounded-full rounded-tl-xs border-2 border-white text-[11px] font-semibold text-white shadow-md transition-transform hover:scale-110 ${pinColor}`}
              >
                {status === 'running' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : status === 'resolved' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : status === 'queued' ? (
                  <Clock className="h-3 w-3" />
                ) : status === 'error' ? (
                  <AlertCircle className="h-3.5 w-3.5" />
                ) : (
                  idx + 1
                )}
              </button>

              <AnimatePresence>
                {open && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.94, y: -4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.94, y: -4 }}
                    transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                    className={`mt-2 w-72 rounded-2xl border p-3.5 shadow-2xl ${
                      darkMode ? 'border-white/10 bg-[#181817] text-neutral-100' : 'border-black/10 bg-white text-neutral-900'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {anchor && (
                          <span
                            className={`truncate rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              darkMode ? 'bg-white/10 text-neutral-300' : 'bg-black/6 text-neutral-700'
                            }`}
                          >
                            {anchor.name}
                          </span>
                        )}
                        {pin.elementTag && (
                          <span className="rounded bg-[#d94e28]/15 px-1 py-0.5 font-mono text-[10px] text-[#d94e28]">
                            &lt;{pin.elementTag}&gt;
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-0.5">
                        <button
                          type="button"
                          onClick={copyPrompt}
                          title="Copy prompt for MCP agent"
                          className="rounded p-1 text-neutral-400 transition hover:bg-black/5 hover:text-neutral-200"
                        >
                          {copiedPinId === pin.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleResolveComment(pin.id)}
                          title={status === 'resolved' ? 'Reopen' : 'Mark resolved'}
                          className={`rounded p-1 transition ${
                            status === 'resolved' ? 'text-emerald-500' : 'text-neutral-400 hover:bg-black/5 hover:text-emerald-500'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteComment(pin.id)}
                          title="Delete"
                          className="rounded p-1 text-neutral-400 transition hover:bg-red-500/15 hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <p className={`text-xs leading-relaxed ${status === 'resolved' ? 'line-through opacity-55' : ''}`}>
                      {pin.text}
                    </p>

                    {status === 'queued' && (
                      <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-amber-500/12 px-2.5 py-1.5 text-[11px] text-amber-500">
                        <Clock className="h-3 w-3 shrink-0" />
                        Queued — ask your MCP agent to check pending feedback.
                      </div>
                    )}

                    {pin.reply && (
                      <div
                        className={`mt-2.5 rounded-xl border px-2.5 py-2 text-[11px] leading-relaxed ${
                          darkMode
                            ? 'border-emerald-500/20 bg-emerald-500/8 text-emerald-200'
                            : 'border-emerald-600/20 bg-emerald-50 text-emerald-900'
                        }`}
                      >
                        <span className="mb-0.5 block font-mono text-[9px] font-semibold text-emerald-500 uppercase">
                          Applied{pin.durationMs ? ` · ${(pin.durationMs / 1000).toFixed(1)}s` : ''}
                        </span>
                        {pin.reply}
                      </div>
                    )}

                    {pin.error && (
                      <div className="mt-2.5 rounded-xl border border-red-500/25 bg-red-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-red-400">
                        {pin.error}
                      </div>
                    )}

                    {anchor && status !== 'resolved' && status !== 'running' && (
                      <div className="mt-3 flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => runComment(pin.id).catch(() => undefined)}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#d94e28] px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-[#c24220]"
                        >
                          <Sparkles className="h-3 w-3" />
                          Run AI
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await queueComment(pin.id);
                            await copyPrompt();
                          }}
                          className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            darkMode
                              ? 'border-white/12 bg-white/5 text-neutral-200 hover:bg-white/10'
                              : 'border-black/10 bg-neutral-50 text-neutral-700 hover:bg-black/5'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          Queue MCP
                        </button>
                      </div>
                    )}

                    {status === 'running' && (
                      <div className="mt-3 flex items-center justify-center gap-2 rounded-xl bg-emerald-500/12 py-1.5 text-[11px] font-medium text-emerald-500">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Applying feedback…
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}

        {/* Pending new annotation composer */}
        {pendingComment && (
          <div
            style={{
              transform: `translate3d(${pendingComment.x}px, ${pendingComment.y}px, 0) scale(${1 / Math.max(viewport.zoom, 0.05)})`,
              transformOrigin: 'top left',
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute top-0 left-0 z-[1006]"
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-full rounded-tl-xs border-2 border-white bg-[#d94e28] text-xs font-bold text-white shadow-md">
              +
            </div>
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: -4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 480, damping: 34 }}
              className={`mt-2 w-76 rounded-2xl border p-3 shadow-2xl ${
                darkMode ? 'border-white/10 bg-[#181817] text-white' : 'border-black/10 bg-white text-neutral-900'
              }`}
            >
              {pendingComment.frameName && (
                <div className="mb-1.5 flex items-center gap-1.5">
                  <span className="rounded-md bg-[#d94e28]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#d94e28]">
                    {pendingComment.frameName}
                  </span>
                  <span className="text-[10px] text-neutral-400">Anchored to frame</span>
                </div>
              )}
              <textarea
                rows={2}
                autoFocus
                name="mache-annotation-note"
                autoComplete="off"
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                placeholder="e.g. Add a gradient background and make the hero headline bolder…"
                value={pendingComment.text}
                onChange={(e) => setPendingComment({ ...pendingComment, text: e.target.value })}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    if (!pendingComment.text.trim()) return;
                    await addComment({
                      x: pendingComment.x,
                      y: pendingComment.y,
                      frameId: pendingComment.frameId,
                      relX: pendingComment.relX,
                      relY: pendingComment.relY,
                      text: pendingComment.text,
                      status: pendingComment.frameId ? 'queued' : 'open',
                    });
                    setPendingComment(null);
                  } else if (e.key === 'Escape') {
                    setPendingComment(null);
                  }
                }}
                className="w-full resize-none bg-transparent text-xs leading-relaxed outline-none placeholder:text-neutral-500"
              />
              <div className="mt-2 flex items-center justify-between gap-1.5">
                <span className="text-[10px] text-neutral-400">⌘↵ to save · Esc cancel</span>
                <div className="flex gap-1">
                  {pendingComment.frameId && (
                    <button
                      type="button"
                      disabled={!pendingComment.text.trim()}
                      onClick={async () => {
                        if (!pendingComment.text.trim()) return;
                        const pin = await addComment({
                          x: pendingComment.x,
                          y: pendingComment.y,
                          frameId: pendingComment.frameId,
                          relX: pendingComment.relX,
                          relY: pendingComment.relY,
                          text: pendingComment.text,
                          status: 'open',
                        });
                        setPendingComment(null);
                        runComment(pin.id).catch(() => undefined);
                      }}
                      className="flex items-center gap-1 rounded-lg bg-[#d94e28] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[#c24220] disabled:opacity-45"
                    >
                      <Sparkles className="h-3 w-3" />
                      Run AI
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!pendingComment.text.trim()}
                    onClick={async () => {
                      if (!pendingComment.text.trim()) return;
                      await addComment({
                        x: pendingComment.x,
                        y: pendingComment.y,
                        frameId: pendingComment.frameId,
                        relX: pendingComment.relX,
                        relY: pendingComment.relY,
                        text: pendingComment.text,
                        status: pendingComment.frameId ? 'queued' : 'open',
                      });
                      setPendingComment(null);
                    }}
                    className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                      darkMode
                        ? 'border-white/12 bg-white/8 text-white hover:bg-white/15'
                        : 'border-black/10 bg-neutral-100 text-neutral-800 hover:bg-black/10'
                    }`}
                  >
                    <Send className="h-3 w-3" />
                    {pendingComment.frameId ? 'Queue' : 'Pin'}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}

        {/* Alignment guides */}
        {guides.map((g, i) =>
          g.orientation === 'vertical' ? (
            <div
              key={`v-${g.position}-${i}`}
              style={{ left: g.position, top: -10000, height: 20000 }}
              className="pointer-events-none absolute w-px bg-[#d94e28]"
            />
          ) : (
            <div
              key={`h-${g.position}-${i}`}
              style={{ top: g.position, left: -10000, width: 20000 }}
              className="pointer-events-none absolute h-px bg-[#d94e28]"
            />
          ),
        )}

        {/* Flow links: an arrow from each linked element to the frame it opens */}
        <FlowArrows frames={pageFrames} links={frameLinks} zoom={viewport.zoom} />

        {/* Frames being generated, drawn in their final slots */}
        {Object.values(streamFrames)
          .filter((st) => !st.frameId && st.pageId === activePageId)
          .map((st) => (
            <GhostFrame key={st.key} stream={st} tokens={tokens} zoom={viewport.zoom} />
          ))}

        {/* Multi-selection box: drag a handle to scale every selected frame together (Shift keeps proportions) */}
        {groupBounds && !marqueeRect && (
          <div
            style={{
              left: groupBounds.x - 6 / viewport.zoom,
              top: groupBounds.y - 6 / viewport.zoom,
              width: groupBounds.width + 12 / viewport.zoom,
              height: groupBounds.height + 12 / viewport.zoom,
              borderWidth: 1.5 / viewport.zoom,
            }}
            className="pointer-events-none absolute z-[1005] border-dashed border-[#d94e28]"
          >
            {HANDLES.map((h) => (
              <div
                key={h.id}
                data-group-handle={h.id}
                onPointerDown={(e) => startResizeGroup(e, h.id)}
                style={{ transform: `${h.id === 'n' || h.id === 's' ? 'translateX(-50%) ' : ''}${h.id === 'e' || h.id === 'w' ? 'translateY(-50%) ' : ''}scale(${1 / viewport.zoom})` }}
                className={`pointer-events-auto absolute h-3 w-3 rounded-[3px] border-[1.5px] border-[#d94e28] bg-white shadow-xs ${h.className.replace(/-?translate-[xy]-1\/2/g, '')}`}
              />
            ))}
            <div
              style={{ transform: `scale(${1 / viewport.zoom})`, transformOrigin: 'bottom right', bottom: '100%', right: 0, marginBottom: 6 / viewport.zoom }}
              className="tabular-nums absolute rounded-md bg-[#d94e28] px-1.5 py-0.5 font-mono text-[10px] font-medium whitespace-nowrap text-white shadow-sm"
            >
              {groupFrames.length} frames · {Math.round(groupBounds.width)} × {Math.round(groupBounds.height)}
            </div>
          </div>
        )}

        {/* Marquee multi-select box */}
        {marqueeRect && (marqueeRect.width > 3 || marqueeRect.height > 3) && (
          <div
            style={{
              left: marqueeRect.x,
              top: marqueeRect.y,
              width: marqueeRect.width,
              height: marqueeRect.height,
            }}
            className="pointer-events-none absolute z-[1010] border border-[#3b82f6] bg-[#3b82f6]/10"
          />
        )}

        {/* Frame draw preview */}
        {drawingRect && (
          <div
            style={{
              left: drawingRect.x,
              top: drawingRect.y,
              width: drawingRect.width,
              height: drawingRect.height,
            }}
            className="pointer-events-none absolute border-[1.5px] border-dashed border-[#d94e28] bg-[#d94e28]/6"
          />
        )}
      </div>
    </div>
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}
