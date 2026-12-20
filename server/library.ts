import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Block library: reusable pieces in three folders, `controls/` (buttons, inputs), `blocks/` (sections) and
 * `screens/` (whole frames). Built-in seeds ship in library-seed/; the user's own live in
 * workspace/library. Each item is one .html file whose first line is a metadata comment:
 *   <!-- mache:library {"name":"Primary button","width":240,"height":120,"background":"#ffffff"} -->
 */

export const LIBRARY_CATEGORIES = ['controls', 'blocks', 'screens'] as const;
export type LibraryCategory = (typeof LIBRARY_CATEGORIES)[number];

export interface LibraryItem {
  id: string; // "<source>:<category>/<slug>"
  category: LibraryCategory;
  name: string;
  width: number;
  height: number;
  background: string;
  builtIn: boolean;
  /** Content hash, used to cache thumbnails. */
  hash: string;
}

const META_RE = /^\s*<!--\s*mache:library\s+(\{[\s\S]*?\})\s*-->\s*/;
// Seeds live in <repo>/library-seed; this file runs from server/ in dev and dist-server/server/ when built.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR =
  [path.join(HERE, '..', 'library-seed'), path.join(HERE, '..', '..', 'library-seed')].find((p) => existsSync(p)) ??
  path.join(HERE, '..', 'library-seed');

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'item'
  );
}

function parse(raw: string): { meta: Partial<LibraryItem>; html: string } {
  const m = raw.match(META_RE);
  if (!m) return { meta: {}, html: raw };
  try {
    return { meta: JSON.parse(m[1]) as Partial<LibraryItem>, html: raw.slice(m[0].length) };
  } catch {
    return { meta: {}, html: raw.slice(m[0].length) };
  }
}

export class Library {
  readonly userDir: string;
  readonly thumbsDir: string;

  constructor(workspaceDir: string) {
    this.userDir = path.join(workspaceDir, 'library');
    this.thumbsDir = path.join(this.userDir, '.thumbs');
  }

  private dirFor(builtIn: boolean): string {
    return builtIn ? SEED_DIR : this.userDir;
  }

  private async listDir(builtIn: boolean): Promise<LibraryItem[]> {
    const out: LibraryItem[] = [];
    for (const category of LIBRARY_CATEGORIES) {
      const dir = path.join(this.dirFor(builtIn), category);
      let files: string[] = [];
      try {
        files = (await fs.readdir(dir)).filter((f) => f.endsWith('.html')).sort();
      } catch {
        continue;
      }
      for (const file of files) {
        const raw = await fs.readFile(path.join(dir, file), 'utf8');
        const { meta } = parse(raw);
        const slug = file.replace(/\.html$/, '');
        out.push({
          id: `${builtIn ? 'seed' : 'user'}:${category}/${slug}`,
          category,
          name: meta.name || slug,
          width: Number(meta.width) || (category === 'screens' ? 1280 : category === 'blocks' ? 1200 : 360),
          height: Number(meta.height) || (category === 'screens' ? 800 : category === 'blocks' ? 480 : 160),
          background: meta.background || '#ffffff',
          builtIn,
          hash: crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12),
        });
      }
    }
    return out;
  }

  /** User items first (newest work), then built-in seeds. */
  async list(): Promise<LibraryItem[]> {
    return [...(await this.listDir(false)), ...(await this.listDir(true))];
  }

  private resolve(id: string): { builtIn: boolean; category: LibraryCategory; file: string } | null {
    const m = id.match(/^(seed|user):(controls|blocks|screens)\/([a-z0-9-]+)$/);
    if (!m) return null;
    const builtIn = m[1] === 'seed';
    const category = m[2] as LibraryCategory;
    return { builtIn, category, file: path.join(this.dirFor(builtIn), category, `${m[3]}.html`) };
  }

  async get(id: string): Promise<(LibraryItem & { html: string }) | null> {
    const loc = this.resolve(id);
    if (!loc) return null;
    const item = (await this.list()).find((i) => i.id === id);
    if (!item) return null;
    const { html } = parse(await fs.readFile(loc.file, 'utf8'));
    return { ...item, html };
  }

  async save(input: {
    category: LibraryCategory;
    name: string;
    html: string;
    width: number;
    height: number;
    background?: string;
  }): Promise<LibraryItem> {
    const dir = path.join(this.userDir, input.category);
    await fs.mkdir(dir, { recursive: true });
    const base = slugify(input.name);
    let slug = base;
    for (let n = 2; ; n += 1) {
      try {
        await fs.access(path.join(dir, `${slug}.html`));
        slug = `${base}-${n}`;
      } catch {
        break;
      }
    }
    const meta = {
      name: input.name,
      width: Math.round(input.width),
      height: Math.round(input.height),
      background: input.background ?? '#ffffff',
    };
    await fs.writeFile(path.join(dir, `${slug}.html`), `<!-- mache:library ${JSON.stringify(meta)} -->\n${input.html}\n`);
    const item = (await this.list()).find((i) => i.id === `user:${input.category}/${slug}`);
    if (!item) throw new Error('Saved item not found');
    return item;
  }

  async remove(id: string): Promise<boolean> {
    const loc = this.resolve(id);
    if (!loc || loc.builtIn) return false;
    try {
      await fs.unlink(loc.file);
      return true;
    } catch {
      return false;
    }
  }

  async cachedThumb(hash: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(path.join(this.thumbsDir, `${hash}.png`));
    } catch {
      return null;
    }
  }

  async storeThumb(hash: string, png: Buffer): Promise<void> {
    await fs.mkdir(this.thumbsDir, { recursive: true });
    await fs.writeFile(path.join(this.thumbsDir, `${hash}.png`), png);
  }
}
