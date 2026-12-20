import type { LayerNode } from '@shared/types';
import { ChevronRight, Eye, EyeOff, Image as ImageIcon, Square, Type } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { runFrameCommand } from '../lib/bridgeClient';
import { ancestorsOf, computeMove, dropPositionFor, flattenVisible, type DropPosition } from '../lib/layerTree';
import { useCanvasStore } from '../store/canvasStore';

const ROW_H = 26;
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'label', 'strong', 'em', 'small', 'li', 'button']);

function LayerIcon({ node }: { node: LayerNode }) {
  const cls = 'h-3 w-3 shrink-0 opacity-60';
  if (node.tag === 'img' || node.tag === 'svg' || node.tag === 'picture') return <ImageIcon className={cls} />;
  if (node.children.length === 0 && TEXT_TAGS.has(node.tag)) return <Type className={cls} />;
  return <Square className={cls} />;
}

/**
 * Layer tree of one frame, shown under its row in the Frames list. Every action goes through the Bridge v2
 * command protocol, so the iframe stays the single source of truth and edits land in undo/history like any
 * other in-frame edit.
 */
export function LayersPanel({ frameId }: { frameId: string }) {
  const tree = useCanvasStore((s) => s.frameTrees[frameId]);
  const darkMode = useCanvasStore((s) => s.darkMode);
  const selectedMid = useCanvasStore((s) => (s.selectedElement?.frameId === frameId ? s.selectedElement.mid : undefined));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ mid: string; over: string | null; pos: DropPosition } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Open the top level once the tree first arrives.
  useEffect(() => {
    if (tree && expanded.size === 0) setExpanded(new Set(tree.map((n) => n.mid)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree]);

  // Reveal the element selected on the canvas.
  useEffect(() => {
    if (!tree || !selectedMid) return;
    const path = ancestorsOf(tree, selectedMid);
    if (path && path.some((m) => !expanded.has(m))) setExpanded((prev) => new Set([...prev, ...path]));
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-layer="${selectedMid}"]`)?.scrollIntoView({ block: 'nearest' }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMid, tree]);

  const rows = useMemo(() => (tree ? flattenVisible(tree, expanded) : []), [tree, expanded]);

  if (!tree) return <div className="px-3 py-2 text-[11px] text-neutral-400">Loading layers…</div>;
  if (tree.length === 0) return <div className="px-3 py-2 text-[11px] text-neutral-400">No layers</div>;

  const run = (cmd: Parameters<typeof runFrameCommand>[1]) => runFrameCommand(frameId, cmd).catch(() => undefined);

  const select = (mid: string) => {
    const store = useCanvasStore.getState();
    if (store.selectedId !== frameId) store.selectFrame(frameId);
    if (useCanvasStore.getState().frameMode !== 'inspect') useCanvasStore.getState().setFrameMode('inspect');
    void run({ op: 'select', mid });
  };

  const toggle = (mid: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(mid)) next.delete(mid);
      else next.add(mid);
      return next;
    });

  const commitRename = (mid: string, value: string) => {
    setRenaming(null);
    const name = value.trim();
    if (name) void run({ op: 'rename', mid, name });
  };

  const drop = () => {
    if (!drag?.over) return setDrag(null);
    const target = computeMove(tree, drag.mid, drag.over, drag.pos);
    setDrag(null);
    if (!target) return;
    if (drag.pos === 'inside') setExpanded((prev) => new Set([...prev, drag.over!]));
    void run({ op: 'move', mid: drag.mid, ...target });
  };

  return (
    <div
      ref={listRef}
      onMouseLeave={() => void run({ op: 'hover', mid: null })}
      className="max-h-[42vh] overflow-y-auto py-1"
      role="tree"
      aria-label="Layers"
    >
      {rows.map(({ node, depth }) => {
        const active = node.mid === selectedMid;
        const isOver = drag?.over === node.mid && drag.mid !== node.mid;
        const hasKids = node.children.length > 0;
        return (
          <div
            key={node.mid}
            data-layer={node.mid}
            role="treeitem"
            aria-selected={active}
            aria-expanded={hasKids ? expanded.has(node.mid) : undefined}
            draggable={renaming !== node.mid}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', node.mid);
              setDrag({ mid: node.mid, over: null, pos: 'after' });
            }}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              const pos = dropPositionFor(e.clientY - rect.top, rect.height, node);
              if (drag.over !== node.mid || drag.pos !== pos) setDrag({ ...drag, over: node.mid, pos });
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop();
            }}
            onDragEnd={() => setDrag(null)}
            onMouseEnter={() => void run({ op: 'hover', mid: node.mid })}
            onClick={() => select(node.mid)}
            style={{ height: ROW_H, paddingLeft: 6 + depth * 12 }}
            className={`group relative flex cursor-default items-center gap-1 rounded-md pr-1.5 text-[12px] ${
              active
                ? 'bg-[#d94e28]/12 text-[#d94e28]'
                : darkMode
                  ? 'text-neutral-300 hover:bg-white/6'
                  : 'text-neutral-700 hover:bg-black/5'
            } ${node.hidden ? 'opacity-45' : ''} ${isOver && drag.pos === 'inside' ? 'ring-1 ring-[#d94e28] ring-inset' : ''}`}
          >
            {isOver && drag.pos !== 'inside' && (
              <span
                className="pointer-events-none absolute right-1 h-0.5 rounded bg-[#d94e28]"
                style={{ left: 6 + depth * 12, [drag.pos === 'before' ? 'top' : 'bottom']: -1 }}
              />
            )}
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                if (hasKids) toggle(node.mid);
              }}
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded ${hasKids ? '' : 'invisible'}`}
              aria-label={expanded.has(node.mid) ? 'Collapse' : 'Expand'}
            >
              <ChevronRight className={`h-3 w-3 transition-transform ${expanded.has(node.mid) ? 'rotate-90' : ''}`} />
            </button>
            <LayerIcon node={node} />
            {renaming === node.mid ? (
              <input
                autoFocus
                defaultValue={node.name}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => commitRename(node.mid, e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitRename(node.mid, e.currentTarget.value);
                  if (e.key === 'Escape') setRenaming(null);
                }}
                className={`min-w-0 flex-1 rounded px-1 text-[12px] outline-none ring-1 ring-[#d94e28] ${darkMode ? 'bg-neutral-800' : 'bg-white'}`}
              />
            ) : (
              <span
                className="min-w-0 flex-1 truncate"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setRenaming(node.mid);
                }}
                title={`<${node.tag}> · double-click to rename`}
              >
                {node.name}
              </span>
            )}
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                void run({ op: 'set-hidden', mid: node.mid, hidden: !node.hidden });
              }}
              title={node.hidden ? 'Show' : 'Hide'}
              aria-label={node.hidden ? 'Show layer' : 'Hide layer'}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${
                node.hidden ? 'opacity-100' : 'opacity-0 group-hover:opacity-70 hover:opacity-100'
              }`}
            >
              {node.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            </button>
          </div>
        );
      })}
    </div>
  );
}
