import { describe, expect, it } from 'vitest';
import { rewriteKeepsOutside, scopeEdits } from './scopeGuard.js';

const html =
  '<style>.wrap{padding:24px}.card{border:1px solid #ddd}.code{background:#111}</style>' +
  '<div class="wrap"><div class="card">A</div><div class="card">B</div><pre class="code">x = 1</pre></div>';
const target = '<pre class="code">x = 1</pre>';

describe('scopeEdits', () => {
  it('allows edits inside the selected element', () => {
    const { allowed, rejected } = scopeEdits(html, target, [{ find: 'x = 1', replace: 'x = 2' }]);
    expect(allowed).toHaveLength(1);
    expect(rejected).toHaveLength(0);
  });

  it('allows CSS for classes only the target uses, and additive CSS', () => {
    const { allowed } = scopeEdits(html, target, [
      { find: '.code{background:#111}', replace: '.code{background:#222}' },
      { find: '</style>', replace: '.code-dots{opacity:.4}</style>' },
    ]);
    expect(allowed).toHaveLength(2);
  });

  it('treats reformatted-but-kept CSS plus new rules as additive', () => {
    const { allowed } = scopeEdits(html, target, [
      { find: '.code{background:#111}</style>', replace: '.code{ background:#111 }\n.sel-dots{opacity:.5}\n</style>' },
    ]);
    expect(allowed).toHaveLength(1);
  });

  it('rejects edits to siblings, shared classes and the page wrapper', () => {
    const { allowed, rejected } = scopeEdits(html, target, [
      { find: '<div class="card">A</div>', replace: '<div class="card">AA</div>' },
      { find: '.card{border:1px solid #ddd}', replace: '.card{border:0}' },
      { find: '.wrap{padding:24px}', replace: '.wrap{padding:24px;background:radial-gradient(#f60 1px,transparent 1px)}' },
    ]);
    expect(allowed).toHaveLength(0);
    expect(rejected).toHaveLength(3);
  });

  it('does nothing without a usable target', () => {
    const edits = [{ find: '<div class="card">A</div>', replace: '' }];
    expect(scopeEdits(html, undefined, edits).allowed).toEqual(edits);
    expect(scopeEdits(html, '<p>missing</p>', edits).allowed).toEqual(edits);
  });
});

describe('rewriteKeepsOutside', () => {
  it('accepts rewrites that only change the target', () => {
    expect(rewriteKeepsOutside(html, target, html.replace('x = 1', 'x = 3'))).toBe(true);
    expect(rewriteKeepsOutside(html, target, html.replace('>A<', '>Z<'))).toBe(false);
  });
});
