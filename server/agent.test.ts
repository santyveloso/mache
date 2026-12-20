import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommentPin, Frame } from '../shared/types.js';
import { buildAnnotationPrompts, invalidateAiConfigCache, loadAiConfig, saveAiConfig } from './agent.js';

const BIG_CARDS = Array.from(
  { length: 22 },
  (_, i) => `<div class="card"><h4>Card ${i}</h4><p>Detailed description for item ${i} on the landing page.</p></div>`,
).join('\n');

const BIG_HTML = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif&display=swap">
<style>
  :root { --accent: #d94e28; --ink: #161614; }
  body { margin: 0; font-family: "Instrument Serif", serif; color: var(--ink); }
  .actions { display: flex; gap: 12px; }
  .cta { background: var(--accent); color: #fff; border-radius: 999px; padding: 12px 20px; }
  .card { border: 1px solid #ddd; padding: 20px; border-radius: 12px; }
</style>
<main>
  <div class="actions"><button class="cta">Start free</button></div>
  <section class="grid">${BIG_CARDS}</section>
</main>`;

const TARGET = '<button class="cta">Start free</button>';

const FRAME: Frame = {
  id: 'f1',
  pageId: 'main',
  name: 'Landing',
  x: 0,
  y: 0,
  width: 1280,
  height: 800,
  zIndex: 1,
  background: '#ffffff',
  html: BIG_HTML,
};

const makeComment = (overrides: Partial<CommentPin> = {}): CommentPin => ({
  id: 'c1',
  pageId: 'main',
  frameId: 'f1',
  x: 0,
  y: 0,
  text: 'faz este botão mais premium',
  author: 'You',
  status: 'running',
  resolved: false,
  createdAt: Date.now(),
  ...overrides,
});

const tmpDirs: string[] = [];

afterEach(async () => {
  invalidateAiConfigCache();
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('buildAnnotationPrompts', () => {
  it('uses compact element-sliced prompt with design context when an element is selected in a large frame', () => {
    const { system, user } = buildAnnotationPrompts({
      frame: FRAME,
      tokens: ':root { --accent: #d94e28; }',
      designMd: '# DESIGN.md\nWarm paper',
      comment: makeComment({ selector: 'body > main > div > button', elementTag: 'button', elementHtml: TARGET }),
    });

    // Drops Mode B new-frame instructions and unused PAGE_CONTEXT_RULE
    expect(system).not.toContain('create NEW frames');
    expect(system).not.toContain('PAGE CONTEXT (when given)');
    // Keeps target, parent layout, root vars, target CSS, font links, visual summary, and tokens
    expect(user).toContain(TARGET);
    expect(user).toContain('PARENT');
    expect(user).toContain('<div class="actions">');
    expect(user).toContain(':root');
    expect(user).toContain('.cta');
    expect(user).toContain('Instrument Serif');
    expect(user).toContain('tokens:');
    expect(user).not.toContain('.card { border: 1px solid #ddd');
    expect(user).not.toContain('Card 15');
    const full = buildAnnotationPrompts({
      frame: FRAME,
      tokens: ':root { --accent: #d94e28; }',
      designMd: '# DESIGN.md\nWarm paper',
      comment: makeComment({ text: 'add a pricing section' }),
    });
    expect(system.length + user.length).toBeLessThan((full.system.length + full.user.length) * 0.5);
  });

  it('keeps full frame HTML and Mode B rules when no element is selected, or when pageContext is provided', () => {
    const { system, user } = buildAnnotationPrompts({
      frame: FRAME,
      tokens: ':root { --accent: #d94e28; }',
      designMd: '# DESIGN.md',
      pageContext: 'BRAND DIGEST: #d94e28',
      comment: makeComment({ text: 'add a pricing section' }),
    });

    expect(system).toContain('create NEW frames');
    expect(system).toContain('PAGE CONTEXT (when given)');
    expect(user).toContain('Card 15');
    expect(user).toContain('BRAND DIGEST');
  });
});

describe('loadAiConfig cache', () => {
  it('caches .mache-ai.json reads and updates/invalidates cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mache-cfg-test-'));
    tmpDirs.push(dir);
    await saveAiConfig(dir, { provider: 'command-code-cli', model: 'deepseek/deepseek-v4.1-flash-fast' });
    const c1 = await loadAiConfig(dir);
    expect(c1?.model).toBe('deepseek/deepseek-v4.1-flash-fast');

    // External disk edit stays cached until invalidated
    await fs.writeFile(
      path.join(dir, '.mache-ai.json'),
      JSON.stringify({ provider: 'command-code-cli', model: 'other/model' }),
      'utf8',
    );
    expect((await loadAiConfig(dir))?.model).toBe('deepseek/deepseek-v4.1-flash-fast');

    invalidateAiConfigCache(dir);
    expect((await loadAiConfig(dir))?.model).toBe('other/model');
  });
});
