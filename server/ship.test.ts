import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Frame } from '../shared/types.js';
import { componentName, frameToReact, htmlToJsx, shipFrames, styleToObject } from './ship.js';

describe('htmlToJsx', () => {
  it('renames attributes, converts styles and closes void tags', () => {
    const { jsx, css } = htmlToJsx(
      '<style>.a{color:red}</style><div class="a" style="font-size: 12px; --x: 1"><label for="e">E</label><input id="e" value="hi" disabled><br><img src="x.png" alt=""></div>',
    );
    expect(css).toBe('.a{color:red}');
    expect(jsx).toContain('<div className="a" style={{ fontSize: "12px", \'--x\': "1" }}>');
    expect(jsx).toContain('<label htmlFor="e">E</label>');
    expect(jsx).toContain('<input id="e" defaultValue="hi" disabled />');
    expect(jsx).toContain('<br />');
    expect(jsx).toContain('<img src="x.png" alt="" />');
  });

  it('drops scripts, handlers, comments and hidden layers; escapes braces', () => {
    const { jsx } = htmlToJsx(
      '<!-- c --><script>alert(1)</script><p onclick="x()">a {b}</p><div data-mache-hidden><span>gone</span></div><svg viewBox="0 0 2 2"><path stroke-width="2" d="M0 0"/></svg>',
    );
    expect(jsx).not.toContain('alert');
    expect(jsx).not.toContain('onclick');
    expect(jsx).not.toContain('gone');
    expect(jsx).toContain("a {'{'}b{'}'}");
    expect(jsx).toContain('<path strokeWidth="2" d="M0 0" />');
    expect(jsx).toContain('viewBox="0 0 2 2"');
  });

  it('turns flow links into hrefs or click handlers', () => {
    const { jsx } = htmlToJsx('<a data-link="f2">Go</a><button data-link="f2">Go</button>', (id) =>
      id === 'f2' ? '/pricing' : null,
    );
    expect(jsx).toContain('<a href="/pricing">Go</a>');
    expect(jsx).toContain('onClick={() => window.location.assign("/pricing")}');
  });

  it('tolerates missing closers', () => {
    const { jsx } = htmlToJsx('<div><p>one<p>two</div>');
    expect(jsx.match(/<\/div>/g)?.length).toBe(1);
    expect(jsx.endsWith('</div>')).toBe(true);
  });
});

describe('react component', () => {
  it('names the component and wraps the background', () => {
    expect(componentName('Planos e preços')).toBe('PlanosEPrecos');
    expect(componentName('3 steps')).toBe('Screen3Steps');
    expect(styleToObject('color: red')).toBe('{{ color: "red" }}');
    const tsx = frameToReact({ name: 'Hero', html: '<h1>Hi</h1>', background: '#000' }, { tokensImport: './tokens.css' });
    expect(tsx).toContain("import './tokens.css';");
    expect(tsx).toContain('export default function Hero()');
    expect(tsx).toContain('background: "#000"');
  });
});

describe('shipFrames', () => {
  const frames = [
    { id: 'a', name: 'Home', html: '<a data-link="b">Pricing</a><img src="/api/assets/logo.png">', background: '#fff' },
    { id: 'b', name: 'Pricing', html: '<button data-link="a">Back</button>', background: '#fff' },
  ] as Frame[];

  it('writes a linked static site with tokens and assets', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ship-'));
    const assets = await fs.mkdtemp(path.join(os.tmpdir(), 'assets-'));
    await fs.writeFile(path.join(assets, 'logo.png'), 'png');
    const res = await shipFrames({ frames, format: 'html', dir, tokens: ':root{}', assetsDir: assets });
    expect(res.files.sort()).toEqual(['assets/logo.png', 'index.html', 'pricing.html', 'tokens.css']);
    const index = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
    expect(index).toContain('href="pricing.html"');
    expect(index).toContain('src="assets/logo.png"');
    expect(await fs.readFile(path.join(dir, 'pricing.html'), 'utf8')).toContain("location.href='index.html'");
  });

  it('writes React components and an index', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ship-'));
    const res = await shipFrames({ frames, format: 'react', dir, tokens: '', assetsDir: dir });
    expect(res.files).toContain('Home.tsx');
    expect(res.files).toContain('Pricing.tsx');
    expect(await fs.readFile(path.join(dir, 'index.ts'), 'utf8')).toContain("export { default as Home } from './Home';");
    expect(await fs.readFile(path.join(dir, 'Home.tsx'), 'utf8')).toContain('href="/pricing"');
  });
});
