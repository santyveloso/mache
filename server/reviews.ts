import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AiReview } from '../shared/types.js';

/**
 * AI review queue. Every AI change is applied straight away (speed) but stays "to review" until it is accepted
 * or reverted. Kept in workspace/.mache-reviews.json so a reload doesn't lose the undo point.
 */
export class ReviewQueue {
  private readonly file: string;
  private items: AiReview[] | null = null;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(workspaceDir: string) {
    this.file = path.join(workspaceDir, '.mache-reviews.json');
  }

  async list(): Promise<AiReview[]> {
    if (!this.items) {
      try {
        this.items = JSON.parse(await fs.readFile(this.file, 'utf8')) as AiReview[];
      } catch {
        this.items = [];
      }
    }
    return this.items;
  }

  private save(): Promise<void> {
    const snapshot = JSON.stringify(this.items ?? [], null, 2);
    const run = this.writeQueue.then(() => fs.writeFile(this.file, snapshot));
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  async add(input: Omit<AiReview, 'id' | 'createdAt'>): Promise<AiReview | null> {
    if (input.beforeHtml === undefined && input.createdFrameIds.length === 0) return null;
    if (input.kind === undefined) delete input.kind;
    const items = await this.list();
    const review: AiReview = { ...input, id: 'r-' + crypto.randomBytes(4).toString('hex'), createdAt: Date.now() };
    items.push(review);
    await this.save();
    return review;
  }

  async take(id: string): Promise<AiReview | null> {
    const items = await this.list();
    const i = items.findIndex((r) => r.id === id);
    if (i < 0) return null;
    const [review] = items.splice(i, 1);
    await this.save();
    return review;
  }

  /** Remove reviews on a frame newer than `createdAt` (reverting an older edit discards them). */
  async dropNewerOnFrame(frameId: string, createdAt: number): Promise<void> {
    const items = await this.list();
    this.items = items.filter((r) => !(r.frameId === frameId && r.createdAt > createdAt));
    await this.save();
  }

  /** Forget reviews that point at frames that no longer exist. */
  async prune(existing: Set<string>): Promise<void> {
    const items = await this.list();
    const kept = items
      .map((r) => ({ ...r, createdFrameIds: r.createdFrameIds.filter((id) => existing.has(id)) }))
      .filter((r) => (r.beforeHtml !== undefined && existing.has(r.frameId)) || r.createdFrameIds.length > 0);
    if (kept.length !== items.length) {
      this.items = kept;
      await this.save();
    }
  }

  async clear(): Promise<void> {
    this.items = [];
    await this.save();
  }
}
