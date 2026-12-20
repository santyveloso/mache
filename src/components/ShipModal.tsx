import { Check, FolderOutput, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useCanvasStore } from '../store/canvasStore';

type Scope = 'selection' | 'page';
type Format = 'html' | 'react';

/** Ship dialog: write the selected frames (or the whole page) to a folder as HTML pages or React components. */
export function ShipModal() {
  const open = useCanvasStore((s) => s.overlay === 'ship');
  const setOverlay = useCanvasStore((s) => s.setOverlay);
  const darkMode = useCanvasStore((s) => s.darkMode);
  const frames = useCanvasStore((s) => s.frames);
  const activePageId = useCanvasStore((s) => s.activePageId);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const [scope, setScope] = useState<Scope>('page');
  const [format, setFormat] = useState<Format>('html');
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ dir: string; files: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setScope(selectedIds.length > 0 ? 'selection' : 'page');
    fetch('/api/ship/config')
      .then((r) => r.json())
      .then((c: { dir: string; format: Format }) => {
        setDir(c.dir);
        setFormat(c.format);
      })
      .catch(() => undefined);
  }, [open, selectedIds.length]);

  if (!open) return null;

  // Page order: top-to-bottom, left-to-right, so the first screen becomes index / the root route.
  const pageFrames = frames
    .filter((f) => f.pageId === activePageId)
    .sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x));
  const chosen = scope === 'selection' ? pageFrames.filter((f) => selectedIds.includes(f.id)) : pageFrames;

  const ship = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/ship', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frameIds: chosen.map((f) => f.id), format, dir }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Ship failed');
      setResult(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ship failed');
    } finally {
      setBusy(false);
    }
  };

  const seg = (active: boolean) =>
    `flex-1 rounded-lg px-3 py-1.5 text-[12px] font-medium transition ${
      active
        ? darkMode
          ? 'bg-white text-neutral-900'
          : 'bg-neutral-900 text-white'
        : darkMode
          ? 'text-neutral-400 hover:text-white'
          : 'text-neutral-500 hover:text-neutral-900'
    }`;

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/25 backdrop-blur-[2px]" onPointerDown={() => setOverlay(null)}>
      <div
        role="dialog"
        aria-label="Ship"
        onPointerDown={(e) => e.stopPropagation()}
        className={`w-[440px] rounded-2xl border p-5 shadow-[0_24px_80px_rgba(0,0,0,0.25)] ${
          darkMode ? 'border-white/10 bg-[#1c1c1a] text-neutral-100' : 'border-black/10 bg-white text-neutral-900'
        }`}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <FolderOutput className="h-4 w-4 text-[#d94e28]" /> Ship
          </div>
          <button type="button" onClick={() => setOverlay(null)} className="rounded-md p-1 opacity-60 hover:opacity-100" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-neutral-500">What</div>
            <div className={`flex gap-1 rounded-xl p-1 ${darkMode ? 'bg-white/6' : 'bg-black/5'}`}>
              <button type="button" className={seg(scope === 'page')} onClick={() => setScope('page')}>
                This page · {pageFrames.length}
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                className={`${seg(scope === 'selection')} disabled:opacity-35`}
                onClick={() => setScope('selection')}
              >
                Selected · {selectedIds.length}
              </button>
            </div>
          </div>
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-neutral-500">As</div>
            <div className={`flex gap-1 rounded-xl p-1 ${darkMode ? 'bg-white/6' : 'bg-black/5'}`}>
              <button type="button" className={seg(format === 'html')} onClick={() => setFormat('html')}>
                HTML site
              </button>
              <button type="button" className={seg(format === 'react')} onClick={() => setFormat('react')}>
                React components
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-neutral-500">
              {format === 'html'
                ? 'One page per frame (first one is index.html), shared tokens.css, flow links wired.'
                : 'One .tsx per frame with its CSS, tokens.css and an index.ts. Flow links become routes.'}
            </p>
          </div>
          <label className="block">
            <div className="mb-1.5 text-[11px] font-medium text-neutral-500">Folder</div>
            <input
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              spellCheck={false}
              placeholder="/Users/you/project/src/screens"
              className={`w-full rounded-lg border px-3 py-2 font-mono text-[12px] outline-none ${
                darkMode ? 'border-white/10 bg-black/30 focus:border-white/30' : 'border-black/10 bg-neutral-50 focus:border-black/30'
              }`}
            />
          </label>

          {error && <p className="text-[12px] text-[#d94e28]">{error}</p>}
          {result && (
            <div className={`max-h-36 overflow-y-auto rounded-lg p-2.5 font-mono text-[11px] ${darkMode ? 'bg-black/30' : 'bg-neutral-50'}`}>
              <div className="mb-1 flex items-center gap-1.5 font-sans text-[12px] font-medium text-emerald-600">
                <Check className="h-3.5 w-3.5" /> Wrote {result.files.length} files to {result.dir}
              </div>
              {result.files.map((f) => (
                <div key={f} className="text-neutral-500">
                  {f}
                </div>
              ))}
            </div>
          )}

          <button
            type="button"
            disabled={busy || chosen.length === 0 || !dir.trim()}
            onClick={() => void ship()}
            className="w-full rounded-xl bg-[#d94e28] py-2.5 text-[13px] font-semibold text-white transition hover:bg-[#c4441f] disabled:opacity-40"
          >
            {busy ? 'Shipping…' : `Ship ${chosen.length} ${chosen.length === 1 ? 'screen' : 'screens'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
