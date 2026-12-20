import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { actions, clipboardState } from '../lib/elementActions';
import { exportFrameHtml, exportFramePng, saveToLibrary } from '../lib/exportActions';
import { useCanvasStore } from '../store/canvasStore';

type Item = { label: string; hint?: string; run: () => unknown; disabled?: boolean; danger?: boolean } | 'sep';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';
const ALT = isMac ? '⌥' : 'Alt+';
const SHIFT = isMac ? '⇧' : 'Shift+';

/** Right-click menu for elements (inside a frame in inspect mode) and for frames. */
export function ContextMenu() {
  const menu = useCanvasStore((s) => s.contextMenu);
  const setContextMenu = useCanvasStore((s) => s.setContextMenu);
  const darkMode = useCanvasStore((s) => s.darkMode);
  const selectedMids = useCanvasStore((s) => s.selectedMids);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const deleteFrame = useCanvasStore((s) => s.deleteFrame);
  const duplicateFrame = useCanvasStore((s) => s.duplicateFrame);
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof PointerEvent && ref.current?.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setContextMenu(null);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('wheel', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, setContextMenu]);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    if (!menu || !ref.current) {
      setPos(null);
      return;
    }
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(menu.x, window.innerWidth - r.width - 8),
      y: Math.min(menu.y, window.innerHeight - r.height - 8),
    });
  }, [menu]);

  if (!menu) return null;

  const items: Item[] =
    menu.kind === 'element'
      ? [
          { label: 'Copy', hint: `${MOD}C`, run: actions.copy },
          { label: 'Paste after', hint: `${MOD}V`, run: actions.paste, disabled: !clipboardState.hasAny() },
          { label: 'Copy style', hint: `${ALT}${MOD}C`, run: actions.copyStyle },
          { label: 'Paste style', hint: `${ALT}${MOD}V`, run: actions.pasteStyle, disabled: !clipboardState.hasStyle() },
          { label: 'Duplicate', hint: `${MOD}D`, run: actions.duplicate },
          'sep',
          { label: 'Select parent', hint: `${SHIFT}↵`, run: () => actions.nav('parent') },
          { label: 'Select first child', hint: '↵', run: () => actions.nav('child') },
          {
            label: selectedMids.length > 1 ? `Group ${selectedMids.length} layers` : 'Group',
            hint: `${MOD}G`,
            run: actions.group,
          },
          { label: 'Ungroup', hint: `${SHIFT}${MOD}G`, run: actions.ungroup },
          'sep',
          { label: 'Bring to front', hint: `${ALT}${MOD}]`, run: () => actions.reorder('front') },
          { label: 'Bring forward', hint: `${MOD}]`, run: () => actions.reorder('forward') },
          { label: 'Send backward', hint: `${MOD}[`, run: () => actions.reorder('backward') },
          { label: 'Send to back', hint: `${ALT}${MOD}[`, run: () => actions.reorder('back') },
          'sep',
          { label: 'Copy code', run: () => actions.copyCode(menu.frameId) },
          { label: 'Save to library', run: () => saveToLibrary('element') },
          'sep',
          { label: 'Delete', hint: '⌫', run: actions.remove, danger: true },
        ]
      : [
          { label: 'Copy', hint: `${MOD}C`, run: actions.copy },
          { label: 'Paste', hint: `${MOD}V`, run: actions.paste, disabled: !clipboardState.hasAny() },
          { label: 'Duplicate', hint: `${MOD}D`, run: () => selectedIds.forEach((id) => duplicateFrame(id)) },
          { label: 'Edit layers', hint: '↵', run: () => actions.enterFrame(menu.frameId) },
          'sep',
          { label: 'Copy code', run: () => actions.copyCode(menu.frameId) },
          { label: 'Export PNG @2x', run: () => exportFramePng(menu.frameId) },
          { label: 'Export HTML', run: () => exportFrameHtml(menu.frameId) },
          { label: 'Save as screen', run: () => saveToLibrary('frame', menu.frameId) },
          'sep',
          {
            label: selectedIds.length > 1 ? `Delete ${selectedIds.length} frames` : 'Delete',
            hint: '⌫',
            run: () => selectedIds.forEach((id) => deleteFrame(id)),
            danger: true,
          },
        ];

  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: (pos ?? menu).x, top: (pos ?? menu).y, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
      className={`fixed z-[200] min-w-52 rounded-lg border p-1 text-[12px] shadow-[0_12px_40px_rgba(0,0,0,0.18)] ${
        darkMode ? 'border-white/10 bg-[#1c1c1a] text-neutral-200' : 'border-black/10 bg-white text-neutral-800'
      }`}
    >
      {items.map((item, i) =>
        item === 'sep' ? (
          <div key={`s${i}`} className={`my-1 h-px ${darkMode ? 'bg-white/10' : 'bg-black/8'}`} />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              setContextMenu(null);
              void item.run();
            }}
            className={`flex w-full items-center justify-between gap-6 rounded-md px-2.5 py-1.5 text-left disabled:opacity-35 ${
              item.danger ? 'text-[#d94e28]' : ''
            } ${darkMode ? 'enabled:hover:bg-white/8' : 'enabled:hover:bg-black/5'}`}
          >
            <span>{item.label}</span>
            {item.hint && <span className="text-[11px] tabular-nums opacity-45">{item.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}
