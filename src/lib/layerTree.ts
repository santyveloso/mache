import type { LayerNode } from '@shared/types';

export type DropPosition = 'before' | 'after' | 'inside';

/** Tags that cannot hold child layers, so "drop inside" is not offered for them. */
const VOID_TAGS = new Set(['img', 'input', 'br', 'hr', 'svg', 'video', 'iframe', 'textarea', 'select', 'canvas']);

export function canContain(node: LayerNode): boolean {
  return !VOID_TAGS.has(node.tag);
}

/** Mids from the root down to (and excluding) `mid`, or null if `mid` is not in the tree. */
export function ancestorsOf(tree: LayerNode[], mid: string): string[] | null {
  for (const node of tree) {
    if (node.mid === mid) return [];
    const below = ancestorsOf(node.children, mid);
    if (below) return [node.mid, ...below];
  }
  return null;
}

export function findNode(tree: LayerNode[], mid: string): LayerNode | null {
  for (const node of tree) {
    if (node.mid === mid) return node;
    const found = findNode(node.children, mid);
    if (found) return found;
  }
  return null;
}

/** Visible rows for rendering: depth-first, skipping children of collapsed nodes. */
export function flattenVisible(tree: LayerNode[], expanded: Set<string>, depth = 0): { node: LayerNode; depth: number }[] {
  const rows: { node: LayerNode; depth: number }[] = [];
  for (const node of tree) {
    rows.push({ node, depth });
    if (node.children.length > 0 && expanded.has(node.mid)) {
      rows.push(...flattenVisible(node.children, expanded, depth + 1));
    }
  }
  return rows;
}

/** Which drop zone of a row the pointer is in. Containers get a middle "inside" band. */
export function dropPositionFor(offsetY: number, rowHeight: number, node: LayerNode): DropPosition {
  const ratio = rowHeight > 0 ? offsetY / rowHeight : 0.5;
  if (!canContain(node)) return ratio < 0.5 ? 'before' : 'after';
  if (ratio < 0.28) return 'before';
  if (ratio > 0.72) return 'after';
  return 'inside';
}

/**
 * Turn a drop on a row into a Bridge v2 `move` target.
 * Indexes follow domOps `placeAt`: they count the new parent's layer children *without* the dragged node.
 * Returns null for no-op or invalid drops (onto itself, or into its own subtree).
 */
export function computeMove(
  tree: LayerNode[],
  dragMid: string,
  targetMid: string,
  position: DropPosition,
): { parentMid: string | null; index: number } | null {
  if (dragMid === targetMid) return null;
  const dragged = findNode(tree, dragMid);
  const target = findNode(tree, targetMid);
  if (!dragged || !target) return null;
  if (findNode(dragged.children, targetMid)) return null;

  if (position === 'inside') {
    if (!canContain(target)) return null;
    const kids = target.children.filter((c) => c.mid !== dragMid);
    return { parentMid: target.mid, index: kids.length };
  }

  const path = ancestorsOf(tree, targetMid);
  if (!path) return null;
  const parentMid = path.length > 0 ? path[path.length - 1] : null;
  const siblings = (parentMid ? findNode(tree, parentMid)!.children : tree).filter((c) => c.mid !== dragMid);
  const at = siblings.findIndex((c) => c.mid === targetMid);
  const index = position === 'before' ? at : at + 1;

  // Dropping right where it already is would be a no-op write.
  const dragPath = ancestorsOf(tree, dragMid);
  const dragParent = dragPath && dragPath.length > 0 ? dragPath[dragPath.length - 1] : null;
  if (dragParent === parentMid) {
    const original = (parentMid ? findNode(tree, parentMid)!.children : tree).findIndex((c) => c.mid === dragMid);
    if (original === index) return null;
  }
  return { parentMid, index };
}
