import { Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LIBRARY_CHANGED } from '../lib/exportActions';
import { insertLibraryItem, type LibraryListItem } from '../lib/libraryActions';
import { useCanvasStore } from '../store/canvasStore';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'controls', label: 'Controls' },
  { id: 'blocks', label: 'Blocks' },
  { id: 'screens', label: 'Screens' },
] as const;

export const LIBRARY_DRAG_TYPE = 'application/x-mache-library';

/** Library tab: built-in and saved controls, blocks and screens, with thumbnails. Click or drag to use. */
export function LibraryPanel({ onFocusFrame }: { onFocusFrame: (id: string) => void }) {
  const darkMode = useCanvasStore((s) => s.darkMode);
  const hasElement = useCanvasStore((s) => s.frameMode === 'inspect' && Boolean(s.selectedElement?.mid));
  const selectedFrame = useCanvasStore((s) => s.frames.find((f) => f.id === s.selectedId)?.name ?? null);
  const [items, setItems] = useState<LibraryListItem[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch('/api/library')
      .then((r) => r.json())
      .then((list: LibraryListItem[]) => setItems(list))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(LIBRARY_CHANGED, load);
    return () => window.removeEventListener(LIBRARY_CHANGED, load);
  }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => (filter === 'all' || i.category === filter) && (!q || i.name.toLowerCase().includes(q)));
  }, [items, filter, query]);

  const use = async (item: LibraryListItem) => {
    setBusy(item.id);
    try {
      const createdFrameId = await insertLibraryItem(item);
      if (createdFrameId) onFocusFrame(createdFrameId);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (item: LibraryListItem) => {
    await fetch(`/api/library?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    load();
  };

  const target = hasElement ? 'after the selected layer' : selectedFrame ? `into ${selectedFrame}` : 'as a new frame';

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="space-y-2 p-2.5 pb-1.5">
        <label
          className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
            darkMode ? 'border-white/8 bg-black/30' : 'border-black/8 bg-neutral-50'
          }`}
        >
          <Search className="h-3.5 w-3.5 text-neutral-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search library"
            className="w-full bg-transparent text-xs outline-none placeholder:text-neutral-400"
          />
        </label>
        <div className="flex gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                filter === f.id
                  ? darkMode
                    ? 'bg-white/12 text-white'
                    : 'bg-black/8 text-neutral-900'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="px-0.5 text-[10px] text-neutral-400">Click to insert {target}, or drag onto the canvas.</p>
      </div>

      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-2.5 pt-1">
        {shown.map((item) => (
          <div key={item.id} className="group relative">
            <button
              type="button"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(LIBRARY_DRAG_TYPE, JSON.stringify(item));
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => void use(item)}
              title={`${item.name} · ${item.category}`}
              className={`block w-full overflow-hidden rounded-lg border text-left transition ${
                darkMode ? 'border-white/8 hover:border-white/25' : 'border-black/8 hover:border-black/25'
              } ${busy === item.id ? 'opacity-50' : ''}`}
            >
              <div
                className="flex aspect-[4/3] items-center justify-center overflow-hidden"
                style={{ background: item.background }}
              >
                <img
                  src={`/api/library/thumb?id=${encodeURIComponent(item.id)}&v=${item.hash}`}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  className="max-h-full max-w-full object-contain object-top"
                />
              </div>
              <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                <span className="truncate text-[11px] font-medium">{item.name}</span>
                <span className="shrink-0 text-[9px] text-neutral-400 uppercase">{item.category.slice(0, -1)}</span>
              </div>
            </button>
            {!item.builtIn && (
              <button
                type="button"
                onClick={() => void remove(item)}
                title="Remove from library"
                className="absolute top-1 right-1 hidden h-5 w-5 items-center justify-center rounded-md bg-black/60 text-white group-hover:flex"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        ))}
        {shown.length === 0 && (
          <p className="col-span-2 py-6 text-center text-[11px] text-neutral-400">
            Nothing here yet. Right-click a layer or frame and choose “Save to library”.
          </p>
        )}
      </div>
    </div>
  );
}
