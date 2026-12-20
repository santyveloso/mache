import { describe, expect, it } from 'vitest';
import { fuzzyScore } from './fuzzy';

describe('fuzzyScore', () => {
  it('matches substrings first, then subsequences, and rejects misses', () => {
    expect(fuzzyScore('ship', 'Ship screens…')).toBeGreaterThan(fuzzyScore('ship', 'Show hidden pages'));
    expect(fuzzyScore('nf', 'New frame')).toBeGreaterThan(0);
    expect(fuzzyScore('xyz', 'New frame')).toBe(-1);
    expect(fuzzyScore('', 'anything')).toBe(0);
  });
});
