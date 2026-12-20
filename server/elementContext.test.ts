import { describe, expect, it } from 'vitest';
import { sliceElementContext, splitCssStatements } from './elementContext.js';

const BIG_SIBLING = Array.from(
  { length: 24 },
  (_, i) =>
    `<article class="feature-card card-${i}"><h3>Feature ${i}</h3><p>Long marketing paragraph number ${i} describing workflows and integrations.</p></article>`,
).join('\n');

const BIG_FRAME = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:wght@400;600&display=swap">
<style>
  :root { --brand: #d94e28; --ink: #161614; --surface: #faf9f5; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Newsreader", serif; color: var(--ink); background: var(--surface); }
  .shell { max-width: 1120px; margin: 0 auto; padding: 48px; }
  .nav { display: flex; justify-content: space-between; padding: 16px 0; border-bottom: 1px solid #e5e4df; }
  .nav-link { color: #66655e; font-size: 14px; text-decoration: none; }
  .hero-actions { display: flex; gap: 12px; align-items: center; }
  .cta-btn { background: var(--brand); color: #fff; padding: 12px 20px; border-radius: 999px; font-weight: 600; animation: pulse 2s infinite; }
  .cta-btn:hover { opacity: 0.92; }
  .feature-card { border: 1px solid #e5e4df; border-radius: 16px; padding: 24px; background: #fff; }
  .feature-card h3 { font-size: 18px; margin: 0 0 8px; }
  .feature-card p { font-size: 14px; color: #66655e; }
  .footer { margin-top: 64px; font-size: 12px; color: #888; }
  @keyframes pulse { 0% { opacity: 1; } 100% { opacity: 0.85; } }
  @keyframes unusedSpin { from { transform: rotate(0); } to { transform: rotate(360deg); } }
  @media (max-width: 700px) {
    .cta-btn { width: 100%; }
  }
</style>
<div class="shell">
  <nav class="nav"><a class="nav-link" href="#">Home</a><a class="nav-link" href="#">Pricing</a></nav>
  <section class="hero">
    <h1>Draft fast, ship faster</h1>
    <div class="hero-actions"><button class="cta-btn">Get started</button></div>
  </section>
  <section class="grid">${BIG_SIBLING}</section>
  <footer class="footer">© 2026 Mâché</footer>
</div>`;

const TARGET_BTN = '<button class="cta-btn">Get started</button>';

describe('splitCssStatements', () => {
  it('handles comments, strings with braces, @import, and nested @media', () => {
    const css = `@import url("x"); /* { ignore } */ .a { content: "}"; color: red; } @media (min-width: 600px) { .b { display: block; } }`;
    const stmts = splitCssStatements(css);
    expect(stmts).toHaveLength(3);
    expect(stmts[0].prelude).toContain('@import');
    expect(stmts[1].prelude).toBe('.a');
    expect(stmts[2].prelude).toBe('@media (min-width: 600px)');
  });
});

describe('sliceElementContext', () => {
  it('keeps target CSS, root/body vars, parent layout, @keyframes, @media, font links, and drops unrelated rules', () => {
    const slice = sliceElementContext({
      frameHtml: BIG_FRAME,
      elementHtml: TARGET_BTN,
      promptText: 'faz este botão mais premium com glassmorphism',
    });
    expect(slice).not.toBeNull();
    expect(slice!.hasStyleBlock).toBe(true);
    expect(slice!.parentTag).toBe('<div class="hero-actions">');
    expect(slice!.fontLinks).toHaveLength(1);
    expect(slice!.fontLinks[0]).toContain('Newsreader');
    expect(slice!.css).toContain(':root');
    expect(slice!.css).toContain('.hero-actions');
    expect(slice!.css).toContain('.cta-btn');
    expect(slice!.css).toContain('@keyframes pulse');
    expect(slice!.css).toContain('@media (max-width: 700px)');
    expect(slice!.css).toContain('</style>');
    expect(slice!.css).not.toContain('.feature-card');
    expect(slice!.css).not.toContain('.nav-link');
    expect(slice!.css).not.toContain('unusedSpin');
    expect(slice!.designSummary).toContain('#d94e28');
    expect(slice!.designSummary).toContain('Newsreader');
    expect(slice!.slicedChars).toBeLessThan(BIG_FRAME.length * 0.5);
  });

  it('falls back to full frame for small frames, create-intent prompts, or cross-element references', () => {
    expect(
      sliceElementContext({
        frameHtml: '<style>.a{color:red}</style><button class="a">Hi</button>',
        elementHtml: '<button class="a">Hi</button>',
        promptText: 'make it bold',
      }),
    ).toBeNull();

    expect(
      sliceElementContext({
        frameHtml: BIG_FRAME,
        elementHtml: TARGET_BTN,
        promptText: 'cria mais 2 screens a seguir a esta',
      }),
    ).toBeNull();

    expect(
      sliceElementContext({
        frameHtml: BIG_FRAME,
        elementHtml: TARGET_BTN,
        promptText: 'make this match the other cards below',
      }),
    ).toBeNull();
  });

  it('falls back to full frame when target element is ambiguous or missing', () => {
    expect(
      sliceElementContext({
        frameHtml: BIG_FRAME,
        elementHtml: '<button class="missing">Nope</button>',
        promptText: 'make it blue',
      }),
    ).toBeNull();
  });
});
