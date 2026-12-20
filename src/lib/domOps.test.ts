import { beforeEach, describe, expect, it } from 'vitest';
import { createDomOps, type DomOps } from './domOps';

const HTML = `<style>.a{color:red}</style>
<div class="hero"><h1>Title</h1><p>Body copy</p></div>
<footer data-name="Foot"><span>x</span></footer>
<script data-mache-bridge="1">/* bridge */</script>
<div data-mache-ui="1">ui</div>`;

let ops: DomOps;
const midOf = (sel: string) => ops.run({ op: 'find', selector: sel }) as string;

beforeEach(() => {
  document.body.innerHTML = HTML;
  ops = createDomOps(document);
});

describe('tree', () => {
  it('lists layer elements only, with names', () => {
    const tree = ops.run({ op: 'tree' }) as ReturnType<DomOps['tree']>;
    expect(tree.map((n) => n.tag)).toEqual(['div', 'footer']);
    expect(tree[0].name).toBe('.hero');
    expect(tree[0].children.map((c) => c.name)).toEqual(['Title', 'Body copy']);
    expect(tree[1].name).toBe('Foot');
    expect(new Set([tree[0].mid, tree[1].mid, ...tree[0].children.map((c) => c.mid)]).size).toBe(4);
  });

  it('keeps ids stable across calls', () => {
    const a = ops.tree();
    const b = ops.tree();
    expect(b[0].mid).toBe(a[0].mid);
  });
});

describe('serialize', () => {
  it('strips mids, ui and bridge but keeps authored content', () => {
    ops.tree();
    const out = ops.serialize();
    expect(out).not.toContain('data-mid');
    expect(out).not.toContain('data-mache-ui');
    expect(out).not.toContain('bridge');
    expect(out).toContain('<style>.a{color:red}</style>');
    expect(out).toContain('<h1>Title</h1>');
  });
});

describe('mutations', () => {
  it('set-style sets and removes properties (camelCase and custom props)', () => {
    const h1 = midOf('h1');
    ops.run({ op: 'set-style', mid: h1, styles: { fontWeight: '700', '--x': '1px' } });
    const el = ops.get(h1)!;
    expect(el.style.getPropertyValue('font-weight')).toBe('700');
    expect(el.style.getPropertyValue('--x')).toBe('1px');
    ops.run({ op: 'set-style', mid: h1, styles: { fontWeight: null, '--x': null } });
    expect(el.hasAttribute('style')).toBe(false);
  });

  it('set-attr refuses event handlers and javascript: urls', () => {
    const p = midOf('p');
    expect(() => ops.run({ op: 'set-attr', mid: p, name: 'onclick', value: 'x()' })).toThrow();
    expect(() => ops.run({ op: 'set-attr', mid: p, name: 'href', value: 'javascript:alert(1)' })).toThrow();
    ops.run({ op: 'set-attr', mid: p, name: 'title', value: 'hi' });
    expect(ops.get(p)!.getAttribute('title')).toBe('hi');
  });

  it('set-text only on leaves', () => {
    expect(() => ops.run({ op: 'set-text', mid: midOf('.hero'), text: 'x' })).toThrow();
    ops.run({ op: 'set-text', mid: midOf('h1'), text: 'New' });
    expect(document.querySelector('h1')!.textContent).toBe('New');
  });

  it('insert places at a layer index, sanitizes, and returns new mids', () => {
    const hero = midOf('.hero');
    const mids = ops.run({
      op: 'insert',
      parentMid: hero,
      index: 1,
      html: '<button onclick="evil()">Go</button><script>evil()</script>',
    }) as string[];
    expect(mids).toHaveLength(1);
    const kids = Array.from(document.querySelector('.hero')!.children).map((c) => c.tagName);
    expect(kids).toEqual(['H1', 'BUTTON', 'P']);
    expect(document.querySelector('button')!.hasAttribute('onclick')).toBe(false);
    expect(document.querySelectorAll('script:not([data-mache-bridge])')).toHaveLength(0);
  });

  it('insert at end of body goes after the last layer, before bridge nodes', () => {
    ops.run({ op: 'insert', parentMid: null, index: 99, html: '<section>s</section>' });
    const tags = Array.from(document.body.children).map((c) => c.tagName);
    expect(tags.indexOf('SECTION')).toBe(tags.indexOf('FOOTER') + 1);
  });

  it('move reorders and refuses moving into itself', () => {
    const p = midOf('p');
    ops.run({ op: 'move', mid: p, parentMid: midOf('.hero'), index: 0 });
    expect(document.querySelector('.hero')!.firstElementChild!.tagName).toBe('P');
    const hero = midOf('.hero');
    expect(() => ops.run({ op: 'move', mid: hero, parentMid: midOf('h1'), index: 0 })).toThrow();
  });

  it('duplicate inserts a copy right after with a fresh mid', () => {
    const h1 = midOf('h1');
    const copy = ops.run({ op: 'duplicate', mid: h1 }) as string;
    expect(copy).not.toBe(h1);
    expect(document.querySelectorAll('.hero h1')).toHaveLength(2);
    expect(ops.get(h1)!.nextElementSibling).toBe(ops.get(copy));
  });

  it('remove, wrap, hide and rename', () => {
    const h1 = midOf('h1');
    const wrapper = ops.run({ op: 'wrap', mid: h1, styles: { display: 'flex', gap: '8px' } }) as string;
    expect(ops.get(h1)!.parentElement).toBe(ops.get(wrapper));
    expect(ops.get(wrapper)!.style.getPropertyValue('gap')).toBe('8px');

    ops.run({ op: 'set-hidden', mid: h1, hidden: true });
    expect(ops.get(h1)!.hasAttribute('data-mache-hidden')).toBe(true);
    expect(ops.serialize()).toContain('data-mache-hidden');

    ops.run({ op: 'rename', mid: h1, name: 'Headline' });
    expect(ops.tree()[0].children[0].children[0].name).toBe('Headline');

    ops.run({ op: 'remove', mid: h1 });
    expect(document.querySelector('h1')).toBeNull();
    expect(() => ops.run({ op: 'remove', mid: h1 })).toThrow();
  });

  it('wrap refuses script tags', () => {
    expect(() => ops.run({ op: 'wrap', mid: midOf('p'), tag: 'script' })).toThrow();
  });

  it('mutates() flags only document-changing ops', () => {
    expect(ops.mutates({ op: 'tree' })).toBe(false);
    expect(ops.mutates({ op: 'remove', mid: 'x' })).toBe(true);
  });
});

