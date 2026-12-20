import type { LayerNode, SelectedElement } from '@shared/types';
import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';
import { BottomDock } from './components/BottomDock';
import { Canvas } from './components/Canvas';
import { LeftSidebar } from './components/LeftSidebar';
import { LogoPickerModal } from './components/Logos';
import { PromptBar } from './components/PromptBar';
import { RightInspector } from './components/RightInspector';
import { TasteModal } from './components/TasteModal';
import { TopBar } from './components/TopBar';
import { ContextMenu } from './components/ContextMenu';
import { CommandPalette } from './components/CommandPalette';
import { PresentMode } from './components/PresentMode';
import { ShipModal } from './components/ShipModal';
import { handleBridgeResult } from './lib/bridgeClient';
import { actions, handleEditorKey } from './lib/elementActions';
import { placeImages } from './lib/imageActions';
import { answerAssetRequest } from './lib/assetCache';
import { useCanvasStore } from './store/canvasStore';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const iframeMapRef = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const selfHtmlRef = useRef<Map<string, string>>(new Map());
  const htmlSaveTimers = useRef<Map<string, number>>(new Map());
  const burstPushedRef = useRef<string | null>(null);
  const burstResetTimer = useRef<number | null>(null);
  const didInitialFit = useRef(false);
  const handleFocusFrameRef = useRef<((id: string) => void) | null>(null);

  const {
    connect,
    loading,
    activePageId,
    selectedId,
    selectedIds,
    frameMode,
    historyVersion,
    darkMode,
    logoId,
    logoModalOpen,
    setTool,
    setViewport,
    fitToScreen,
    selectFrame,
    setFrameMode,
    setSelectedElement,
    setFrameTree,
    setLogoId,
    setLogoModalOpen,
    pushHistory,
    duplicateFrame,
    deleteFrame,
    updateFrameLocal,
    commitFrame,
    undo,
    redo,
  } = useCanvasStore();

  useEffect(() => {
    selfHtmlRef.current.clear();
    // Cancel any debounced pre-undo saves so they cannot overwrite an undo/redo on the server.
    for (const [id, timer] of htmlSaveTimers.current.entries()) {
      window.clearTimeout(timer);
      useCanvasStore.getState().setFrameHtmlDirty(id, false);
    }
    htmlSaveTimers.current.clear();
  }, [historyVersion]);

  useEffect(() => connect(), [connect]);

  const handleFit = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    fitToScreen(el.clientWidth, el.clientHeight);
  }, [fitToScreen]);

  // Fit smoothly once initial frames arrive or when switching pages
  useEffect(() => {
    if (loading) return;
    if (!didInitialFit.current) {
      didInitialFit.current = true;
      window.requestAnimationFrame(() => handleFit());
    }
  }, [loading, handleFit]);

  useEffect(() => {
    if (!loading && didInitialFit.current) {
      handleFit();
    }
  }, [activePageId, loading, handleFit]);

  // Listen to iframe bridge messages (element selection & live HTML edits)
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object' || typeof msg.frameId !== 'string') return;
      // Only trust messages coming from the iframe that owns this frameId.
      const owner = iframeMapRef.current.get(msg.frameId);
      if (!owner || e.source !== owner.contentWindow) return;
      if (handleBridgeResult(msg)) return;
      if (msg.type === 'mache:tree') {
        if (Array.isArray(msg.nodes)) setFrameTree(msg.frameId, msg.nodes as LayerNode[]);
        return;
      }
      if (msg.type === 'mache:shortcut') {
        if (msg.action === 'undo') undo();
        else if (msg.action === 'redo') redo();
        return;
      }
      if (msg.type === 'mache:key' && typeof msg.key === 'string') {
        const k = { key: msg.key, code: String(msg.code ?? ''), mod: !!msg.mod, shift: !!msg.shift, alt: !!msg.alt };
        if (!handleEditorKey(k) && k.key === 'Escape') {
          // Escape inside a frame: step out of inspect mode, like in the parent.
          useCanvasStore.getState().setFrameMode('frame');
        }
        if (k.mod && k.key.toLowerCase() === 'j') promptInputRef.current?.focus();
        if (k.mod && k.key.toLowerCase() === 'k') useCanvasStore.getState().setOverlay('palette');
        return;
      }
      if (msg.type === 'mache:resolve-assets') {
        void answerAssetRequest(owner.contentWindow, msg.frameId, msg.urls);
        return;
      }
      if (msg.type === 'mache:drop-files' && Array.isArray(msg.files)) {
        void placeImages(msg.files.filter((f: unknown): f is File => f instanceof File), { intoFrameId: msg.frameId });
        return;
      }
      if (msg.type === 'mache:links' && Array.isArray(msg.links)) {
        useCanvasStore.setState((s) => ({ frameLinks: { ...s.frameLinks, [msg.frameId]: msg.links } }));
        return;
      }
      if (msg.type === 'mache:navigate' && typeof msg.target === 'string') {
        // Play mode on the canvas: follow the link to the target frame.
        const st = useCanvasStore.getState();
        const target = st.frames.find((f) => f.id === msg.target);
        if (target) {
          st.selectFrame(target.id);
          st.setFrameMode('play');
          handleFocusFrameRef.current?.(target.id);
        }
        return;
      }
      if (msg.type === 'mache:multi-selected' && Array.isArray(msg.mids)) {
        useCanvasStore.getState().setSelectedMids(msg.mids.filter((m: unknown) => typeof m === 'string'));
        return;
      }
      if (msg.type === 'mache:contextmenu' && typeof msg.x === 'number' && typeof msg.y === 'number') {
        const r = owner.getBoundingClientRect();
        const scale = owner.offsetWidth > 0 ? r.width / owner.offsetWidth : 1;
        useCanvasStore.getState().setContextMenu({
          x: r.left + msg.x * scale,
          y: r.top + msg.y * scale,
          kind: 'element',
          frameId: msg.frameId,
        });
        return;
      }
      if (msg.type === 'mache:element-selected') {
        setSelectedElement((msg.element ?? null) as SelectedElement | null);
      } else if (msg.type === 'mache:html-updated' && typeof msg.frameId === 'string' && typeof msg.html === 'string') {
        const id = msg.frameId;
        const html = msg.html;
        if (burstPushedRef.current !== id) {
          pushHistory();
          burstPushedRef.current = id;
        }
        if (burstResetTimer.current) window.clearTimeout(burstResetTimer.current);
        burstResetTimer.current = window.setTimeout(() => {
          burstPushedRef.current = null;
        }, 900);

        selfHtmlRef.current.set(id, html);
        updateFrameLocal(id, { html });
        const st = useCanvasStore.getState();
        st.setFrameHtmlDirty(id, true);
        const prevTimer = htmlSaveTimers.current.get(id);
        if (prevTimer) window.clearTimeout(prevTimer);
        const timerId = window.setTimeout(() => {
          htmlSaveTimers.current.delete(id);
          commitFrame(id, { html })
            .catch(() => undefined)
            .finally(() => {
              if (!htmlSaveTimers.current.has(id)) {
                useCanvasStore.getState().setFrameHtmlDirty(id, false);
              }
            });
        }, 350);
        htmlSaveTimers.current.set(id, timerId);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [setSelectedElement, setFrameTree, updateFrameLocal, commitFrame, pushHistory, undo, redo]);

  const handleApplyElementStyle = useCallback(
    (frameId: string, selector: string, styles: Record<string, string>, text?: string) => {
      const iframe = iframeMapRef.current.get(frameId);
      iframe?.contentWindow?.postMessage(
        { type: 'mache:apply-style', frameId, selector, styles, text },
        '*',
      );
    },
    [],
  );

  const handleFocusFrame = useCallback(
    (id: string) => {
      const el = containerRef.current;
      const frame = useCanvasStore.getState().frames.find((f) => f.id === id);
      if (!el || !frame) return;
      const pad = 160;
      const zoom = Math.min(
        1.1,
        Math.max(
          0.25,
          Math.min((el.clientWidth - pad * 2) / frame.width, (el.clientHeight - pad * 2) / frame.height),
        ),
      );
      setViewport(
        {
          zoom,
          x: (el.clientWidth - frame.width * zoom) / 2 - frame.x * zoom,
          y: (el.clientHeight - frame.height * zoom) / 2 - frame.y * zoom,
        },
        true,
      );
    },
    [setViewport],
  );
  handleFocusFrameRef.current = handleFocusFrame;

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const st = useCanvasStore.getState();
        st.setOverlay(st.overlay === 'palette' ? null : 'palette');
        return;
      }
      if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        promptInputRef.current?.focus();
        promptInputRef.current?.select();
        return;
      }
      // Plain ⌘V is left to the paste event, which can also see images copied from outside.
      const plainPaste = mod && !e.altKey && (e.key.toLowerCase() === 'v' || e.code === 'KeyV');
      if (!plainPaste && handleEditorKey({ key: e.key, code: e.code, mod, shift: e.shiftKey, alt: e.altKey })) {
        e.preventDefault();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd' && selectedIds.length > 0) {
        e.preventDefault();
        selectedIds.forEach((id) => duplicateFrame(id));
        return;
      }
      if (e.key === 'Escape') {
        if (frameMode !== 'frame') {
          setFrameMode('frame');
          return;
        }
        selectFrame(null);
        setTool('select');
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedIds.length > 0 && frameMode === 'frame') {
        e.preventDefault();
        selectedIds.forEach((id) => deleteFrame(id));
        return;
      }
      if (mod) return;

      switch (e.key.toLowerCase()) {
        case 'v':
          setTool('select');
          break;
        case 'h':
          setTool('hand');
          break;
        case 'f':
          setTool('frame');
          break;
        case 'c':
          setTool('comment');
          break;
        case 'p':
          useCanvasStore.getState().setOverlay('present');
          break;
        case '0':
          setViewport((v) => ({ ...v, zoom: 1 }), true);
          break;
        case '1':
          handleFit();
          break;
        case '=':
        case '+':
          setViewport((v) => ({ ...v, zoom: Math.min(4, v.zoom * 1.15) }), true);
          break;
        case '-':
          setViewport((v) => ({ ...v, zoom: Math.max(0.1, v.zoom / 1.15) }), true);
          break;
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      e.preventDefault();
      if (files.length > 0) void placeImages(files);
      else void actions.paste();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [
    deleteFrame,
    duplicateFrame,
    frameMode,
    handleFit,
    redo,
    selectFrame,
    selectedId,
    selectedIds,
    setFrameMode,
    setTool,
    setViewport,
    undo,
  ]);

  return (
    <MotionConfig reducedMotion="user">
      <main className="relative h-screen w-screen overflow-hidden">
        <Canvas containerRef={containerRef} iframeMapRef={iframeMapRef} selfHtmlRef={selfHtmlRef} />
        <TopBar onFit={handleFit} />
        <LeftSidebar onFocusFrame={handleFocusFrame} />
        <RightInspector onApplyElementStyle={handleApplyElementStyle} />
        <BottomDock onFit={handleFit} />
        <PromptBar inputRef={promptInputRef} onCreatedFrame={handleFocusFrame} />
        <ContextMenu />
        <ShipModal />
        <PresentMode />
        <CommandPalette onFit={handleFit} onFocusFrame={handleFocusFrame} />
        <TasteModal />
        <LogoPickerModal
          open={logoModalOpen}
          selected={logoId}
          dark={darkMode}
          onSelect={setLogoId}
          onClose={() => setLogoModalOpen(false)}
        />
      </main>
    </MotionConfig>
  );
}
