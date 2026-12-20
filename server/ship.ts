import fs from 'node:fs/promises';
import path from 'node:path';
import type { Frame } from '../shared/types.js';

/**
 * Ship: turn frames into code you can drop into a project.
 * - HTML: one standalone page per frame, sharing tokens.css; flow links (data-link) point at the other pages.
 * - React: one component per frame (.tsx) with its CSS in a <style>, plus tokens.css and an index.ts.
 * No HTML parser dependency: frames are plain authored HTML, so a small tolerant tokenizer is enough.
 */

export type ShipFormat = 'html' | 'react';

const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
]);

const ATTR_RENAME: Record<string, string> = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  maxlength: 'maxLength',
  minlength: 'minLength',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  autocomplete: 'autoComplete',
  autofocus: 'autoFocus',
  srcset: 'srcSet',
  crossorigin: 'crossOrigin',
  contenteditable: 'contentEditable',
  spellcheck: 'spellCheck',
  enctype: 'encType',
  frameborder: 'frameBorder',
  allowfullscreen: 'allowFullScreen',
  playsinline: 'playsInline',
  'xlink:href': 'xlinkHref',
  'xml:space': 'xmlSpace',
  value: 'defaultValue',
  checked: 'defaultChecked',
};

const BOOLEAN_ATTRS = new Set([
  'disabled', 'checked', 'selected', 'readonly', 'required', 'multiple', 'autofocus', 'hidden', 'open',
  'autoplay', 'muted', 'loop', 'controls', 'playsinline', 'novalidate', 'allowfullscreen', 'defer', 'async',
]);

export interface Token {
  type: 'open' | 'close' | 'text' | 'comment';
  tag?: string;
  attrs?: [string, string | null][];
  selfClosing?: boolean;
  text?: string;
}

/** Tolerant tokenizer: tags, attributes (quoted, unquoted, bare), text, comments; style/script kept raw. */
export function tokenize(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      out.push({ type: 'comment', text: html.slice(i + 4, end < 0 ? html.length : end) });
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i] === '<' && html[i + 1] === '/') {
      const end = html.indexOf('>', i);
      out.push({ type: 'close', tag: html.slice(i + 2, end < 0 ? html.length : end).trim().toLowerCase() });
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    if (html[i] === '<' && /[a-zA-Z!]/.test(html[i + 1] ?? '')) {
      if (html[i + 1] === '!') {
        // <!doctype …>
        const end = html.indexOf('>', i);
        i = end < 0 ? html.length : end + 1;
        continue;
      }
      let j = i + 1;
      while (j < html.length && /[\w:-]/.test(html[j])) j += 1;
      const rawTag = html.slice(i + 1, j);
      const tag = rawTag.toLowerCase();
      const attrs: [string, string | null][] = [];
      let selfClosing = false;
      while (j < html.length) {
        while (/\s/.test(html[j] ?? '')) j += 1;
        if (html[j] === '>') {
          j += 1;
          break;
        }
        if (html[j] === '/' && html[j + 1] === '>') {
          selfClosing = true;
          j += 2;
          break;
        }
        let k = j;
        while (k < html.length && !/[\s=>]/.test(html[k]) && !(html[k] === '/' && html[k + 1] === '>')) k += 1;
        const name = html.slice(j, k);
        j = k;
        while (/\s/.test(html[j] ?? '')) j += 1;
        let value: string | null = null;
        if (html[j] === '=') {
          j += 1;
          while (/\s/.test(html[j] ?? '')) j += 1;
          const q = html[j];
          if (q === '"' || q === "'") {
            const end = html.indexOf(q, j + 1);
            value = html.slice(j + 1, end < 0 ? html.length : end);
            j = end < 0 ? html.length : end + 1;
          } else {
            let e = j;
            while (e < html.length && !/[\s>]/.test(html[e])) e += 1;
            value = html.slice(j, e);
            j = e;
          }
        }
        if (name) attrs.push([name, value]);
        else j += 1;
      }
      // Keep the original case for SVG camelCase tags (viewBox lives on attrs; tags like linearGradient matter).
      out.push({ type: 'open', tag: /[A-Z]/.test(rawTag) ? rawTag : tag, attrs, selfClosing });
      i = j;
      if (tag === 'style' || tag === 'script' || tag === 'textarea') {
        const close = html.toLowerCase().indexOf(`</${tag}`, i);
        const end = close < 0 ? html.length : close;
        out.push({ type: 'text', text: html.slice(i, end) });
        i = end;
      }
      continue;
    }
    const next = html.indexOf('<', i + 1);
    const end = next < 0 ? html.length : next;
    out.push({ type: 'text', text: html.slice(i, end) });
    i = end;
  }
  return out;
}

