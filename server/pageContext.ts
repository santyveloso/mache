import type { Frame, TasteDigest } from '../shared/types.js';

/**
 * Page context for AI prompts: the brand guide and reference frames that sit next to the frame being edited.
 *
 * Text-only models never see other frames on the canvas or the pixels of reference screenshots, so without
 * this they invent a generic look. Instead of raw HTML (mostly presentational markup) each frame is reduced to
 * its design facts: colors by frequency, fonts, font links, sizes, radii and visible text.
 */

const GUIDE_NAME = /palette|font|type|scale|rule|element|token|brand|guide|style|color|colou?r|reference|signature|component/i;

export interface FrameFacts {
  text: string;
  colors: string[];
  fonts: string[];
  fontLinks: string[];
  fontSizes: string[];
  radii: string[];
  images: { src: string; alt: string }[];
}

function topByCount(values: string[], limit: number): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([v]) => v);
}

function normalizeHex(hex: string): string {
  const h = hex.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

const GENERIC_FONTS = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'system-ui',
  'inherit',
  'ui-monospace',
  '-apple-system',
  'blinkmacsystemfont',
  'sfmono-regular',
]);

const FACTS_CACHE_LIMIT = 64;
const factsCache = new Map<string, FrameFacts>();

export function extractFrameFacts(html: string): FrameFacts {
  const cached = factsCache.get(html);
  if (cached) return cached;

  const colors = topByCount(
    [
      ...(html.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) ?? []).map(normalizeHex),
      ...(html.match(/(?:rgba?|oklch|hsla?)\([^)]*\)/g) ?? []).map((c) => c.replace(/\s+/g, ' ')),
    ],
    14,
  );

  const fontNames: string[] = [];
  const collectFonts = (decls: string[]) => {
    for (const decl of decls) {
      const list = decl.replace(/font-family\s*:\s*/i, '');
      for (const raw of list.split(',')) {
        const name = raw.trim().replace(/^['"]|['"]$/g, '').replace(/&quot;/g, '').trim();
        if (name && !name.startsWith('var(') && !GENERIC_FONTS.has(name.toLowerCase())) fontNames.push(name);
      }
    }
  };
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    collectFonts(m[1].match(/font-family\s*:\s*([^;}<]+)/gi) ?? []);
  }
  const withoutStyle = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  collectFonts(withoutStyle.match(/font-family\s*:\s*([^;"}<]+)/gi) ?? []);
  // Inline style="" attributes use single quotes around families.
  for (const m of withoutStyle.matchAll(/font-family:\s*'([^']+)'/g)) fontNames.push(m[1]);

  const fontLinks = [
    ...new Set(
      [...html.matchAll(/(?:href=["']|@import\s+url\(["']?)(https:\/\/[^"')\s]*(?:fonts|typekit|fontshare)[^"')\s]*)/gi)].map(
        (m) => m[1].replace(/&amp;/g, '&'),
      ),
    ),
  ].slice(0, 6);

  const fontSizes = topByCount(html.match(/font-size\s*:\s*[\d.]+(?:px|rem|em)/gi)?.map((s) => s.split(':')[1].trim()) ?? [], 8);
  const radii = topByCount(
    html.match(/border-radius\s*:\s*[^;"}]+/gi)?.map((s) => s.split(':')[1].trim()) ?? [],
    6,
  );
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].slice(0, 4).map((m) => ({
    src: /src=["']([^"']+)/i.exec(m[0])?.[1] ?? '',
    alt: /alt=["']([^"']*)/i.exec(m[0])?.[1] ?? '',
  }));

  const text = withoutStyle
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

  const facts: FrameFacts = { text, colors, fonts: topByCount(fontNames, 8), fontLinks, fontSizes, radii, images };
  if (factsCache.size >= FACTS_CACHE_LIMIT) {
    const oldest = factsCache.keys().next().value;
    if (oldest !== undefined) factsCache.delete(oldest);
  }
  factsCache.set(html, facts);
  return facts;
}

function digestSection(d: TasteDigest): string {
  const compact = {
    source: d.source,
    feels: d.feels,
    colors: d.colors.map((c) => `${c.hex} ${c.role} ${c.share}% (${c.usage})`),
    gradients: d.gradients.slice(0, 3),
    fonts: d.fonts.map((f) => `${f.family} [${f.weights.join(',')}] ${f.role}`),
    fontLinks: d.fontLinks ?? [],
    typeScale: d.typeScale
      .slice(0, 7)
      .map((t) => `${t.role}: ${t.fontFamily} ${t.fontSize}/${t.lineHeight}px w${t.fontWeight} ls ${t.letterSpacing}`),
    elements: d.elements
      .slice(0, 5)
      .map((e) => `${e.kind} "${e.label}": bg ${e.background}, color ${e.color}, border ${e.border}, radius ${e.borderRadius}, padding ${e.padding}, ${e.fontSize} w${e.fontWeight}`),
    radii: d.radii,
    shadows: d.shadows.slice(0, 3),
    rules: d.rules,
    avoid: d.avoid,
  };
  return `BRAND DIGEST (measured from ${d.source}):\n${JSON.stringify(compact)}`;
}

// Colors/fonts of Mâché's own brand-guide card chrome (see buildTasteFrames), not of the brand itself.
const GUIDE_CHROME_COLORS = new Set(['#66655e', '#161614', 'rgba(0,0,0,0.09)', 'rgba(0, 0, 0, 0.09)']);
const GUIDE_CHROME_FONTS = new Set(['JetBrains Mono']);

function frameSection(frame: Frame, guide: boolean): string {
  const f = extractFrameFacts(frame.html);
  if (guide) {
    f.colors = f.colors.filter((c) => !GUIDE_CHROME_COLORS.has(c));
    f.fonts = f.fonts.filter((n) => !GUIDE_CHROME_FONTS.has(n));
  }
  const lines = [`- "${frame.name}" (${frame.width}×${frame.height})${guide ? ' [brand guide]' : ''}`];
  const imageOnly = f.images.length > 0 && f.text.length < 3;
  for (const img of f.images) {
    lines.push(`  image: ${img.alt || 'untitled'} (${img.src}) — a reference screenshot; you cannot see its pixels, rely on the brand guide`);
  }
  if (!imageOnly) {
    if (f.colors.length) lines.push(`  colors: ${f.colors.join(' ')}`);
    if (f.fonts.length) lines.push(`  fonts: ${f.fonts.join(', ')}`);
    if (f.fontLinks.length) lines.push(`  font links: ${f.fontLinks.join(' ')}`);
    if (f.fontSizes.length) lines.push(`  font sizes: ${f.fontSizes.join(' ')}`);
    if (f.radii.length) lines.push(`  radii: ${f.radii.join(' | ')}`);
    const limit = guide ? 700 : 260;
    if (f.text) lines.push(`  text: ${f.text.length > limit ? `${f.text.slice(0, limit)}…` : f.text}`);
  }
  return lines.join('\n');
}

/**
 * Build the context block for a page. `sourceId` (the frame being edited) is left out since its full HTML is
 * already in the prompt. Brand-guide-like frames come first, then the frames closest to the source.
 */
export function buildPageContext(input: {
  frames: Frame[];
  pageId: string;
  sourceId?: string | null;
  digest?: TasteDigest | null;
  maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? 9000;
  const source = input.sourceId ? input.frames.find((f) => f.id === input.sourceId) : undefined;
  const others = input.frames.filter((f) => f.pageId === input.pageId && f.id !== input.sourceId);

  const dist = (f: Frame) => (source ? Math.hypot(f.x - source.x, f.y - source.y) : 0);
  const ranked = others
    .map((f) => ({ f, guide: GUIDE_NAME.test(f.name) }))
    .sort((a, b) => Number(b.guide) - Number(a.guide) || dist(a.f) - dist(b.f));

  const parts: string[] = [];
  let used = 0;
  if (input.digest && input.digest.pageId === input.pageId) {
    const d = digestSection(input.digest);
    parts.push(d);
    used += d.length;
  }
  const frameParts: string[] = [];
  for (const { f, guide } of ranked) {
    const section = frameSection(f, guide);
    if (used + section.length > maxChars) break;
    frameParts.push(section);
    used += section.length;
  }
  if (frameParts.length) parts.push(`OTHER FRAMES ON THIS PAGE:\n${frameParts.join('\n')}`);
  return parts.join('\n\n');
}
