export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupItem extends Rect {
  id: string;
}

export const MIN_FRAME_W = 120;
export const MIN_FRAME_H = 100;

export function boundsOf(items: Rect[]): Rect {
  const x = Math.min(...items.map((i) => i.x));
  const y = Math.min(...items.map((i) => i.y));
  const right = Math.max(...items.map((i) => i.x + i.width));
  const bottom = Math.max(...items.map((i) => i.y + i.height));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Scale every frame of a selection together by dragging one handle of the group's bounding box.
 * Sizes and offsets inside the group scale by the same factor, so equal frames stay equal and the
 * layout keeps its shape. The edge opposite the handle stays fixed. `keepAspect` (Shift) uses one factor
 * for both axes. Factors are clamped so no frame drops below the minimum frame size.
 */
export function scaleGroup(
  items: GroupItem[],
  handle: ResizeHandle,
  dx: number,
  dy: number,
  keepAspect = false,
): GroupItem[] {
  if (items.length === 0) return [];
  const b = boundsOf(items);
  const horizontal = handle.includes('e') || handle.includes('w');
  const vertical = handle.includes('n') || handle.includes('s');

  let sx = 1;
  let sy = 1;
  if (handle.includes('e')) sx = (b.width + dx) / b.width;
  if (handle.includes('w')) sx = (b.width - dx) / b.width;
  if (handle.includes('s')) sy = (b.height + dy) / b.height;
  if (handle.includes('n')) sy = (b.height - dy) / b.height;

  if (keepAspect) {
    const s = horizontal && vertical ? Math.max(sx, sy) : horizontal ? sx : sy;
    sx = s;
    sy = s;
  }

  const minSx = Math.max(...items.map((i) => MIN_FRAME_W / i.width));
  const minSy = Math.max(...items.map((i) => MIN_FRAME_H / i.height));
  if (keepAspect) {
    const s = Math.max(sx, minSx, minSy);
    sx = s;
    sy = s;
  } else {
    sx = Math.max(sx, minSx);
    sy = Math.max(sy, minSy);
  }

  const newW = b.width * sx;
  const newH = b.height * sy;
  // Anchor: the edge opposite the dragged handle. Edges not dragged scale from the centre when only the
  // other axis changes with keepAspect (e.g. dragging "e" with Shift grows height around the middle).
  const ox = handle.includes('w') ? b.x + b.width - newW : handle.includes('e') ? b.x : b.x + (b.width - newW) / 2;
  const oy = handle.includes('n') ? b.y + b.height - newH : handle.includes('s') ? b.y : b.y + (b.height - newH) / 2;

  return items.map((i) => ({
    id: i.id,
    x: Math.round(ox + (i.x - b.x) * sx),
    y: Math.round(oy + (i.y - b.y) * sy),
    width: Math.round(i.width * sx),
    height: Math.round(i.height * sy),
  }));
}
