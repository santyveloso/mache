import { describe, expect, it } from 'vitest';
import { boundsOf, scaleGroup } from './groupResize';

// Three 400×300 screens in a row with 100px gaps: bounds 0,0 → 1400×300.
const row = [
  { id: 'a', x: 0, y: 0, width: 400, height: 300 },
  { id: 'b', x: 500, y: 0, width: 400, height: 300 },
  { id: 'c', x: 1000, y: 0, width: 400, height: 300 },
];

describe('scaleGroup', () => {
  it('scales sizes and offsets together from the opposite edge', () => {
    const out = scaleGroup(row, 'e', 1400, 0); // ×2 horizontally
    expect(out.map((f) => [f.x, f.width])).toEqual([
      [0, 800],
      [1000, 800],
      [2000, 800],
    ]);
    expect(out.every((f) => f.height === 300 && f.y === 0)).toBe(true);
  });

  it('keeps equal frames equal and anchors west drags on the right edge', () => {
    const out = scaleGroup(row, 'w', 700, 0); // ×0.5, right edge stays at 1400
    expect(new Set(out.map((f) => f.width))).toEqual(new Set([200]));
    expect(boundsOf(out)).toEqual({ x: 700, y: 0, width: 700, height: 300 });
  });

  it('uses one factor for both axes with keepAspect', () => {
    const out = scaleGroup(row, 'se', 1400, 0, true);
    expect(out[0]).toMatchObject({ x: 0, y: 0, width: 800, height: 600 });
  });

  it('never shrinks a frame below the minimum size', () => {
    const out = scaleGroup(row, 'e', -1390, 0);
    expect(Math.min(...out.map((f) => f.width))).toBe(120);
    const tall = scaleGroup(row, 's', 0, -290);
    expect(Math.min(...tall.map((f) => f.height))).toBe(100);
  });
});
