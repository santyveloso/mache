import type { LayerNode } from '@shared/types';
import { describe, expect, it } from 'vitest';
import { ancestorsOf, computeMove, dropPositionFor, flattenVisible } from './layerTree';

const n = (mid: string, children: LayerNode[] = [], tag = 'div'): LayerNode => ({
  mid,
  tag,
  name: mid,
  hidden: false,
  children,
});

// root: [A [a1, a2, img], B]
const tree = [n('A', [n('a1'), n('a2'), n('img', [], 'img')]), n('B')];

describe('ancestorsOf', () => {
  it('returns the path from the root', () => {
    expect(ancestorsOf(tree, 'a2')).toEqual(['A']);
    expect(ancestorsOf(tree, 'B')).toEqual([]);
    expect(ancestorsOf(tree, 'nope')).toBeNull();
  });
});

describe('flattenVisible', () => {
  it('hides children of collapsed nodes', () => {
    expect(flattenVisible(tree, new Set()).map((r) => r.node.mid)).toEqual(['A', 'B']);
    expect(flattenVisible(tree, new Set(['A'])).map((r) => `${r.node.mid}:${r.depth}`)).toEqual([
      'A:0',
      'a1:1',
      'a2:1',
      'img:1',
      'B:0',
    ]);
  });
});

describe('dropPositionFor', () => {
  it('offers inside only for containers', () => {
    expect(dropPositionFor(2, 28, n('x'))).toBe('before');
    expect(dropPositionFor(14, 28, n('x'))).toBe('inside');
    expect(dropPositionFor(26, 28, n('x'))).toBe('after');
    expect(dropPositionFor(14, 28, n('i', [], 'img'))).toBe('after');
  });
});

describe('computeMove', () => {
  it('moves before/after a sibling with indexes that exclude the dragged node', () => {
    expect(computeMove(tree, 'a1', 'a2', 'after')).toEqual({ parentMid: 'A', index: 1 });
    expect(computeMove(tree, 'img', 'a1', 'before')).toEqual({ parentMid: 'A', index: 0 });
  });

  it('moves across parents', () => {
    expect(computeMove(tree, 'B', 'a1', 'after')).toEqual({ parentMid: 'A', index: 1 });
    expect(computeMove(tree, 'a2', 'B', 'before')).toEqual({ parentMid: null, index: 1 });
  });

  it('drops inside a container at the end', () => {
    expect(computeMove(tree, 'B', 'A', 'inside')).toEqual({ parentMid: 'A', index: 3 });
    expect(computeMove(tree, 'a1', 'B', 'inside')).toEqual({ parentMid: 'B', index: 0 });
  });

  it('rejects no-ops and invalid drops', () => {
    expect(computeMove(tree, 'a1', 'a1', 'after')).toBeNull();
    expect(computeMove(tree, 'A', 'a1', 'inside')).toBeNull();
    expect(computeMove(tree, 'A', 'a2', 'after')).toBeNull();
    expect(computeMove(tree, 'a1', 'img', 'inside')).toBeNull();
    expect(computeMove(tree, 'a1', 'a2', 'before')).toBeNull();
  });
});
