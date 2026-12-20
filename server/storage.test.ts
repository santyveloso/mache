import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStorage } from './storage.js';

let tmpDir: string;
let storage: FileStorage;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mache-storage-test-'));
  storage = new FileStorage(tmpDir);
  await storage.init();
});

afterEach(async () => {
  await storage.flush();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('FileStorage caching and deferred writes', () => {
  it('serves cached tokens, DESIGN.md, and frames and invalidates narrowly on external edits', async () => {
    const frame = await storage.createFrame({ name: 'Hero', html: '<h1>V1</h1>' });
    expect(await storage.getTokens()).toContain('--accent');
    expect(await storage.getDesignMd()).toContain('# DESIGN.md');
    expect((await storage.getFrame(frame.id))?.html).toBe('<h1>V1</h1>');

    // External disk edit is invisible until invalidated
    await fs.writeFile(storage.tokensFile, ':root { --accent: #00ff00; }', 'utf8');
    expect(await storage.getTokens()).toContain('#d94e28');

    storage.invalidateCache(storage.tokensFile);
    expect(await storage.getTokens()).toContain('#00ff00');

    // External frame HTML edit
    const frameFile = path.join(storage.framesDir, `${frame.id}.html`);
    await fs.writeFile(frameFile, '<h1>External</h1>', 'utf8');
    expect((await storage.getFrame(frame.id))?.html).toBe('<h1>V1</h1>');

    const vBefore = storage.getVersion();
    storage.invalidateCache(frameFile);
    expect(storage.getVersion()).toBeGreaterThan(vBefore);
    expect((await storage.getFrame(frame.id))?.html).toBe('<h1>External</h1>');
  });

  it('skips rewriting canvas.json when only HTML changes', async () => {
    const frame = await storage.createFrame({ name: 'Card', html: '<div>A</div>' });
    const beforeStat = await fs.stat(storage.canvasFile);
    // Wait a tiny bit to distinguish mtime if a rewrite occurred
    await new Promise((r) => setTimeout(r, 25));
    await storage.updateFrame(frame.id, { html: '<div>B</div>' });
    const afterStat = await fs.stat(storage.canvasFile);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    expect(await fs.readFile(path.join(storage.framesDir, `${frame.id}.html`), 'utf8')).toBe('<div>B</div>');
  });

  it('updateFrameDeferred updates memory immediately and persists ordered concurrent writes without loss', async () => {
    const frame = await storage.createFrame({ name: 'Landing', html: '<p>0</p>' });
    const r1 = await storage.updateFrameDeferred(frame.id, { html: '<p>1</p>' });
    const r2 = await storage.updateFrameDeferred(frame.id, { html: '<p>2</p>' });
    const r3 = await storage.updateFrameDeferred(frame.id, { html: '<p>3</p>', name: 'Landing v3' });

    expect(r1?.frame.html).toBe('<p>1</p>');
    expect(r2?.frame.html).toBe('<p>2</p>');
    expect(r3?.frame.name).toBe('Landing v3');

    // Immediate in-memory read sees the latest version before flush
    const inMem = await storage.getFrame(frame.id);
    expect(inMem?.html).toBe('<p>3</p>');
    expect(inMem?.name).toBe('Landing v3');

    // After flush, disk has the final ordered state and no write was lost
    await storage.flush();
    const fresh = new FileStorage(tmpDir);
    const onDisk = await fresh.getFrame(frame.id);
    expect(onDisk?.html).toBe('<p>3</p>');
    expect(onDisk?.name).toBe('Landing v3');
  });

  it('never drops a deferred position change when the cache is invalidated before the write', async () => {
    const frame = await storage.createFrame({ name: 'Move me', html: '<p>x</p>' });
    const res = await storage.updateFrameDeferred(frame.id, { x: 777 });
    storage.invalidateCache(); // e.g. an external edit lands between the in-memory update and the disk write
    await res?.persisted;
    storage.invalidateCache();
    expect((await storage.getFrame(frame.id))?.x).toBe(777);
  });

  it('tells an IDE edit apart from its own pending writes', async () => {
    const frame = await storage.createFrame({ name: 'Ext', html: '<p>v1</p>' });
    const file = path.join(tmpDir, 'frames', `${frame.id}.html`);
    const res = await storage.updateFrameDeferred(frame.id, { html: '<p>v2</p>' });
    expect(await storage.isExternalFrameEdit(file)).toBe(false); // our write is still pending
    await res?.persisted;
    expect(await storage.isExternalFrameEdit(file)).toBe(false); // disk matches what we hold
    await fs.writeFile(file, '<p>from the IDE</p>', 'utf8');
    expect(await storage.isExternalFrameEdit(file)).toBe(true);
  });
});