function camel(name: string): string {
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

/** `color: red; --x: 1` → `{ color: 'red', '--x': '1' }` */
export function styleToObject(style: string): string {
  const parts: string[] = [];
  for (const decl of style.split(';')) {
    const idx = decl.indexOf(':');
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim();
    const value = decl.slice(idx + 1).trim();
    if (!prop) continue;
    const key = prop.startsWith('--') ? `'${prop}'` : /^-ms-/.test(prop) ? camel(prop.slice(1)) : camel(prop);
    parts.push(`${key}: ${JSON.stringify(value)}`);
  }
  return `{{ ${parts.join(', ')} }}`;
}

function jsxAttr(tag: string, name: string, value: string | null, linkTo: (id: string) => string | null): string | null {
  const lower = name.toLowerCase();
  if (/^on/.test(lower)) return null; // inline handlers don't survive the move to React
  if (lower === 'data-mid' || lower === 'data-name' || lower === 'contenteditable') return null;
  if (lower === 'data-link') {
    const href = value ? linkTo(value) : null;
    if (!href) return null;
    return tag === 'a' ? `href=${JSON.stringify(href)}` : `onClick={() => window.location.assign(${JSON.stringify(href)})}`;
  }
  if (lower === 'style') return value ? `style=${styleToObject(value)}` : null;
  let jsxName = ATTR_RENAME[lower] ?? name;
  if (lower === 'value' && !['input', 'textarea', 'select'].includes(tag)) jsxName = 'value';
  if (lower === 'checked' && tag !== 'input') jsxName = 'checked';
  if (!lower.startsWith('data-') && !lower.startsWith('aria-') && lower.includes('-') && !ATTR_RENAME[lower]) {
    jsxName = camel(lower); // SVG: stroke-width → strokeWidth
  }
  if (value === null || (BOOLEAN_ATTRS.has(lower) && (value === '' || value.toLowerCase() === lower))) return jsxName;
  return `${jsxName}=${JSON.stringify(value)}`;
}

function escapeJsxText(text: string): string {
  return text.replace(/[{}]/g, (c) => `{'${c}'}`).replace(/>/g, '&gt;');
}

export interface JsxResult {
  jsx: string;
  css: string;
  stylesheets: string[];
}

/** Convert frame HTML to a JSX fragment body. Hidden layers (data-mache-hidden) and scripts are dropped. */
export function htmlToJsx(html: string, linkTo: (id: string) => string | null = () => null): JsxResult {
  const tokens = tokenize(html);
  const css: string[] = [];
  const stylesheets: string[] = [];
  const out: string[] = [];
  const stack: string[] = [];
  let skipDepth = 0; // inside a hidden element or <script>
  for (let t = 0; t < tokens.length; t += 1) {
    const tok = tokens[t];
    if (tok.type === 'comment') continue;
    if (tok.type === 'open') {
      const tag = tok.tag!;
      const lower = tag.toLowerCase();
      const attrs = tok.attrs ?? [];
      const hidden = attrs.some(([n]) => n.toLowerCase() === 'data-mache-hidden');
      if (lower === 'style') {
        const text = tokens[t + 1]?.type === 'text' ? tokens[t + 1].text ?? '' : '';
        if (!skipDepth) css.push(text.trim());
        t += 1;
        continue;
      }
      if (lower === 'link') {
        const rel = attrs.find(([n]) => n.toLowerCase() === 'rel')?.[1];
        const href = attrs.find(([n]) => n.toLowerCase() === 'href')?.[1];
        if (rel === 'stylesheet' && href && !skipDepth) stylesheets.push(href);
        continue;
      }
      if (lower === 'script' || lower === 'meta' || lower === 'title') {
        if (lower === 'script' || lower === 'title') t += tokens[t + 1]?.type === 'text' ? 1 : 0;
        continue;
      }
      const isVoid = VOID.has(lower) || tok.selfClosing;
      if (skipDepth || hidden) {
        if (!isVoid) {
          skipDepth += 1;
          stack.push(tag);
        }
        continue;
      }
      const jsxAttrs = attrs.map(([n, v]) => jsxAttr(lower, n, v, linkTo)).filter((a): a is string => a !== null);
      if (lower === 'textarea') {
        const text = tokens[t + 1]?.type === 'text' ? tokens[t + 1].text ?? '' : '';
        if (text) jsxAttrs.push(`defaultValue=${JSON.stringify(text)}`);
        t += text || tokens[t + 1]?.type === 'text' ? 1 : 0;
        out.push(`<textarea${jsxAttrs.length ? ' ' + jsxAttrs.join(' ') : ''} />`);
        if (tokens[t + 1]?.type === 'close' && tokens[t + 1].tag === 'textarea') t += 1;
        continue;
      }
      out.push(`<${tag}${jsxAttrs.length ? ' ' + jsxAttrs.join(' ') : ''}${isVoid ? ' />' : '>'}`);
      if (!isVoid) stack.push(tag);
      continue;
    }
    if (tok.type === 'close') {
      const tag = tok.tag!;
      if (VOID.has(tag) || tag === 'style' || tag === 'script' || tag === 'link' || tag === 'title') continue;
      // Close up to the matching open tag (tolerates missing closers in authored HTML).
      const idx = stack.map((s) => s.toLowerCase()).lastIndexOf(tag);
      if (idx < 0) continue;
      while (stack.length > idx) {
        const open = stack.pop()!;
        if (skipDepth > 0) skipDepth -= 1;
        else out.push(`</${open}>`);
      }
      continue;
    }
    if (!skipDepth && tok.text) out.push(escapeJsxText(tok.text));
  }
  while (stack.length) {
    const open = stack.pop()!;
    if (skipDepth > 0) skipDepth -= 1;
    else out.push(`</${open}>`);
  }
  return { jsx: out.join('').trim(), css: css.filter(Boolean).join('\n\n'), stylesheets };
}

export function componentName(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const pascal = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'Screen';
  return /^[0-9]/.test(pascal) ? `Screen${pascal}` : pascal;
}

export function fileSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'screen'
  );
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((l) => (l.trim() ? pad + l : l))
    .join('\n');
}

