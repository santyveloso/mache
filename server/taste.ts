import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  TasteColor,
  TasteDigest,
  TasteHeroBlock,
  TasteElement,
  TasteFont,
  TasteTypeStep,
} from '../shared/types.js';
import { runRawPrompt } from './agent.js';
import { withHeadlessBrowser } from './browser.js';

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'reference'
  );
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  return [
    parseInt(full.slice(0, 2), 16) || 0,
    parseInt(full.slice(2, 4), 16) || 0,
    parseInt(full.slice(4, 6), 16) || 0,
  ];
}

function rgbDist(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

function hexLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/** Sum of RGB channel differences (0..765). */
function colorDistance(a: string, b: string): number {
  const x = hexToRgb(a), y = hexToRgb(b);
  return Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]);
}

function hexSaturation(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  const l = (max + min) / 2;
  return l > 0.5 ? d / (2 - max - min) : d / (max + min);
}

function mergeAndDedupeColors(
  raw: { hex: string; share: number; usage: string }[],
  maxColors = 8,
): { hex: string; share: number; usage: string }[] {
  const sorted = [...raw].sort((a, b) => b.share - a.share);
  const merged: { hex: string; share: number; usage: string }[] = [];

  for (const item of sorted) {
    const hex = item.hex.toLowerCase();
    const existing = merged.find((m) => rgbDist(m.hex, hex) < 28);
    if (existing) {
      existing.share += item.share;
      continue;
    }
    merged.push({ hex, share: item.share, usage: item.usage });
  }

  // Ensure chromatic accents (like electric blue, lavender, peach) don't get crowded out by 5 greys
  const top = merged.slice(0, maxColors);
  const extras = merged
    .slice(maxColors)
    .filter((c) => hexSaturation(c.hex) > 0.38 && !top.some((t) => rgbDist(t.hex, c.hex) < 42));

  for (const accent of extras.slice(0, 2)) {
    // Replace the lowest-share near-neutral "other" color (not #0 or #1)
    let replaceIdx = -1;
    for (let i = top.length - 1; i >= 2; i--) {
      if (hexSaturation(top[i].hex) < 0.14) {
        replaceIdx = i;
        break;
      }
    }
    if (replaceIdx !== -1) top[replaceIdx] = accent;
  }

  return top.sort((a, b) => b.share - a.share);
}

function classifyPalette(raw: { hex: string; share: number; usage: string }[]): TasteColor[] {
  if (raw.length === 0) {
    return [
      { hex: '#ffffff', role: 'ground', share: 60, usage: 'Background' },
      { hex: '#f4f3ef', role: 'surface', share: 20, usage: 'Surface' },
      { hex: '#161614', role: 'ink', share: 12, usage: 'Primary ink' },
      { hex: '#66655e', role: 'ink-soft', share: 5, usage: 'Muted ink' },
      { hex: '#d94e28', role: 'accent', share: 3, usage: 'Accent' },
    ];
  }

  const deduped = mergeAndDedupeColors(raw, 12);
  const total = deduped.reduce((s, c) => s + c.share, 0) || 1;
  const normalized = deduped.map((c) => ({
    ...c,
    share: Math.max(1, Math.round((c.share / total) * 100)),
  }));

  const ground = normalized[0];
  const isDark = hexLuminance(ground.hex) < 0.25;

  let accentPicked = false;
  let inkPicked = false;
  let inkSoftPicked = false;
  let surfacePicked = false;

  return normalized.map((c, idx) => {
    if (idx === 0) return { ...c, role: 'ground' };
    const lum = hexLuminance(c.hex);
    const sat = hexSaturation(c.hex);

    if (!accentPicked && sat > 0.35 && c.share <= 40) {
      accentPicked = true;
      return { ...c, role: 'accent' };
    }
    if (!inkPicked && ((isDark && lum > 0.6) || (!isDark && lum < 0.22))) {
      inkPicked = true;
      return { ...c, role: 'ink' };
    }
    if (!inkSoftPicked && ((isDark && lum > 0.28 && lum <= 0.6) || (!isDark && lum >= 0.22 && lum < 0.58))) {
      inkSoftPicked = true;
      return { ...c, role: 'ink-soft' };
    }
    if (!surfacePicked && ((isDark && lum < 0.18) || (!isDark && lum > 0.8 && sat < 0.15))) {
      surfacePicked = true;
      return { ...c, role: 'surface' };
    }
    return { ...c, role: c.usage.toLowerCase().includes('border') ? 'line' : 'other' };
  });
}

