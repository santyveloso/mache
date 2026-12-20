import { Command, CornerDownLeft } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { exportFrameHtml, exportFramePng } from '../lib/exportActions';
import { fuzzyScore } from '../lib/fuzzy';
import { insertLibraryItem, type LibraryListItem } from '../lib/libraryActions';
import { useCanvasStore } from '../store/canvasStore';

interface Entry {
  id: string;
  group: 'Actions' | 'Frames' | 'Pages' | 'Library';
  label: string;
  hint?: string;
  run: () => unknown;
}

/** ⌘K: jump to any frame or page, insert a library block, or run an action. */
export function CommandPalette({ onFit, onFocusFrame }: { onFit: () => void; onFocusFrame: (id: string) => void }) {
  const open = useCanvasStore((s) => s.overlay === 'palette');
  const darkMode = useCanvasStore((s) => s.darkMode);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [library, setLibrary] = useState<LibraryListItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    fetch('/api/library')
      .then((r) => r.json())
      .then(setLibrary)
      .catch(() => undefined);
  }, [open]);

  const entries = useMemo<Entry[]>(() => {
    if (!open) return [];
    const s = useCanvasStore.getState();
    const close = () => s.setOverlay(null);
    const selected = s.frames.find((f) => f.id === s.selectedId) ?? null;
    const pageName = (id: string) => s.pages.find((p) => p.id === id)?.name ?? id;
    const actions: Entry[] = [
      { id: 'new', group: 'Actions', label: 'New frame', hint: 'F', run: () => s.createFrame({}) },
      { id: 'ship', group: 'Actions', label: 'Ship screens as code…', run: () => s.setOverlay('ship') },
      { id: 'present', group: 'Actions', label: 'Present prototype', hint: 'P', run: () => s.setOverlay('present') },
      { id: 'fit', group: 'Actions', label: 'Zoom to fit', hint: '1', run: () => (close(), onFit()) },
      { id: 'dark', group: 'Actions', label: s.darkMode ? 'Light mode' : 'Dark mode', run: () => (close(), s.toggleDarkMode()) },
      { id: 'taste', group: 'Actions', label: 'Extract taste…', run: () => (close(), s.setTasteModalOpen(true)) },
      { id: 'left', group: 'Actions', label: 'Toggle sidebar', run: () => (close(), s.toggleLeft()) },
      { id: 'right', group: 'Actions', label: 'Toggle inspector', run: () => (close(), s.toggleRight()) },
    ];
    if (s.reviews.length > 0) {
      actions.push({
        id: 'accept-all',
        group: 'Actions',
        label: `Accept all AI changes (${s.reviews.length})`,
        run: () => (close(), fetch('/api/reviews/accept-all', { method: 'POST' })),
      });
    }
    if (selected) {
      actions.push(
        {
          id: 'variants',
          group: 'Actions',
          label: `3 variants of ${selected.name}`,
          hint: '⌘⏎',
          run: () => (
            close(),
            fetch(`/api/frames/${encodeURIComponent(selected.id)}/variants`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ prompt: '', count: 3 }),
            })
          ),
        },
        { id: 'png', group: 'Actions', label: `Export ${selected.name} as PNG @2x`, run: () => (close(), exportFramePng(selected.id)) },
        { id: 'html', group: 'Actions', label: `Export ${selected.name} as HTML`, run: () => (close(), exportFrameHtml(selected.id)) },
      );
    }
    const frames: Entry[] = s.frames.map((f) => ({
      id: `frame:${f.id}`,
      group: 'Frames',
      label: f.name,
      hint: f.pageId === s.activePageId ? undefined : pageName(f.pageId),
      run: () => {
        close();
        if (f.pageId !== s.activePageId) s.setActivePageId(f.pageId);
        s.selectFrame(f.id);
        window.setTimeout(() => onFocusFrame(f.id), f.pageId !== s.activePageId ? 250 : 0);
      },
    }));
    const pages: Entry[] = s.pages.map((p) => ({
      id: `page:${p.id}`,
      group: 'Pages',
      label: p.name,
      hint: p.id === s.activePageId ? 'current' : undefined,
      run: () => (close(), s.setActivePageId(p.id)),
    }));
    const blocks: Entry[] = library.map((item) => ({
      id: `lib:${item.id}`,
      group: 'Library',
      label: `Insert ${item.name}`,
      hint: item.category,
      run: async () => {
        close();
        const created = await insertLibraryItem(item);
        if (created) onFocusFrame(created);
      },
    }));
    return [...actions, ...frames, ...pages, ...blocks];
  }, [open, library, onFit, onFocusFrame]);

  const results = useMemo(() => {
    if (!query.trim()) {
      // Empty query: actions first, then this page's frames.
      const s = useCanvasStore.getState();
      const here = new Set(s.frames.filter((f) => f.pageId === s.activePageId).map((f) => `frame:${f.id}`));
      return entries.filter((e) => e.group === 'Actions' || here.has(e.id)).slice(0, 40);
    }
    return entries
      .map((e) => {
        const score = fuzzyScore(query, e.label);
        return { e, score: score < 0 ? -1 : score + (e.group === 'Actions' ? 5 : 0) };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => x.e);
  }, [entries, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    void entry.run();
  };

  let lastGroup = '';
  return (
    <div
      className="fixed inset-0 z-[190] flex items-start justify-center bg-black/20 pt-[14vh] backdrop-blur-[1px]"
      onPointerDown={() => useCanvasStore.getState().setOverlay(null)}
    >
      <div
        role="dialog"
        aria-label="Command palette"
        onPointerDown={(e) => e.stopPropagation()}
        className={`w-[560px] overflow-hidden rounded-2xl border shadow-[0_30px_90px_rgba(0,0,0,0.3)] ${
          darkMode ? 'border-white/10 bg-[#1c1c1a] text-neutral-100' : 'border-black/10 bg-white text-neutral-900'
        }`}
      >
        <div className={`flex items-center gap-2.5 border-b px-4 py-3 ${darkMode ? 'border-white/8' : 'border-black/8'}`}>
          <Command className="h-4 w-4 text-neutral-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(results.length - 1, a + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(results[active]);
              } else if (e.key === 'Escape') {
                useCanvasStore.getState().setOverlay(null);
              }
            }}
            placeholder="Search frames, pages, blocks and actions…"
            className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-neutral-400"
          />
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-1.5">
          {results.length === 0 && <p className="px-3 py-6 text-center text-[12px] text-neutral-400">No matches</p>}
          {results.map((e, i) => {
            const header = e.group !== lastGroup ? e.group : null;
            lastGroup = e.group;
            return (
              <div key={e.id}>
                {header && <div className="px-2.5 pt-2 pb-1 text-[10px] font-medium tracking-wide text-neutral-400 uppercase">{header}</div>}
                <button
                  type="button"
                  data-index={i}
                  onMouseMove={() => setActive(i)}
                  onClick={() => run(e)}
                  className={`flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left text-[13px] ${
                    i === active ? (darkMode ? 'bg-white/10' : 'bg-black/6') : ''
                  }`}
                >
                  <span className="truncate">{e.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-400">
                    {e.hint}
                    {i === active && <CornerDownLeft className="h-3 w-3" />}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