/** A React component (.tsx) for one frame. */
export function frameToReact(
  frame: Pick<Frame, 'name' | 'html' | 'background'>,
  opts: {
    linkTo?: (id: string) => string | null;
    tokensImport?: string | null;
    assetPrefix?: string;
    name?: string;
  } = {},
): string {
  const html = opts.assetPrefix ? frame.html.replace(/\/api\/assets\//g, opts.assetPrefix) : frame.html;
  const { jsx, css, stylesheets } = htmlToJsx(html, opts.linkTo);
  const name = opts.name ?? componentName(frame.name);
  const bg = frame.background && frame.background.toLowerCase() !== '#ffffff' ? frame.background : null;
  const fullCss = css;
  const body = bg ? `<div style={{ background: ${JSON.stringify(bg)}, minHeight: '100%' }}>\n${indent(jsx, 2)}\n</div>` : jsx;
  const lines = [
    `// ${frame.name}: exported from Mâché`,
    opts.tokensImport ? `import '${opts.tokensImport}';` : '',
    '',
    fullCss ? `const css = ${JSON.stringify(fullCss)};` : '',
    '',
    `export default function ${name}() {`,
    '  return (',
    '    <>',
    ...stylesheets.map((href) => `      <link rel="stylesheet" href=${JSON.stringify(href)} />`),
    fullCss ? '      <style>{css}</style>' : '',
    indent(body, 6),
    '    </>',
    '  );',
    '}',
    '',
  ];
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

/** A standalone HTML page that links a shared tokens.css (used by the site export). */
export function frameToHtmlPage(
  frame: Pick<Frame, 'name' | 'html' | 'background'>,
  opts: { linkTo?: (id: string) => string | null; assetPrefix?: string } = {},
): string {
  let html = opts.assetPrefix ? frame.html.replace(/\/api\/assets\//g, opts.assetPrefix) : frame.html;
  // Flow links: anchors get an href, other elements navigate on click.
  html = html.replace(/<([a-zA-Z][\w-]*)([^>]*?)\sdata-link="([^"]+)"([^>]*)>/g, (m, tag: string, a: string, id: string, b: string) => {
    const href = opts.linkTo?.(id);
    if (!href) return m;
    if (tag.toLowerCase() === 'a') return `<a${a} href="${href}"${b}>`;
    return `<${tag}${a} onclick="location.href='${href}'" style="cursor:pointer"${b}>`;
  });
  const title = frame.name.replace(/[<>&"]/g, '');
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <link rel="stylesheet" href="tokens.css" />
    <style>
      html, body { margin: 0; padding: 0; background: ${frame.background ?? '#ffffff'}; }
      [data-mache-hidden] { display: none !important; }
    </style>
  </head>
  <body>
${html}
  </body>
</html>
`;
}

export interface ShipResult {
  dir: string;
  files: string[];
}

/** Write frames to `dir` as a static site or as React components. Overwrites files with the same names only. */
export async function shipFrames(input: {
  frames: Frame[];
  format: ShipFormat;
  dir: string;
  tokens: string;
  assetsDir: string;
}): Promise<ShipResult> {
  const dir = path.resolve(input.dir);
  await fs.mkdir(dir, { recursive: true });
  const files: string[] = [];
  const write = async (rel: string, content: string | Buffer) => {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
    files.push(rel);
  };

  // Stable, unique file names per frame.
  const used = new Set<string>();
  const slugs = new Map<string, string>();
  for (const [i, f] of input.frames.entries()) {
    let base = input.format === 'html' && i === 0 ? 'index' : fileSlug(f.name);
    if (input.format === 'react') base = componentName(f.name);
    let s = base;
    for (let n = 2; used.has(s.toLowerCase()); n += 1) s = `${base}${input.format === 'react' ? n : `-${n}`}`;
    used.add(s.toLowerCase());
    slugs.set(f.id, s);
  }
  const linkTo = (id: string) => {
    const s = slugs.get(id);
    if (!s) return null;
    return input.format === 'html' ? `${s}.html` : s === componentName(input.frames[0].name) ? '/' : `/${fileSlug(s)}`;
  };

  await write('tokens.css', input.tokens);

  // Copy referenced uploaded images.
  const assetRefs = new Set<string>();
  for (const f of input.frames) {
    for (const m of f.html.matchAll(/\/api\/assets\/([\w.-]+)/g)) assetRefs.add(m[1]);
  }
  for (const name of assetRefs) {
    try {
      await write(`assets/${name}`, await fs.readFile(path.join(input.assetsDir, path.basename(name))));
    } catch {
      // missing asset: leave the reference as is
    }
  }

  if (input.format === 'html') {
    for (const f of input.frames) {
      await write(`${slugs.get(f.id)}.html`, frameToHtmlPage(f, { linkTo, assetPrefix: 'assets/' }));
    }
  } else {
    const exports: string[] = [];
    for (const f of input.frames) {
      const name = slugs.get(f.id)!;
      await write(
        `${name}.tsx`,
        frameToReact(f, { linkTo, tokensImport: './tokens.css', assetPrefix: '/assets/', name }),
      );
      exports.push(`export { default as ${name} } from './${name}';`);
    }
    await write('index.ts', exports.join('\n') + '\n');
  }
  return { dir, files };
}
