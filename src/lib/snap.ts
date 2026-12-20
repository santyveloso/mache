import type { Frame, GuideLine } from '@shared/types';

export const GRID_SIZE = 8;
const SNAP_THRESHOLD = 6;

export function snapToGrid(value: number): number {
  return Math.round(value / GRID_SIZE) * GRID_SIZE;
}

export function snapFramePosition(
  target: { x: number; y: number; width: number; height: number },
  others: Frame[],
  zoom: number,
  disableSnap = false,
): { x: number; y: number; guides: GuideLine[] } {
  if (disableSnap) {
    return { x: Math.round(target.x), y: Math.round(target.y), guides: [] };
  }

  const threshold = SNAP_THRESHOLD / Math.max(zoom, 0.25);
  let x = target.x;
  let y = target.y;
  const guides: GuideLine[] = [];

  let bestDx = threshold + 1;
  let bestX = x;
  let guideX: number | null = null;

  let bestDy = threshold + 1;
  let bestY = y;
  let guideY: number | null = null;

  const targetXPoints = [0, target.width / 2, target.width];
  const targetYPoints = [0, target.height / 2, target.height];

  for (const other of others) {
    const otherX = [other.x, other.x + other.width / 2, other.x + other.width];
    const otherY = [other.y, other.y + other.height / 2, other.y + other.height];

    for (const offset of targetXPoints) {
      for (const ref of otherX) {
        const diff = Math.abs(x + offset - ref);
        if (diff <= threshold && diff < bestDx) {
          bestDx = diff;
          bestX = ref - offset;
          guideX = ref;
        }
      }
    }

    for (const offset of targetYPoints) {
      for (const ref of otherY) {
        const diff = Math.abs(y + offset - ref);
        if (diff <= threshold && diff < bestDy) {
          bestDy = diff;
          bestY = ref - offset;
          guideY = ref;
        }
      }
    }
  }

  if (guideX !== null) {
    x = bestX;
    guides.push({ orientation: 'vertical', position: guideX });
  } else {
    x = snapToGrid(x);
  }

  if (guideY !== null) {
    y = bestY;
    guides.push({ orientation: 'horizontal', position: guideY });
  } else {
    y = snapToGrid(y);
  }

  return { x: Math.round(x), y: Math.round(y), guides };
}