function cleanFontName(family: string): { display: string; swap: string | null } {
  const f = family.replace(/["']/g, '').trim();
  const lower = f.toLowerCase();
  if (lower.startsWith('__') || lower === 'sansfont' || lower === 'font-sans' || lower === 'displayfont' || lower === 'bodyfont') {
    return { display: f, swap: lower.includes('display') ? 'Plus Jakarta Sans' : 'Inter' };
  }
  if (lower.includes('sf pro') || lower === '-apple-system' || lower === 'blinkmacsystemfont') {
    return { display: f, swap: 'Inter' };
  }
  if (lower.includes('sf mono') || lower === 'monofont') {
    return { display: f, swap: 'JetBrains Mono' };
  }
  return { display: f, swap: null };
}

function summarizeRules(digest: Omit<TasteDigest, 'feels' | 'rules' | 'avoid'>): {
  feels: string;
  rules: string[];
  avoid: string[];
} {
  const ground = digest.colors.find((c) => c.role === 'ground')?.hex ?? '#ffffff';
  const surface = digest.colors.find((c) => c.role === 'surface')?.hex ?? ground;
  const isDark = hexLuminance(ground) < 0.25;
  const ink = digest.colors.find((c) => c.role === 'ink')?.hex ?? (isDark ? '#f4f4f2' : '#161614');
  const inkSoft = digest.colors.find((c) => c.role === 'ink-soft')?.hex ?? (isDark ? '#a1a1aa' : '#6b7280');
  const accent = digest.colors.find((c) => c.role === 'accent')?.hex;
  const topFont = digest.fonts[0]?.family ?? 'Inter';
  const topWeights = digest.fonts[0]?.weights.join(', ') || '400, 600';
  const h1 = digest.typeScale[0];
  const body = digest.typeScale.find((t) => t.fontSize >= 13 && t.fontSize <= 17) ?? digest.typeScale[digest.typeScale.length - 1];
  const radius = digest.radii[0] ?? '8px';

  const sat = hexSaturation(ground);
  const groundFeel = isDark
    ? `dark ground ${ground}`
    : sat > 0.45
      ? `bold saturated ground ${ground}`
      : hexLuminance(ground) > 0.85
        ? `airy light ground ${ground}`
        : `muted tinted ground ${ground}`;
  const bandFeel =
    digest.bands && digest.bands.length > 1 ? `color-blocked bands ${digest.bands.slice(0, 5).map((b) => b.hex).join(' → ')}` : '';
  const big = digest.typeScale[0];
  const displayFeel =
    big && big.fontSize >= 96
      ? `poster-scale ${big.textTransform === 'uppercase' ? 'uppercase ' : ''}${big.fontFamily} display (${big.fontSize}px)`
      : '';
  const feels = [
    groundFeel,
    bandFeel,
    displayFeel,
    accent ? `accent ${accent}` : 'monochrome register',
    digest.gradients.length > 0 ? 'atmospheric gradients' : 'flat crisp surfaces',
  ]
    .filter(Boolean)
    .join('; ');

  const rules: string[] = [
    `Ground ${ground}, surface ${surface}; ink ${ink} with muted ${inkSoft}.`,
    accent ? `Use accent ${accent} sparingly for key highlights, links, and active charts.` : `Rely on tonal contrast and weight instead of bright accents.`,
    `Primary face "${topFont}" using weights ${topWeights}.`,
  ];

  if (h1 && body && h1 !== body) {
    rules.push(
      `Display "${h1.fontFamily}" ${h1.fontWeight} at ${h1.fontSize}/${h1.lineHeight}px (${h1.letterSpacing})${h1.textTransform ? `, ${h1.textTransform}` : ''}; body ${body.fontWeight} at ${body.fontSize}/${body.lineHeight}px.`,
    );
  }
  if (digest.bands && digest.bands.length > 1) {
    rules.push(`Page is built from full-width bands, top to bottom: ${digest.bands.map((b) => `${b.hex} (${b.from}-${b.to}%)`).join(', ')}.`);
  }
  if (digest.radii.length > 0) {
    rules.push(`Corner radii: ${digest.radii.slice(0, 4).join(', ')} (primary ${radius}).`);
  }
  if (digest.transitions.length > 0) {
    rules.push(`Motion timing: ${digest.transitions[0]}.`);
  }

  const avoid = [
    isDark ? 'pure #ffffff text on dark grounds or heavy drop shadows' : 'muddy grey borders instead of crisp 1px hairlines',
    'unmeasured extra font families or unrelated corner radii',
    'overusing the primary accent across neutral chrome',
  ];

  return { feels, rules: rules.slice(0, 7), avoid };
}

/** Accept or remove cookie / consent overlays so the page itself (not the banner) is measured. */
async function dismissConsentOverlays(page: import('playwright-core').Page): Promise<void> {
  await page
    .evaluate(`(() => {
      const CONSENT = /cookie|consent|gdpr|privacy|cookiebot|onetrust|didomi|usercentrics|cmp/i;
      const ACCEPT = /^(accept|accept all|allow|allow all|agree|i agree|ok|okay|got it|aceitar|aceito|accepter|akzeptieren|godkend|accepter alle|tillad alle)$/i;
      const inConsent = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) { if (CONSENT.test((n.id || '') + ' ' + (n.className && n.className.baseVal === undefined ? n.className : '') + ' ' + (n.getAttribute('aria-label') || ''))) return true; } return false; };
      for (const b of Array.from(document.querySelectorAll('button, a[role="button"], [role="button"], input[type="button"], input[type="submit"]'))) {
        const t = (b.innerText || b.value || '').trim();
        if (ACCEPT.test(t) && (inConsent(b) || /cookie/i.test((b.closest('div,section,aside,dialog') || {}).innerText || ''))) { try { b.click(); } catch {} break; }
      }
    })()`)
    .catch(() => undefined);
  await page.waitForTimeout(350);
  await page
    .evaluate(`(() => {
      const CONSENT = /cookie|consent|gdpr|cookiebot|onetrust|didomi|usercentrics/i;
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'sticky' && el.tagName !== 'DIALOG') continue;
        const label = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '') + ' ' + (el.getAttribute('aria-label') || '');
        const text = (el.innerText || '').slice(0, 600);
        if (CONSENT.test(label) || (/cookie/i.test(text) && text.length < 1500)) el.remove();
      }
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    })()`)
    .catch(() => undefined);
}

export async function extractTasteFromUrl(rawUrl: string, workspaceDir?: string): Promise<TasteDigest> {
  const url = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;

  const result = await withHeadlessBrowser(async (browser) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 22000 });
    await page.waitForLoadState('networkidle', { timeout: 7000 }).catch(() => undefined);
    await page.waitForTimeout(550);
    await dismissConsentOverlays(page);

    // Capture hero screenshot
    const heroBuf = await page.screenshot({ type: 'png' });

    // Capture a full-page (capped at 4500px) screenshot for real pixel color sampling (clouds, gradients, charts, cards!)
    const midBuf = await page
      .screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1440, height: 3600 } })
      .catch(() => heroBuf);

    // The page's section bands top to bottom (e.g. red hero -> beige body -> dark footer). Many sites recolor the
    // page as you scroll, so scroll through it and read the real pixels down the left edge at each step.
    const docH = Math.min(9000, await page.evaluate<number>('document.documentElement.scrollHeight').catch(() => 900));
    const strips: { y: number; data: string }[] = [];
    for (let y = 0; y < docH; y += 600) {
      await page.evaluate(`window.scrollTo(0, ${y})`).catch(() => undefined);
      await page.waitForTimeout(380); // let scroll-driven theme transitions settle
      const actualY = await page.evaluate<number>('Math.round(window.scrollY)').catch(() => y);
      const buf = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 12, height: 900 } }).catch(() => null);
      if (buf) strips.push({ y: actualY, data: `data:image/png;base64,${buf.toString('base64')}` });
    }
    await page.evaluate('window.scrollTo(0, 0)').catch(() => undefined);
    await page.waitForTimeout(150);
    const bands = strips.length
      ? await page
          .evaluate<{ hex: string; from: number; to: number }[]>(
            `(async ({ strips, docH }) => {
              const rowAt = new Map();
              for (const s of strips) {
                const img = new Image();
                await new Promise((r) => { img.onload = r; img.onerror = r; img.src = s.data; });
                if (!img.width) continue;
                const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
                const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                const scale = img.height / 900;
                // Skip the top 120px of each view (fixed headers) and sample every 10px.
                for (let vy = 120; vy < 900; vy += 10) {
                  const py = Math.round(vy * scale), i = (py * c.width + Math.round(c.width / 2)) * 4;
                  const abs = s.y + vy;
                  if (abs < docH && !rowAt.has(Math.round(abs / 10))) rowAt.set(Math.round(abs / 10), [d[i], d[i + 1], d[i + 2]]);
                }
              }
              const keys = Array.from(rowAt.keys()).sort((a, b) => a - b);
              const out = [];
              for (const k of keys) {
                const [r, g, b] = rowAt.get(k); const last = out[out.length - 1];
                if (last && Math.abs(last.r - r) + Math.abs(last.g - g) + Math.abs(last.b - b) < 40) { last.end = k; continue; }
                out.push({ r, g, b, start: k, end: k });
              }
              const total = docH / 10;
              const hex = (v) => Math.round(v).toString(16).padStart(2, '0');
              const merged = [];
              for (const o of out.filter((o) => (o.end - o.start + 1) / total >= 0.04)) {
                const h = '#' + hex(o.r) + hex(o.g) + hex(o.b);
                const last = merged[merged.length - 1];
                if (last && last.hex === h) { last.to = (o.end + 1) / total; continue; }
                merged.push({ hex: h, from: o.start / total, to: (o.end + 1) / total });
              }
              return merged.slice(0, 10).map((m) => ({ hex: m.hex, from: Math.round(m.from * 100), to: Math.min(100, Math.round(m.to * 100)) }));
            })(${JSON.stringify({ strips, docH })})`,
          )
          .catch(() => [])
      : [];

    // Sample dominant pixels from both hero & extended screenshot using an offscreen canvas
    const sampleScript = `(async (dataUrls) => {
      const buckets = new Map();
      const step = 20;
      for (const src of dataUrls) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const c = document.createElement('canvas');
            const scale = Math.min(1, 220 / Math.max(img.width, img.height));
            c.width = Math.max(1, Math.round(img.width * scale));
            c.height = Math.max(1, Math.round(img.height * scale));
            const ctx = c.getContext('2d');
            if (!ctx) return resolve();
            ctx.drawImage(img, 0, 0, c.width, c.height);
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
              if (d[i + 3] < 180) continue;
              const r = d[i], g = d[i + 1], b = d[i + 2];
              const k = Math.round(r / step) + '-' + Math.round(g / step) + '-' + Math.round(b / step);
              const prev = buckets.get(k);
              if (prev) { prev.r += r; prev.g += g; prev.b += b; prev.c += 1; }
              else buckets.set(k, { r, g, b, c: 1 });
            }
            resolve();
          };
          img.onerror = () => resolve();
          img.src = src;
        });
      }
      return Array.from(buckets.values())
        .sort((a, b) => b.c - a.c)
        .slice(0, 24)
        .map((p) => {
          const r = Math.round(p.r / p.c), g = Math.round(p.g / p.c), b = Math.round(p.b / p.c);
          return {
            hex: '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join(''),
            share: p.c * 1400,
            usage: 'Rendered pixel'
          };
        });
    })`;

    const heroDataUrl = `data:image/png;base64,${heroBuf.toString('base64')}`;
    const midDataUrl = `data:image/png;base64,${midBuf.toString('base64')}`;
    const pixelColors = await page.evaluate<{ hex: string; share: number; usage: string }[]>(
      `${sampleScript}(${JSON.stringify([heroDataUrl, midDataUrl])})`,
    );

    interface MeasuredPageData {
      title: string;
      hostname: string;
      colors: { hex: string; share: number; usage: string }[];
      gradients: string[];
      cssVars: Record<string, string>;
      fontLinks: string[];
      fontFaces: { family: string; weight: string }[];
      fontFaceSrcs: { family: string; weight: string; style: string; url: string }[];
      heroBlocks: TasteHeroBlock[];
      fonts: { family: string; weights: number[] }[];
      typeScale: {
        fontFamily: string;
        fontSize: number;
        lineHeight: number;
        fontWeight: number;
        letterSpacing: string;
        textTransform: string;
        sample: string;
        count: number;
      }[];
      elements: TasteElement[];
      radii: string[];
      shadows: string[];
      borders: string[];
      transitions: string[];
    }

    const measureScript = `(() => {
      const swatch = document.createElement('canvas');
      swatch.width = 1; swatch.height = 1;
      const sctx = swatch.getContext('2d', { willReadFrequently: true });

      function toHex(value) {
        if (!value || value === 'transparent' || value === 'none') return null;
        if (!sctx) return null;
        sctx.clearRect(0, 0, 1, 1);
        sctx.fillStyle = 'rgba(0,0,0,0)';
        sctx.fillStyle = value;
        sctx.fillRect(0, 0, 1, 1);
        const d = sctx.getImageData(0, 0, 1, 1).data;
        if (d[3] < 20) return null;
        return '#' + [d[0], d[1], d[2]].map(function(n) { return n.toString(16).padStart(2, '0'); }).join('');
      }

      const colorWeights = new Map();
      function addColor(hex, weight, usage) {
        if (!hex || weight <= 0) return;
        const prev = colorWeights.get(hex);
        if (prev) prev.weight += weight;
        else colorWeights.set(hex, { weight, usage });
      }

      const bodyBg = toHex(getComputedStyle(document.body).backgroundColor) || toHex(getComputedStyle(document.documentElement).backgroundColor);
      if (bodyBg) addColor(bodyBg, 1440 * 900 * 0.45, 'Page ground');

      // 1. Inspect :root and body CSS custom properties (--*) directly from stylesheets & computed styles
      const cssVars = {};
      const fontFaceMap = new Map();
      const fontLinks = [];
      const fontFaceSrcs = [];
      const heroBlocks = [];
      const PUBLIC_FONT_HOSTS = ['fonts.googleapis.com', 'api.fontshare.com', 'fonts.bunny.net', 'use.typekit.net'];

      for (const link of Array.from(document.querySelectorAll('link[rel="stylesheet"]'))) {
        const href = link.href || '';
        if (PUBLIC_FONT_HOSTS.some(function(h) { return href.includes(h); })) {
          fontLinks.push(href);
        }
      }

      const rootCs = getComputedStyle(document.documentElement);
      const bodyCs = getComputedStyle(document.body);

      function collectVarsFromStyle(styleObj) {
        if (!styleObj) return;
        for (let i = 0; i < styleObj.length; i++) {
          const prop = styleObj[i];
          if (prop && prop.startsWith('--')) {
            const val = (styleObj.getPropertyValue(prop) || '').trim();
            if (val) cssVars[prop] = val;
          }
        }
      }

      collectVarsFromStyle(document.documentElement.style);
      collectVarsFromStyle(document.body.style);

      for (const sheet of Array.from(document.styleSheets)) {
        let rules;
        try { rules = sheet.cssRules; } catch { continue; }
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          if (rule.type === 1 && rule.selectorText) {
            const sel = rule.selectorText.trim();
            if (sel === ':root' || sel === 'body' || sel === 'html' || sel === 'html, body' || sel === ':root, body' || sel.includes('body')) {
              if (sel.length < 40) collectVarsFromStyle(rule.style);
            }
          } else if (rule.type === 5 && rule.style) {
            // @font-face
            const fam = (rule.style.getPropertyValue('font-family') || '').replace(/["']/g, '').trim();
            const wt = (rule.style.getPropertyValue('font-weight') || '400').trim();
            const srcText = rule.style.getPropertyValue('src') || '';
            const urls = Array.from(srcText.matchAll(/url\\(\\s*["']?([^"')]+)["']?\\s*\\)/g)).map(function(m) { return m[1]; });
            const pick = urls.find(function(u) { return /\\.woff2(\\?|#|$)/i.test(u); }) || urls.find(function(u) { return /\\.woff(\\?|#|$)/i.test(u); }) || urls.find(function(u) { return /\\.(otf|ttf)(\\?|#|$)/i.test(u); });
            if (fam && pick && !/^data:/i.test(pick) && fontFaceSrcs.length < 24) {
              try {
                fontFaceSrcs.push({
                  family: fam,
                  weight: wt,
                  style: (rule.style.getPropertyValue('font-style') || 'normal').trim(),
                  url: new URL(pick, sheet.href || location.href).href,
                });
              } catch {}
            }
            if (fam) {
              const prev = fontFaceMap.get(fam) || new Set();
              const num = parseInt(wt, 10);
              prev.add(Number.isNaN(num) ? 400 : num);
              fontFaceMap.set(fam, prev);
            }
          }
        }
      }

      // Resolve any var(--x) references and check computed values on body/:root
      for (const key of Object.keys(cssVars)) {
        const resolved = (bodyCs.getPropertyValue(key) || rootCs.getPropertyValue(key) || cssVars[key]).trim();
        cssVars[key] = resolved;
        // Inject declared color tokens directly so brand palettes (like --color-1..11) are never missed
        if (/^(#|rgb|hsl|oklch|lab|color\\()/i.test(resolved)) {
          const hex = toHex(resolved);
          if (hex) addColor(hex, 260000, 'CSS var ' + key);
        }
      }

      // Also record actually loaded fonts from document.fonts
      if (document.fonts && document.fonts.forEach) {
        document.fonts.forEach(function(ff) {
          if (ff.status === 'loaded' || ff.status === 'loading') {
            const fam = String(ff.family || '').replace(/["']/g, '').trim();
            if (!fam) return;
            const prev = fontFaceMap.get(fam) || new Set();
            const num = parseInt(String(ff.weight || '400'), 10);
            prev.add(Number.isNaN(num) ? 400 : num);
            fontFaceMap.set(fam, prev);
          }
        });
      }

      const fontMap = new Map();
      const typeMap = new Map();
      const radiiCount = new Map();
      const shadowCount = new Map();
      const borderCount = new Map();
      const transitionCount = new Map();
      const gradientSet = new Set();
      const elementsFound = [];
      const seenElKeys = new Set();

      const elements = Array.from(document.querySelectorAll('body *')).slice(0, 1800);
      for (const el of elements) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4 || rect.top > 12000) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.1) continue;

        const area = Math.min(rect.width * rect.height, 1440 * 900);
        const bg = toHex(cs.backgroundColor);
        if (bg) addColor(bg, area * 0.7, rect.width > 500 ? 'Surface' : 'Fill');

        if (cs.backgroundImage && cs.backgroundImage.includes('gradient(') && gradientSet.size < 4) {
          const g = cs.backgroundImage.slice(0, 220);
          gradientSet.add(g);
        }

        const borderCol = toHex(cs.borderTopColor);
        if (borderCol && parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderTopWidth) <= 3) {
          addColor(borderCol, (rect.width + rect.height) * 2, 'Border');
          const bKey = cs.borderTopWidth + ' solid ' + borderCol;
          borderCount.set(bKey, (borderCount.get(bKey) || 0) + 1);
        }

        const radius = cs.borderTopLeftRadius;
        if (radius && radius !== '0px' && !radius.includes('%')) {
          const px = Math.round(parseFloat(radius));
          if (px > 0 && px <= 999) {
            const label = px >= 100 ? '9999px' : px + 'px';
            radiiCount.set(label, (radiiCount.get(label) || 0) + 1);
          }
        }

        if (cs.boxShadow && cs.boxShadow !== 'none') {
          shadowCount.set(cs.boxShadow.slice(0, 110), (shadowCount.get(cs.boxShadow.slice(0, 110)) || 0) + 1);
        }

        if (cs.transitionDuration && cs.transitionDuration !== '0s' && cs.transitionProperty !== 'all') {
          const tKey = (cs.transitionDuration + ' ' + cs.transitionTimingFunction).slice(0, 60);
          transitionCount.set(tKey, (transitionCount.get(tKey) || 0) + 1);
        }

        // Capture real interactive buttons, pills & accent links
        const tag = el.tagName;
        const label = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (elementsFound.length < 8 && label.length >= 2 && label.length <= 36 && rect.height >= 20 && rect.height <= 64 && rect.width >= 40 && rect.width <= 340) {
          const isBtn = tag === 'BUTTON' || (tag === 'A' && bg !== null && parseFloat(cs.paddingLeft) >= 10);
          const isPill = !isBtn && parseFloat(cs.borderTopLeftRadius) >= 100 && (bg !== null || parseFloat(cs.borderTopWidth) > 0);
          const isAccentLink = tag === 'A' && !isBtn && toHex(cs.color) && toHex(cs.color) !== '#000000' && toHex(cs.color) !== toHex(getComputedStyle(document.body).color);
          if (isBtn || isPill || isAccentLink) {
            const key = (isBtn ? 'b' : isPill ? 'p' : 'l') + '|' + (bg || 't') + '|' + (toHex(cs.color) || '') + '|' + cs.borderTopLeftRadius;
            if (!seenElKeys.has(key)) {
              seenElKeys.add(key);
              elementsFound.push({
                kind: isBtn ? 'button' : isPill ? 'pill' : 'link',
                label,
                background: bg || 'transparent',
                color: toHex(cs.color) || '#111111',
                border: parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopWidth + ' solid ' + (borderCol || 'rgba(0,0,0,0.12)') : 'none',
                borderRadius: cs.borderTopLeftRadius,
                padding: cs.paddingTop + ' ' + cs.paddingRight,
                fontSize: cs.fontSize,
                fontWeight: cs.fontWeight
              });
            }
          }
        }

        let directText = '';
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && n.textContent) directText += ' ' + n.textContent.trim();
        }
        directText = directText.trim();

        if (directText.length >= 2) {
          // The first screen's composition: where each text block sits, how big and what color.
          const absTop = rect.top + window.scrollY;
          if (absTop < 900 && rect.left < 1440 && heroBlocks.length < 40) {
            heroBlocks.push({
              text: directText.slice(0, 48),
              fontFamily: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
              fontSize: Math.round(parseFloat(cs.fontSize)),
              textTransform: cs.textTransform === 'none' ? '' : cs.textTransform,
              color: toHex(cs.color) || cs.color,
              x: Math.round(rect.left), y: Math.round(absTop), w: Math.round(rect.width), h: Math.round(rect.height),
            });
          }
          const ink = toHex(cs.color);
          const fontSize = Math.round(parseFloat(cs.fontSize));
          const fontWeight = Math.round(parseFloat(cs.fontWeight)) || 400;
          const lhRaw = parseFloat(cs.lineHeight);
          const lineHeight = Number.isNaN(lhRaw) ? Math.round(fontSize * 1.4) : Math.round(lhRaw);
          const primaryFamily = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
          const letterSpacing = cs.letterSpacing === 'normal' ? '0em' : cs.letterSpacing;

          if (ink) addColor(ink, directText.length * fontSize * 10, 'Text ink');

          if (primaryFamily && primaryFamily.toLowerCase() !== 'arial' && primaryFamily.toLowerCase() !== 'times new roman') {
            if (!fontMap.has(primaryFamily)) fontMap.set(primaryFamily, new Set());
            fontMap.get(primaryFamily).add(fontWeight);
          }

          // Poster-sized display type (200-400px headlines) is often the most characteristic thing on the page.
          if (fontSize >= 11 && fontSize <= 640) {
            const textTransform = cs.textTransform === 'none' ? '' : cs.textTransform;
            const key = primaryFamily + '|' + fontSize + '|' + fontWeight + '|' + textTransform;
            const existing = typeMap.get(key);
            if (existing) existing.count += 1;
            else typeMap.set(key, { fontFamily: primaryFamily, fontSize, lineHeight, fontWeight, letterSpacing, textTransform, sample: directText.slice(0, 64), count: 1 });
          }
        }
      }

      function sortEntries(m, limit) {
        return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, limit).map((e) => e[0]);
      }

      // Keep top 40 relevant CSS vars (colors & fonts first)
      const trimmedVars = {};
      const varKeys = Object.keys(cssVars).filter(function(k) {
        const v = cssVars[k];
        return v.length <= 80 && !k.startsWith('--tw-') && !k.startsWith('--wp-');
      });
      varKeys.sort(function(a, b) {
        const score = function(k) { return /color|font|body|bold|black|medium|regular|heading|display|sharpie|bg|ink|accent/i.test(k) ? 0 : 1; };
        return score(a) - score(b);
      });
      for (const k of varKeys.slice(0, 40)) trimmedVars[k] = cssVars[k];

      const fontFaces = Array.from(fontFaceMap.entries()).map(function(e) {
        return { family: e[0], weight: Array.from(e[1]).sort(function(a, b) { return a - b; }).join(',') };
      });

      return {
        title: document.title.trim() || location.hostname,
        hostname: location.hostname,
        colors: Array.from(colorWeights.entries()).sort((a, b) => b[1].weight - a[1].weight).slice(0, 24).map((e) => ({ hex: e[0], share: e[1].weight, usage: e[1].usage })),
        gradients: Array.from(gradientSet),
        cssVars: trimmedVars,
        fontLinks: Array.from(new Set(fontLinks)),
        fontFaces,
        fontFaceSrcs,
        heroBlocks: heroBlocks.sort(function(a, b) { return b.fontSize * b.w - a.fontSize * a.w; }).slice(0, 10).sort(function(a, b) { return a.y - b.y; }),
        fonts: Array.from(fontMap.entries()).map((e) => ({ family: e[0], weights: Array.from(e[1]).sort((a, b) => a - b) })).slice(0, 6),
        typeScale: Array.from(typeMap.values()).sort((a, b) => b.fontSize - a.fontSize || b.fontWeight - a.fontWeight).filter((s, i, arr) => i === 0 || Math.abs(s.fontSize - arr[i - 1].fontSize) >= 3 || s.fontWeight !== arr[i - 1].fontWeight).slice(0, 7),
        elements: elementsFound,
        radii: sortEntries(radiiCount, 5),
        shadows: sortEntries(shadowCount, 3),
        borders: sortEntries(borderCount, 3),
        transitions: sortEntries(transitionCount, 3)
      };
    })()`;

    const dom = await page.evaluate<MeasuredPageData>(measureScript);
    const fontFiles: { family: string; weight: string; style: string; ext: string; body: Buffer }[] = [];
    if (workspaceDir) {
      // Self-hosted fonts aren't on any public CDN: keep a local copy so frames render in the real typeface.
      const usedFamilies = new Set(dom.fonts.map((f) => f.family.replace(/["']/g, '').trim().toLowerCase()));
      const wanted = dom.fontFaceSrcs
        .filter((f) => usedFamilies.has(f.family.toLowerCase()) || /display|head|title/i.test(f.family))
        .slice(0, 10);
      await Promise.all(
        wanted.map(async (f) => {
          try {
            const r = await context.request.get(f.url, { headers: { Referer: url }, timeout: 8000 });
            if (!r.ok()) return;
            const body = await r.body();
            if (body.length > 900_000) return;
            const ext = (f.url.match(/\.(woff2|woff|otf|ttf)(?:[?#]|$)/i)?.[1] ?? 'woff2').toLowerCase();
            fontFiles.push({ family: f.family, weight: f.weight, style: f.style, ext, body });
          } catch {
            // a font we can't fetch just falls back
          }
        }),
      );
    }
    await context.close();
    return { dom, pixelColors, heroBuf, fontFiles, bands };
  });

  const cleanTitle = result.dom.title.split(/[|\-–—]/)[0].trim().slice(0, 28) || result.dom.hostname;
  const slug = slugify(result.dom.hostname);

  let heroImage: string | undefined;
  if (workspaceDir) {
    const assetsDir = path.join(workspaceDir, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });
    const filename = `taste-${slug}-hero.png`;
    await fs.writeFile(path.join(assetsDir, filename), result.heroBuf);
    heroImage = `/api/assets/${filename}`;
  }

  let fontFaceCss: string | undefined;
  if (workspaceDir && result.fontFiles.length) {
    const assetsDir = path.join(workspaceDir, 'assets');
    const rules: string[] = [];
    for (const f of result.fontFiles) {
      const name = `taste-${slug}-font-${slugify(f.family)}-${slugify(f.weight)}-${slugify(f.style)}.${f.ext}`;
      await fs.writeFile(path.join(assetsDir, name), f.body);
      const fmt = f.ext === 'woff2' ? 'woff2' : f.ext === 'woff' ? 'woff' : f.ext === 'otf' ? 'opentype' : 'truetype';
      rules.push(
        `@font-face{font-family:"${f.family.replace(/"/g, '')}";src:url(/api/assets/${name}) format("${fmt}");font-weight:${f.weight || '400'};font-style:${f.style || 'normal'};font-display:swap}`,
      );
    }
    fontFaceCss = Array.from(new Set(rules)).join('\n');
  }

  const colors = classifyPalette([...result.dom.colors, ...result.pixelColors]);
  // A light band covering a good part of the page is the real surface (e.g. beige body under a red hero).
  const groundHex = colors.find((c) => c.role === 'ground')?.hex;
  const bandCover = new Map<string, number>();
  for (const b of result.bands) bandCover.set(b.hex, (bandCover.get(b.hex) ?? 0) + (b.to - b.from));
  const surfaceBand = Array.from(bandCover.entries())
    .filter(([hex, cover]) => cover >= 12 && hexLuminance(hex) > 0.55 && (!groundHex || colorDistance(hex, groundHex) > 60))
    .sort((a, b) => b[1] - a[1])[0]?.[0];
  if (surfaceBand) {
    const near = colors.find((c) => colorDistance(c.hex, surfaceBand) < 24);
    for (const c of colors) if (c.role === 'surface') c.role = 'other';
    if (near) near.role = 'surface';
    else colors.splice(1, 0, { hex: surfaceBand, role: 'surface', share: Math.round(bandCover.get(surfaceBand) ?? 0), usage: 'Section band' });
  }

  // Combine measured DOM fonts + @font-face / document.fonts + quoted font CSS vars (e.g. --sharpie: "Sharpie")
  const combinedFonts = new Map<string, { weights: Set<number>; source: string }>();
  for (const f of result.dom.fonts) {
    const clean = f.family.replace(/["']/g, '').trim();
    if (!clean) continue;
    combinedFonts.set(clean, { weights: new Set(f.weights), source: 'computed' });
  }
  for (const ff of result.dom.fontFaces) {
    const clean = ff.family.replace(/["']/g, '').trim();
    if (!clean || clean.toLowerCase().includes('icon') || clean.toLowerCase().includes('awesome')) continue;
    const entry = combinedFonts.get(clean) ?? { weights: new Set<number>(), source: '@font-face' };
    for (const w of ff.weight.split(',')) {
      const n = parseInt(w, 10);
      if (!Number.isNaN(n)) entry.weights.add(n);
    }
    combinedFonts.set(clean, entry);
  }
  for (const [k, v] of Object.entries(result.dom.cssVars)) {
    if (/^(font|body|bold|black|medium|regular|heading|display|mono|sharpie|serif|sans)/i.test(k.replace(/^--/, ''))) {
      const unquoted = v.split(',')[0].replace(/["']/g, '').trim();
      if (unquoted && unquoted.length >= 2 && unquoted.length <= 36 && !/^(#|rgb|hsl|\d|var\()/.test(unquoted)) {
        const entry = combinedFonts.get(unquoted) ?? { weights: new Set<number>([400]), source: k };
        if (entry.source === 'computed') entry.source = k;
        combinedFonts.set(unquoted, entry);
      }
    }
  }

  const fonts: TasteFont[] =
    combinedFonts.size > 0
      ? Array.from(combinedFonts.entries())
          .sort((a, b) => (a[1].source.startsWith('--') ? 0 : 1) - (b[1].source.startsWith('--') ? 0 : 1))
          .slice(0, 8)
          .map(([family, info], i) => {
            const { display, swap } = cleanFontName(family);
            const weights = Array.from(info.weights).sort((a, b) => a - b);
            const baseRole = info.source.startsWith('--') ? info.source : i === 0 ? 'Primary' : 'Secondary';
            return {
              family: display,
              weights: weights.length ? weights : [400],
              role: swap && swap !== display ? `${baseRole} · swap: ${swap}` : baseRole,
            };
          })
      : [{ family: 'Inter', weights: [400, 500, 600], role: 'Primary' }];

  const roleNames = ['Display', 'Heading 1', 'Heading 2', 'Subtitle', 'Lead', 'Body', 'Caption'];
  // A family we copied locally keeps its real name; only unavailable ones get a public look-alike.
  const localFamilies = new Set(result.fontFiles.map((f) => f.family.toLowerCase()));
  const typeScale: TasteTypeStep[] = result.dom.typeScale.map((t, i) => {
    const { swap } = cleanFontName(t.fontFamily);
    return {
      role: roleNames[i] ?? 'Text',
      fontFamily: localFamilies.has(t.fontFamily.toLowerCase()) ? t.fontFamily : (swap ?? t.fontFamily),
      fontSize: t.fontSize,
      lineHeight: t.lineHeight,
      fontWeight: t.fontWeight,
      letterSpacing: t.letterSpacing,
      ...(t.textTransform ? { textTransform: t.textTransform } : {}),
      sample: t.sample,
    };
  });

  const base = {
    id: crypto.randomBytes(4).toString('hex'),
    source: url,
    kind: 'url' as const,
    title: cleanTitle,
    slug,
    extractedAt: Date.now(),
    heroImage,
    colors,
    gradients: result.dom.gradients,
    cssVars: result.dom.cssVars,
    fontLinks: result.dom.fontLinks,
    ...(fontFaceCss ? { fontFaceCss } : {}),
    ...(result.bands.length > 1 ? { bands: result.bands } : {}),
    ...(result.dom.heroBlocks.length ? { hero: result.dom.heroBlocks } : {}),
    fonts,
    typeScale,
    elements: result.dom.elements,
    radii: result.dom.radii,
    shadows: result.dom.shadows,
    borders: result.dom.borders,
    transitions: result.dom.transitions,
  };

  return { ...base, ...summarizeRules(base) };
}

export function buildTasteFromImage(input: {
  title: string;
  colors: { hex: string; share: number }[];
}): TasteDigest {
  const cleanTitle = input.title.replace(/\.[^.]+$/, '').slice(0, 28) || 'Image Reference';
  const colors = classifyPalette(
    input.colors.map((c, i) => ({
      hex: c.hex,
      share: c.share,
      usage: i === 0 ? 'Dominant field' : i === 1 ? 'Secondary field' : 'Sampled tone',
    })),
  );

  const base = {
    id: crypto.randomBytes(4).toString('hex'),
    source: input.title,
    kind: 'image' as const,
    title: cleanTitle,
    slug: slugify(cleanTitle),
    extractedAt: Date.now(),
    colors,
    gradients: [],
    fonts: [{ family: 'Inter', weights: [400, 500, 600], role: 'Suggested pair' }],
    typeScale: [
      { role: 'Display', fontFamily: 'Inter', fontSize: 44, lineHeight: 48, fontWeight: 600, letterSpacing: '-0.03em', sample: cleanTitle },
      { role: 'Heading', fontFamily: 'Inter', fontSize: 22, lineHeight: 28, fontWeight: 500, letterSpacing: '-0.015em', sample: 'Extracted visual proportions' },
      { role: 'Body', fontFamily: 'Inter', fontSize: 15, lineHeight: 24, fontWeight: 400, letterSpacing: '0em', sample: 'Sampled palette applied to editorial copy.' },
      { role: 'Caption', fontFamily: 'Inter', fontSize: 12, lineHeight: 16, fontWeight: 500, letterSpacing: '0.02em', sample: 'IMAGE REFERENCE · SWATCH SPEC' },
    ],
    elements: [],
    radii: ['6px', '12px', '9999px'],
    shadows: [],
    borders: [],
    transitions: ['180ms cubic-bezier(0.22, 1, 0.36, 1)'],
  };

  return { ...base, ...summarizeRules(base) };
}

export function generateTasteTokensCss(digest: TasteDigest): string {
  const pick = (role: TasteColor['role'], fallback: string) =>
    digest.colors.find((c) => c.role === role)?.hex ?? fallback;

  const ground = pick('ground', '#ffffff');
  const isDark = hexLuminance(ground) < 0.25;
  const surface = pick('surface', isDark ? '#18181b' : '#f5f4f0');
  const ink = pick('ink', isDark ? '#f4f4f2' : '#161614');
  const inkSoft = pick('ink-soft', isDark ? '#a1a1aa' : '#66655e');
  const accent = pick('accent', '#3b82f6');
  const sans = digest.fonts[0]?.family ?? 'Inter';
  const radius = digest.radii[0] ?? '8px';
  const ease = digest.transitions[0] ?? '180ms cubic-bezier(0.22, 1, 0.36, 1)';

  const extraVars = digest.cssVars
    ? Object.entries(digest.cssVars)
        .filter(([, v]) => /^(#|rgb|hsl|oklch)/i.test(v))
        .slice(0, 14)
        .map(([k, v]) => `  ${k}: ${v};`)
        .join('\n')
    : '';

  return `/* Taste tokens extracted from ${digest.source} */
:root {
  --taste-ground: ${ground};
  --taste-surface: ${surface};
  --taste-ink: ${ink};
  --taste-ink-soft: ${inkSoft};
  --taste-line: ${isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.09)'};
  --taste-accent: ${accent};
  --taste-sans: "${sans}", "Inter", -apple-system, BlinkMacSystemFont, sans-serif;
  --taste-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
  --taste-radius: ${radius};
  --taste-ease: ${ease};${extraVars ? `\n\n  /* Source CSS variables */\n${extraVars}` : ''}
}
`;
}

export function generateDesignMd(digest: TasteDigest): string {
  const rulesBlock = digest.rules.map((r) => `- ${r}`).join('\n');
  const avoidBlock = digest.avoid.map((a) => `- ${a}`).join('\n');
  const paletteBlock = digest.colors.map((c) => `| \`${c.hex}\` | ${c.role} | ${c.share}% | ${c.usage} |`).join('\n');
  const fontsBlock = digest.fonts.map((f) => `- **${f.family}** (${f.role}) — weights: ${f.weights.join(', ')}`).join('\n');

  const varsBlock =
    digest.cssVars && Object.keys(digest.cssVars).length > 0
      ? `\n\n## CSS Variables (from :root / body)\n\`\`\`css\n${Object.entries(digest.cssVars)
          .map(([k, v]) => `${k}: ${v};`)
          .join('\n')}\n\`\`\``
      : '';

  return `# DESIGN.md — ${digest.title}

> Extracted from ${digest.source} on ${new Date(digest.extractedAt).toISOString().slice(0, 10)}

## Feels
${digest.feels}

## Rules
${rulesBlock}

## Avoid
${avoidBlock}

## Palette
| Hex | Role | Share | Usage |
| --- | --- | ---: | --- |
${paletteBlock}

## Typography
${fontsBlock}

## Radii & Depth
- **Radii:** ${digest.radii.join(', ') || 'none detected'}
- **Borders:** ${digest.borders.join(', ') || 'none detected'}
- **Shadows:** ${digest.shadows.length > 0 ? digest.shadows[0] : 'none detected'}
- **Motion:** ${digest.transitions.join(', ') || 'none detected'}${varsBlock}
`;
}

export function buildTasteFrames(digest: TasteDigest): {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  background: string;
  html: string;
}[] {
  const ground = digest.colors.find((c) => c.role === 'ground')?.hex ?? '#ffffff';
  const isDark = hexLuminance(ground) < 0.25;
  const ink = isDark ? '#f4f4f2' : '#161614';
  const muted = isDark ? '#a1a1aa' : '#66655e';
  const line = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.09)';
  const cardBg = isDark ? '#141413' : '#ffffff';

  const FONTSHARE_FAMILIES = new Set([
    'sharpie', 'satoshi', 'clash display', 'cabinet grotesk', 'general sans',
    'switzer', 'ranade', 'zodiak', 'sentient', 'boska', 'erode', 'supreme',
  ]);
  const externalLinks = (digest.fontLinks ?? []).map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`);
  const fontshareNeeded = digest.fonts
    .map((f) => f.family)
    .filter((f) => FONTSHARE_FAMILIES.has(f.toLowerCase()))
    .map((f) => `f[]=${encodeURIComponent(f.toLowerCase().replace(/\s+/g, '-'))}@400,500,700`);
  if (fontshareNeeded.length > 0) {
    externalLinks.push(`<link rel="stylesheet" href="https://api.fontshare.com/v2/css?${fontshareNeeded.join('&')}&display=swap" />`);
  }
  const gfonts = digest.fonts
    .map((f) => {
      const m = f.role.match(/swap:\s*([^·]+)/);
      return m ? m[1].trim() : f.family;
    })
    .filter((f) => !['Inter', 'JetBrains Mono', 'Arial', 'sans-serif', 'serif', 'monospace', 'Body', 'Medium', 'Regular', 'Bold', 'Black', 'Sharpie'].includes(f))
    .slice(0, 3)
    .map((f) => `family=${encodeURIComponent(f)}:wght@400;500;600;700`)
    .join('&');
  if (gfonts) {
    externalLinks.push(`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${gfonts}&display=swap" />`);
  }
  const fontLink = externalLinks.join("\n") + (digest.fontFaceCss ? `<style>${digest.fontFaceCss}</style>` : "");

  const baseCss = `
    .card { min-height: 100vh; padding: 28px; background: ${cardBg}; color: ${ink}; font-family: "Inter", sans-serif; }
    .kicker { font-family: "JetBrains Mono", monospace; font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: ${muted}; margin-bottom: 18px; display: flex; justify-content: space-between; }
  `;

  const frames: { name: string; x: number; y: number; width: number; height: number; background: string; html: string }[] = [];

  // 1. Palette
  const strip = digest.colors.map((c) => `<div style="flex:${c.share};background:${c.hex};height:100%;"></div>`).join('');
  const swatches = digest.colors
    .map(
      (c) => `
      <div style="display:flex;align-items:center;gap:12px;padding:9px 0;border-bottom:1px solid ${line};">
        <div style="width:30px;height:30px;border-radius:8px;background:${c.hex};border:1px solid ${line};flex-shrink:0;"></div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:12px;font-weight:600;text-transform:capitalize;">${escapeHtml(c.role)}</div>
          <div style="font-size:11px;color:${muted};">${escapeHtml(c.usage)}</div>
        </div>
        <div style="text-align:right;font-family:'JetBrains Mono',monospace;font-size:11px;">
          <div>${c.hex}</div>
          <div style="color:${muted};">${c.share}%</div>
        </div>
      </div>`,
    )
    .join('');
  const gradBlock =
    digest.gradients.length > 0
      ? `<div style="margin-top:16px;"><div class="kicker" style="margin-bottom:8px;"><span>Gradients</span></div><div style="display:flex;gap:8px;">${digest.gradients
          .slice(0, 3)
          .map((g) => `<div style="flex:1;height:40px;border-radius:10px;background:${escapeHtml(g)};border:1px solid ${line};"></div>`)
          .join('')}</div></div>`
      : '';
  const paletteH = 190 + digest.colors.length * 49 + (digest.gradients.length > 0 ? 78 : 0);

  frames.push({
    name: `Palette · ${digest.title}`,
    x: 60,
    y: 60,
    width: 390,
    height: paletteH,
    background: cardBg,
    html: `<style>${baseCss}</style><div class="card"><div class="kicker"><span>Palette</span><span>${escapeHtml(digest.title)}</span></div><div style="display:flex;height:72px;border-radius:12px;overflow:hidden;border:1px solid ${line};margin-bottom:16px;">${strip}</div>${swatches}${gradBlock}</div>`,
  });

  // 2. Fonts
  const fontBlocks = digest.fonts
    .slice(0, 8)
    .map(
      (f) => `
      <div style="padding:16px 0;border-bottom:1px solid ${line};">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:8px;">
          <span style="font-size:14px;font-weight:600;">${escapeHtml(f.family)}</span>
          <span style="font-family:'JetBrains Mono',monospace;font-size:10px;color:${muted};text-align:right;">${escapeHtml(f.role)}</span>
        </div>
        <div style="font-family:'${escapeHtml(f.family)}','Inter',sans-serif;font-size:48px;font-weight:${f.weights[f.weights.length - 1] ?? 600};line-height:1;letter-spacing:-0.03em;margin-bottom:8px;">Aa</div>
        <div style="font-family:'${escapeHtml(f.family)}','Inter',sans-serif;font-size:12px;color:${muted};line-height:1.5;">
          ABCDEFGHIJKLMNOPQRSTUVWXYZ · 0123456789
        </div>
        <div style="margin-top:6px;font-family:'JetBrains Mono',monospace;font-size:10px;color:${muted};">Weights: ${f.weights.join(' · ')}</div>
      </div>`,
    )
    .join('');
  const fontsH = 100 + Math.min(8, digest.fonts.length) * 158;

  frames.push({
    name: `Fonts · ${digest.title}`,
    x: 490,
    y: 60,
    width: 410,
    height: fontsH,
    background: cardBg,
    html: `${fontLink}<style>${baseCss}</style><div class="card"><div class="kicker"><span>Fonts</span><span>${digest.fonts.length} ${digest.fonts.length === 1 ? 'family' : 'families'}</span></div>${fontBlocks}</div>`,
  });

  // 3. Type scale
  const scaleRows = digest.typeScale
    .map((t) => {
      const clampedSize = Math.min(52, t.fontSize);
      return `
      <div style="padding:14px 0;border-bottom:1px solid ${line};">
        <div style="font-family:'JetBrains Mono',monospace;font-size:10px;color:${muted};margin-bottom:6px;">
          ${escapeHtml(t.role)} · ${t.fontWeight} · ${t.fontSize}/${t.lineHeight}px · ${escapeHtml(t.letterSpacing)}${t.textTransform ? ` · ${escapeHtml(t.textTransform)}` : ''}
        </div>
        <div style="font-family:'${escapeHtml(t.fontFamily)}','Inter',sans-serif;font-size:${clampedSize}px;${t.textTransform ? `text-transform:${escapeHtml(t.textTransform)};` : ''}line-height:${Math.min(1.45, t.lineHeight / Math.max(t.fontSize, 1)).toFixed(2)};font-weight:${t.fontWeight};letter-spacing:${escapeHtml(t.letterSpacing)};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          ${escapeHtml(t.sample)}
        </div>
      </div>`;
    })
    .join('');
  const scaleH = 120 + digest.typeScale.reduce((sum, t) => sum + Math.min(52, t.fontSize) * 1.25 + 52, 0);

  frames.push({
    name: `Type scale · ${digest.title}`,
    x: 940,
    y: 60,
    width: 540,
    height: Math.round(scaleH),
    background: cardBg,
    html: `${fontLink}<style>${baseCss}</style><div class="card"><div class="kicker"><span>Type Scale</span><span>Measured</span></div>${scaleRows}</div>`,
  });

  // Row 2
  const row2Y = Math.max(paletteH, fontsH, Math.round(scaleH)) + 110;
  let cursorX = 60;

  // 4. Reference hero screenshot (if available)
  if (digest.heroImage) {
    frames.push({
      name: `Reference · ${digest.title}`,
      x: cursorX,
      y: row2Y,
      width: 640,
      height: 400,
      background: cardBg,
      html: `<style>html,body{margin:0;padding:0;overflow:hidden;background:${cardBg};}img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block;}</style><img src="${escapeHtml(digest.heroImage)}" alt="${escapeHtml(digest.title)}" />`,
    });
    cursorX += 680;
  }

  // 5. Real measured interactive elements (buttons, pills, links)
  if (digest.elements.length > 0) {
    const elChips = digest.elements
      .map(
        (el) => `
        <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;">
          <span style="display:inline-flex;align-items:center;justify-content:center;background:${escapeHtml(el.background)};color:${escapeHtml(el.color)};border:${escapeHtml(el.border)};border-radius:${escapeHtml(el.borderRadius)};padding:${escapeHtml(el.padding)};font-size:${escapeHtml(el.fontSize)};font-weight:${escapeHtml(el.fontWeight)};white-space:nowrap;font-family:'${escapeHtml(digest.fonts[0]?.family ?? 'Inter')}','Inter',sans-serif;">
            ${escapeHtml(el.label)}
          </span>
          <span style="font-family:'JetBrains Mono',monospace;font-size:9px;color:${muted};">${el.kind} · r:${escapeHtml(el.borderRadius)}</span>
        </div>`,
      )
      .join('');
    frames.push({
      name: `Elements · ${digest.title}`,
      x: cursorX,
      y: row2Y,
      width: 440,
      height: 360,
      background: cardBg,
      html: `${fontLink}<style>${baseCss}</style><div class="card"><div class="kicker"><span>Elements</span><span>Measured controls</span></div><div style="display:flex;flex-wrap:wrap;gap:18px;align-items:center;">${elChips}</div></div>`,
    });
    cursorX += 480;
  }

  // 6. Surfaces & Rules
  const radiiTiles = (digest.radii.length ? digest.radii : ['0px', '8px', '9999px'])
    .slice(0, 4)
    .map(
      (r) => `<div style="flex:1;height:54px;border-radius:${r};border:1px solid ${line};display:grid;place-items:center;font-family:'JetBrains Mono',monospace;font-size:11px;color:${muted};">${escapeHtml(r)}</div>`,
    )
    .join('');
  const ruleItems = digest.rules.map((r) => `<li style="margin:0 0 9px;font-size:13px;line-height:1.5;">${escapeHtml(r)}</li>`).join('');
  const rulesH = 220 + digest.rules.length * 36;

  frames.push({
    name: `Rules · ${digest.title}`,
    x: cursorX,
    y: row2Y,
    width: 480,
    height: Math.max(360, rulesH),
    background: cardBg,
    html: `<style>${baseCss}</style><div class="card"><div class="kicker"><span>Surfaces &amp; Rules</span><span>DESIGN.md</span></div><p style="margin:0 0 18px;font-size:14px;color:${muted};font-style:italic;">“${escapeHtml(digest.feels)}”</p><div style="display:flex;gap:10px;margin-bottom:22px;">${radiiTiles}</div><ul style="margin:0;padding-left:18px;">${ruleItems}</ul></div>`,
  });

  return frames;
}

/** Pull the HTML out of a raw model answer (tolerates fences, a JSON wrapper or intro text). */
function extractRawHtml(raw: string): string {
  let t = raw.trim().replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      const v = Object.values(j).find((x) => typeof x === 'string' && /<\w/.test(x));
      if (typeof v === 'string') t = v;
    } catch {
      // not JSON after all
    }
  }
  const first = t.search(/<(style|div|section|main|link|header|svg)\b/i);
  return first > 0 ? t.slice(first) : t;
}

/**
 * Signature (the site's hero moment) and Application (a component the site doesn't have), drafted as two parallel
 * raw-HTML requests with thinking off so each streams into its own frame. The extracted @font-face rules are
 * prepended locally, so the real typefaces render without the model spending tokens on them.
 */
export async function synthesizeTastePieces(
  workspaceDir: string,
  digest: TasteDigest,
  stream?: { onSignature?: (html: string) => void; onApplication?: (html: string) => void },
): Promise<{ signatureHtml: string; applicationHtml: string }> {
  const brief = {
    title: digest.title,
    source: digest.source,
    feels: digest.feels,
    colors: digest.colors.map((c) => `${c.hex} (${c.role}, ${c.share}%)`),
    gradients: digest.gradients.slice(0, 3),
    fonts: digest.fonts.map((f) => `${f.family} ${f.weights.join('/')} (${f.role})`),
    cssVars: digest.cssVars,
    typeScale: digest.typeScale.slice(0, 6),
    bands: digest.bands,
    elements: digest.elements.slice(0, 6),
    radii: digest.radii,
    borders: digest.borders,
    rules: digest.rules,
  };
  const shared = `You are a world-class design engineer turning a website's measured taste into real code.
Answer with raw HTML only: one <style> block, then the markup. No JSON, no markdown fences, no prose.
Use the site's own font-family names exactly as listed (their @font-face rules are added for you; do not write @font-face or <link> tags).
Typefaces: a family whose role or CSS var mentions "display" is the headline face; use it big, at the site's own scale and case. Match colors, radii, borders and spacing to the digest. Original placeholder copy only.

TASTE DIGEST:
${JSON.stringify(brief)}`;
  const fonts = digest.fontFaceCss ? `<style>${digest.fontFaceCss}</style>` : '';
  // Concrete scale and structure the model would otherwise flatten: the site's display size mapped to a 760px frame,
  // and the color bands the top of the page is built from.
  const display = digest.typeScale[0];
  const sigHints = [
    display && display.fontSize >= 64
      ? `The site's display is "${display.fontFamily}" ${display.fontWeight}${display.textTransform ? ` ${display.textTransform}` : ''} at ${display.fontSize}px on a 1440px page (line-height ${display.lineHeight}px): in this 760px frame use about ${Math.round((display.fontSize * 760) / 1440)}px with the same line-height ratio, set tight; it may run past the frame edge or across a band edge like the original.`
      : '',
    digest.bands && digest.bands.length > 1
      ? `The page is color-blocked into full-width bands, top to bottom: ${digest.bands.map((b) => `${b.hex} ${b.from}-${b.to}%`).join(', ')}. The hero sits on the FIRST band (${digest.bands[0].hex}); the only other band that may show is the next one, ${digest.bands[1].hex}, starting near the very bottom. Use no other band colors.`
      : '',
    digest.hero?.length
      ? `The site's first screen (1440x900), text blocks top to bottom. Recreate this composition scaled by ${(760 / 1440).toFixed(3)} (same relative positions, sizes, colors and case; small UI text never below 10px), with placeholder copy of similar length:\n${digest.hero
          .map(
            (h) =>
              `- "${h.text}" ${h.fontFamily} ${h.fontSize}px${h.textTransform ? ` ${h.textTransform}` : ''} ${h.color} at x${h.x} y${h.y} w${h.w}`,
          )
          .join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  const piece = async (task: string, onHtml?: (html: string) => void) => {
    const raw = await runRawPrompt(
      workspaceDir,
      shared,
      task,
      onHtml ? (p) => p.phase === 'writing' && onHtml(fonts + extractRawHtml(p.text)) : undefined,
      undefined,
      'off',
    );
    return fonts + extractRawHtml(raw);
  };
  const [signatureHtml, applicationHtml] = await Promise.all([
    piece(
      `TASK: rebuild the site's iconic hero / signature moment at 760x460: its real ground and band colors, headline typography at the site's real scale, and real button and link styles. Draw gradients or SVG instead of grey boxes; only add gradients if the digest has them.\n${sigHints}`,
      stream?.onSignature,
    ).catch(() => '<div style="padding:32px;">Signature unavailable</div>'),
    piece(
      'TASK: apply the EXACT same taste (ground, surface, ink, accent, radii, hairlines, font weights) to a brand-new Settings Card or Empty State component at 480x400 that the site does not have.',
      stream?.onApplication,
    ).catch(() => '<div style="padding:32px;">Application unavailable</div>'),
  ]);
  return { signatureHtml, applicationHtml };
}
