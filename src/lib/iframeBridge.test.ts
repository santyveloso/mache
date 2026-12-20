import { describe, expect, it } from 'vitest';
import { buildFrameSrcDoc } from './iframeBridge';

describe('frame bridge script', () => {
  it('is valid JavaScript (it lives in a template string, so a stray backslash escape breaks every frame)', () => {
    const doc = buildFrameSrcDoc('f1', ':root{}', '<p>x</p>', false);
    const scripts = Array.from(doc.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), (m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const src of scripts) expect(() => new Function(src)).not.toThrow();
  });
});
