import { Copy, FileText, Layers, LayoutGrid, Palette, Plus, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useCanvasStore } from '../store/canvasStore';
import { LayersPanel } from './LayersPanel';
import { LibraryPanel } from './LibraryPanel';

interface LeftSidebarProps {
  onFocusFrame: (id: string) => void;
}

export function LeftSidebar({ onFocusFrame }: LeftSidebarProps) {
  const {
    leftOpen,
    darkMode,
    pages,
    activePageId,
    frames,
    selectedId,
    selectedIds,
    tokens,
    designMd,
    setActivePageId,
    createPage,
    deletePage,
    selectFrame,
    createFrame,
    duplicateFrame,
    deleteFrame,
    updateTokensLocal,
    saveTokens,
    updateDesignMdLocal,
    saveDesignMd,
  } = useCanvasStore();

  const [tab, setTab] = useState<'frames' | 'library' | 'tokens' | 'design'>('frames');
  const [draftTokens, setDraftTokens] = useState(tokens);
  const [draftDesign, setDraftDesign] = useState(designMd);
  const [pagesHeight, setPagesHeight] = useState(() => {
    const saved = Number(localStorage.getItem('mache:pages-height'));
    return Number.isFinite(saved) && saved >= 48 ? saved : 112;
  });
  const framesTabRef = useRef<HTMLDivElement | null>(null);
  const tokenTimer = useRef<number | null>(null);
  const designTimer = useRef<number | null>(null);

  useEffect(() => setDraftTokens(tokens), [tokens]);
  useEffect(() => setDraftDesign(designMd), [designMd]);

  const pageFrames = frames.filter((f) => f.pageId === activePageId);

  /** Drag the divider under Pages to give it more (or less) of the sidebar's height than Artboards. */
  const startPagesResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = pagesHeight;
    // Leave room for the Artboards header and a couple of rows.
    const max = Math.max(48, (framesTabRef.current?.clientHeight ?? 600) - 160);
    let next = startH;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      next = Math.round(Math.min(max, Math.max(48, startH + ev.clientY - startY)));
      setPagesHeight(next);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      localStorage.setItem('mache:pages-height', String(next));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  const handleTokensChange = (value: string) => {
    setDraftTokens(value);
    updateTokensLocal(value);
    if (tokenTimer.current) window.clearTimeout(tokenTimer.current);
    tokenTimer.current = window.setTimeout(() => saveTokens(value).catch(() => undefined), 350);
  };

  const handleDesignChange = (value: string) => {
    setDraftDesign(value);
    updateDesignMdLocal(value);
    if (designTimer.current) window.clearTimeout(designTimer.current);
    designTimer.current = window.setTimeout(() => saveDesignMd(value).catch(() => undefined), 350);
  };

  return (
    <AnimatePresence>
      {leftOpen && (
        <motion.aside
          initial={{ opacity: 0, x: -18 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -18 }}
          transition={{ type: 'spring', stiffness: 460, damping: 36 }}
          className={`fixed top-[74px] bottom-3.5 left-3.5 z-20 flex w-72 flex-col overflow-hidden rounded-2xl border backdrop-blur-xl ${
            darkMode
              ? 'border-white/10 bg-[#181817]/88 text-neutral-100 shadow-[0_8px_30px_rgba(0,0,0,0.4)]'
              : 'border-black/8 bg-white/88 text-neutral-900 shadow-[0_8px_30px_rgba(0,0,0,0.06)]'
          }`}
        >
          {/* Tabs */}
          <div className={`grid grid-cols-4 gap-0.5 border-b p-1.5 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
            {(
              [
                { id: 'frames', label: 'Frames', icon: Layers },
                { id: 'library', label: 'Library', icon: LayoutGrid },
                { id: 'tokens', label: 'Tokens', icon: Palette },
                { id: 'design', label: 'Design', icon: FileText },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`relative flex items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition-colors ${
                    active
                      ? darkMode
                        ? 'text-neutral-900'
                        : 'text-white'
                      : darkMode
                        ? 'text-neutral-400 hover:text-neutral-100'
                        : 'text-neutral-500 hover:text-neutral-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="left-tab-pill"
                      transition={{ type: 'spring', stiffness: 520, damping: 36 }}
                      className={`absolute inset-0 rounded-xl ${darkMode ? 'bg-neutral-100' : 'bg-neutral-900'}`}
                    />
                  )}
                  <Icon className="relative h-3.5 w-3.5" />
                  <span className="relative">{label}</span>
                </button>
              );
            })}
          </div>

          {tab === 'frames' && (
            <div ref={framesTabRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Pages section */}
              <div className="shrink-0 px-2 pt-2 pb-1">
                <div className="mb-1 flex items-center justify-between px-1.5">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Pages
                  </span>
                  <button
                    type="button"
                    onClick={() => createPage(`Page ${pages.length + 1}`)}
                    title="New page"
                    className={`flex h-5 w-5 items-center justify-center rounded-md transition ${
                      darkMode ? 'text-neutral-400 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-black/6 hover:text-neutral-900'
                    }`}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>
                <div style={{ height: pagesHeight }} className="space-y-0.5 overflow-y-auto">
                  {pages.map((page) => {
                    const active = page.id === activePageId;
                    return (
                      <div
                        key={page.id}
                        onClick={() => setActivePageId(page.id)}
                        className={`group flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${
                          active
                            ? darkMode
                              ? 'bg-white/10 font-medium text-white'
                              : 'bg-black/6 font-medium text-neutral-900'
                            : darkMode
                              ? 'text-neutral-400 hover:bg-white/5 hover:text-neutral-200'
                              : 'text-neutral-600 hover:bg-black/4 hover:text-neutral-900'
                        }`}
                      >
                        <span className="truncate">{page.name}</span>
                        {pages.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              deletePage(page.id);
                            }}
                            title="Delete page"
                            className="flex h-5 w-5 items-center justify-center rounded opacity-0 transition group-hover:opacity-100 hover:bg-red-500/15 hover:text-red-500"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Drag to resize Pages vs Artboards; double-click resets */}
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize pages list"
                title="Drag to resize · double-click to reset"
                onPointerDown={startPagesResize}
                onDoubleClick={() => {
                  setPagesHeight(112);
                  localStorage.removeItem('mache:pages-height');
                }}
                className="group relative h-2 shrink-0 cursor-row-resize"
              >
                <div className={`absolute inset-x-0 top-1/2 h-px transition-colors group-hover:bg-[#d94e28] ${darkMode ? 'bg-white/8' : 'bg-black/8'}`} />
                <div className={`absolute top-1/2 left-1/2 h-1 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 transition-opacity group-hover:opacity-100 ${darkMode ? 'bg-white/30' : 'bg-black/20'}`} />
              </div>

              {/* Frames list */}
              <div className="flex items-center justify-between px-3.5 py-2">
                <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                  Artboards ({pageFrames.length})
                </span>
                <button
                  type="button"
                  onClick={() => createFrame()}
                  title="Add frame"
                  className={`flex h-5 w-5 items-center justify-center rounded-md transition ${
                    darkMode ? 'text-neutral-400 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-black/6 hover:text-neutral-900'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
                {pageFrames.length === 0 ? (
                  <p className="px-2 py-8 text-center text-xs text-neutral-400">
                    Press <kbd className="rounded bg-black/8 px-1 font-mono text-[10px]">F</kbd> or click +
                    to add a frame.
                  </p>
                ) : (
                  pageFrames.map((frame) => {
                    const active = frame.id === selectedId;
                    const showLayers = active && selectedIds.length === 1;
                    return (
                      <div key={frame.id}>
                      <div
                        onClick={() => selectFrame(frame.id)}
                        onDoubleClick={() => onFocusFrame(frame.id)}
                        className={`group flex cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-[13px] transition-colors ${
                          active
                            ? 'bg-[#d94e28]/12 font-medium text-[#d94e28]'
                            : darkMode
                              ? 'text-neutral-300 hover:bg-white/6'
                              : 'text-neutral-700 hover:bg-black/5'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate">{frame.name}</div>
                          <div className="tabular-nums font-mono text-[10px] text-neutral-400">
                            {frame.width} × {frame.height}
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              duplicateFrame(frame.id);
                            }}
                            title="Duplicate (⌘D)"
                            className={`flex h-6 w-6 items-center justify-center rounded-md ${
                              darkMode ? 'text-neutral-400 hover:bg-white/10' : 'text-neutral-500 hover:bg-black/8'
                            }`}
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteFrame(frame.id);
                            }}
                            title="Delete"
                            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-red-500/15 hover:text-red-500"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {showLayers && (
                        <div className={`mt-0.5 mb-1 ml-2 border-l pl-1 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
                          <LayersPanel frameId={frame.id} />
                        </div>
                      )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === 'tokens' && (
            <div className="flex flex-1 flex-col overflow-hidden p-2.5">
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="font-mono text-[10px] text-neutral-400">tokens.css</span>
                <span className="text-[10px] text-neutral-400">Auto-saves</span>
              </div>
              <textarea
                value={draftTokens}
                onChange={(e) => handleTokensChange(e.target.value)}
                spellCheck={false}
                className={`code-editor flex-1 rounded-xl border p-2.5 text-[11px] leading-relaxed outline-none ${
                  darkMode
                    ? 'border-white/8 bg-black/30 text-neutral-200 focus:border-white/20'
                    : 'border-black/8 bg-neutral-50 text-neutral-800 focus:border-black/20 focus:bg-white'
                }`}
              />
            </div>
          )}

          {tab === 'library' && <LibraryPanel onFocusFrame={onFocusFrame} />}

          {tab === 'design' && (
            <div className="flex flex-1 flex-col overflow-hidden p-2.5">
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="font-mono text-[10px] text-neutral-400">DESIGN.md</span>
                <span className="text-[10px] text-neutral-400">Synced with MCP</span>
              </div>
              <textarea
                value={draftDesign}
                onChange={(e) => handleDesignChange(e.target.value)}
                spellCheck={false}
                className={`code-editor flex-1 rounded-xl border p-2.5 text-[11px] leading-relaxed outline-none ${
                  darkMode
                    ? 'border-white/8 bg-black/30 text-neutral-200 focus:border-white/20'
                    : 'border-black/8 bg-neutral-50 text-neutral-800 focus:border-black/20 focus:bg-white'
                }`}
              />
            </div>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