describe('selectorFor', () => {
  it('builds a path the old selector-based API can resolve', () => {
    const p = ops.get(midOf('p'))!;
    const sel = ops.selectorFor(p);
    expect(document.querySelector(sel)).toBe(p);
  });
});

describe('self-contained', () => {
  it('survives toString() + eval, like inside the iframe', () => {
    // eslint-disable-next-line no-new-func
    const rebuilt = new Function('doc', `return (${createDomOps.toString()})(doc);`)(document) as DomOps;
    expect(rebuilt.tree().map((n) => n.tag)).toEqual(['div', 'footer']);
  });
});

describe('hover', () => {
  it('is a read-only op that validates the mid', () => {
    const p = midOf('p');
    expect(ops.run({ op: 'hover', mid: p })).toBe(p);
    expect(ops.run({ op: 'hover', mid: null })).toBeNull();
    expect(ops.mutates({ op: 'hover', mid: p })).toBe(false);
    expect(() => ops.run({ op: 'hover', mid: 'm-nope' })).toThrow();
  });
});

describe('phase 1b ops', () => {
  it('nav moves to child, parent and wraps between siblings', () => {
    const hero = midOf('.hero');
    const h1 = ops.run({ op: 'nav', mid: hero, to: 'child' }) as string;
    expect(ops.get(h1)?.tagName).toBe('H1');
    const p = ops.run({ op: 'nav', mid: h1, to: 'next' }) as string;
    expect(ops.get(p)?.tagName).toBe('P');
    expect(ops.run({ op: 'nav', mid: p, to: 'next' })).toBe(h1);
    expect(ops.run({ op: 'nav', mid: h1, to: 'prev' })).toBe(p);
    expect(ops.run({ op: 'nav', mid: h1, to: 'parent' })).toBe(hero);
    expect(ops.run({ op: 'nav', mid: hero, to: 'parent' })).toBeNull();
    expect(ops.run({ op: 'nav', mid: h1, to: 'child' })).toBeNull();
    expect(ops.mutates({ op: 'nav', mid: hero, to: 'child' })).toBe(false);
  });

  it('outer-html is clean and insert-after pastes a fresh copy', () => {
    const h1 = midOf('h1');
    const html = ops.run({ op: 'outer-html', mid: h1 }) as string;
    expect(html).toBe('<h1>Title</h1>');
    const [copy] = ops.run({ op: 'insert-after', mid: midOf('p'), html: html + '<script>x</script>' }) as string[];
    expect(copy).not.toBe(h1);
    expect(ops.serialize()).toContain('<p>Body copy</p><h1>Title</h1>');
    expect(ops.serialize()).not.toContain('<script>x');
    const [end] = ops.run({ op: 'insert-after', mid: null, html: '<b>end</b>' }) as string[];
    expect(ops.get(end)?.previousElementSibling?.tagName).toBe('FOOTER');
  });

  it('get-style / paste-style copy only differing visual props', () => {
    const h1 = midOf('h1');
    const p = midOf('p');
    ops.run({ op: 'set-style', mid: h1, styles: { color: 'rgb(255, 0, 0)', fontWeight: '700' } });
    const styles = ops.run({ op: 'get-style', mid: h1 }) as Record<string, string>;
    expect(styles.color).toBe('rgb(255, 0, 0)');
    ops.run({ op: 'paste-style', mid: p, styles: { ...styles, position: 'absolute' } });
    const el = ops.get(p)!;
    expect(el.style.color).toBe('rgb(255, 0, 0)');
    expect(el.style.position).toBe('');
  });

  it('group wraps siblings in order and ungroup restores them', () => {
    const h1 = midOf('h1');
    const p = midOf('p');
    const g = ops.run({ op: 'group', mids: [p, h1] }) as string;
    expect(ops.get(g)?.getAttribute('data-name')).toBe('Group');
    expect(ops.serialize()).toContain('<div data-name="Group"><h1>Title</h1><p>Body copy</p></div>');
    expect(() => ops.run({ op: 'group', mids: [h1, midOf('footer')] })).toThrow();
    const kids = ops.run({ op: 'ungroup', mid: g }) as string[];
    expect(kids).toEqual([h1, p]);
    expect(ops.serialize()).toContain('<div class="hero"><h1>Title</h1><p>Body copy</p></div>');
  });

  it('reorder moves within siblings', () => {
    const h1 = midOf('h1');
    ops.run({ op: 'reorder', mid: h1, to: 'front' });
    expect(ops.serialize()).toContain('<p>Body copy</p><h1>Title</h1>');
    ops.run({ op: 'reorder', mid: h1, to: 'backward' });
    expect(ops.serialize()).toContain('<h1>Title</h1><p>Body copy</p>');
    ops.run({ op: 'reorder', mid: h1, to: 'back' });
    expect(ops.serialize()).toContain('<h1>Title</h1><p>Body copy</p>');
  });
});

describe('portable html', () => {
  it('carries the CSS rules that style the element, not global or unrelated ones', () => {
    document.head.innerHTML =
      '<style id="mache-tokens">:root{--x:1}</style><style>body{margin:0} .hero h1{color:var(--brand)} .other{color:blue} :root{--brand:#f00}</style>';
    ops = createDomOps(document);
    const html = ops.run({ op: 'outer-html', mid: midOf('.hero'), portable: true }) as string;
    expect(html).toContain('.hero h1');
    expect(html).not.toContain('.other');
    expect(html).not.toContain('margin');
    expect(html).toContain('<div class="hero"');
    document.head.innerHTML = '';
  });
});

describe('uploaded images', () => {
  it('saves the real asset URL, not the data URL shown in the frame', () => {
    document.body.innerHTML = '<img src="data:image/png;base64,AAA" data-mache-src="/api/assets/a.png" alt="x">';
    ops = createDomOps(document);
    expect(ops.serialize()).toBe('<img src="/api/assets/a.png" alt="x">');
    expect(ops.run({ op: 'outer-html', mid: midOf('img') })).toBe('<img src="/api/assets/a.png" alt="x">');
  });
});

describe('patchBody', () => {
  it('replaces authored content in place while preserving ui and bridge nodes and stripping scripts', () => {
    ops.patchBody('<style>.b{color:blue}</style><main><h2>Updated</h2></main><script>evil()</script>');
    expect(document.querySelector('h2')?.textContent).toBe('Updated');
    expect(document.querySelector('.hero')).toBeNull();
    expect(document.querySelector('[data-mache-ui]')).not.toBeNull();
    expect(document.querySelector('script[data-mache-bridge]')).not.toBeNull();
    expect(document.querySelectorAll('script:not([data-mache-bridge])')).toHaveLength(0);
    expect(ops.serialize()).toBe('<style>.b{color:blue}</style><main><h2>Updated</h2></main>');
  });
});

describe('restoreAssets on <style>', () => {
  it('puts the original /api/assets CSS back when serializing', () => {
    document.body.innerHTML =
      '<style data-mache-css="@font-face{src:url(/api/assets/f.woff2)}">@font-face{src:url(data:font/woff2;base64,AAA)}</style><p>x</p>';
    const ops = createDomOps(document);
    expect(ops.serialize()).toBe('<style>@font-face{src:url(/api/assets/f.woff2)}</style><p>x</p>');
  });
});
