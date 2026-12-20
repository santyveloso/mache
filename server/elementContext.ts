import { extractFrameFacts } from './pageContext.js';
import { locateTarget } from './scopeGuard.js';

/**
 * Compact, design-preserving context for selected-element AI edits.
 *
 * When a user selects a single element inside a large frame, sending the entire frame HTML adds
 * thousands of tokens of unrelated sibling markup and CSS. Instead, this module slices:
 * - the verbatim target element HTML,
 * - its enclosing parent opening tag (layout context: flex/grid/container classes),
 * - verbatim CSS rules from `<style>` blocks that apply to the target, its descendants, its
 *   ancestors, or document-wide `:root` / `html` / `body` / `*` / `@font-face` / `@import` rules,
 * - font `<link>` tags,
 * - and a compact visual summary (palette, fonts, type scale, radii) of the full frame.
 *
 * Returns `null` (falling back to the full frame HTML) whenever the frame is already small,
 * the prompt asks for new frames or references other parts of the page, the target cannot be
 * uniquely located, or slicing would not meaningfully reduce prompt size.
 */

export interface ElementContextSlice {
  /** Verbatim CSS rules relevant to the target/ancestors/root, with `/* ... *\/` between skipped gaps. */
  css: string;
  /** Whether the source frame contains at least one `<style>` block (so `</style>` exists as a patch anchor). */
  hasStyleBlock: boolean;
  /** Opening tag of the immediate parent element (for flex/grid/container context), if found. */
  parentTag: string;
  /** Stylesheet / font `<link>` tags present in the frame. */
  fontLinks: string[];
  /** Compact summary of the frame's colors, fonts, font sizes, and border radii. */
  designSummary: string;
  /** Total character length of the sliced context block. */
  slicedChars: number;
}

const MIN_FRAME_CHARS_TO_SLICE = 2200;
const MAX_SLICE_RATIO = 0.72;

// Prompts that likely create new frames or compare/align against other sections of the frame.
const NEEDS_FULL_FRAME =
  /\b(cria|crie|criar|gera|gerar|create|generate|screens?|ecr[ãa]s?|telas?|pages?|p[áa]ginas?|variant\w*|vers(?:ões|ao|ão|ions?)|flows?|sibling|neighbor|above|below|acima|abaixo|match\s+the|same\s+as|like\s+the|igual\s+a|como\s+[oa]s?|all\s+(?:cards|buttons|items|links|sections)|todos\s+os|todas\s+as|whole\s+frame|entire\s+frame|whole\s+page|p[áa]gina\s+toda|ecr[ãa]\s+todo|rest\s+of|resto\s+d[ao]|(?:more|mais)\s+(?:\d+|outr[oa]s?|screens?|ecr[ãa]s?|telas?|pages?|p[áa]ginas?|frames?))\b/i;

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

interface TagTokens {
  classes: Set<string>;
  ids: Set<string>;
  tags: Set<string>;
  attrs: Set<string>;
}

function collectMarkupTokens(markup: string): TagTokens {
  const classes = new Set<string>();
  const ids = new Set<string>();
  const tags = new Set<string>();
  const attrs = new Set<string>();

  for (const m of markup.matchAll(/<([a-zA-Z][\w-]*)([^>]*)>/g)) {
    tags.add(m[1].toLowerCase());
    const attrStr = m[2];
    for (const c of attrStr.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      for (const name of (c[1] ?? c[2] ?? '').split(/\s+/)) {
        if (name) classes.add(name);
      }
    }
    for (const id of attrStr.matchAll(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const val = (id[1] ?? id[2] ?? '').trim();
      if (val) ids.add(val);
    }
    for (const a of attrStr.matchAll(/\b([a-zA-Z][\w:-]*)\s*(?:=|\s|$)/g)) {
      const name = a[1].toLowerCase();
      if (name !== 'class' && name !== 'id' && name !== 'style') attrs.add(name);
    }
  }
  return { classes, ids, tags, attrs };
}

/** Find enclosing ancestor opening tags (outermost -> innermost) around `targetStart`. */
function findAncestors(htmlBeforeTarget: string): { tag: string; openTag: string }[] {
  // Strip <style>, <script>, and HTML comments so tags inside them don't confuse the stack.
  const cleaned = htmlBeforeTarget
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const stack: { tag: string; openTag: string }[] = [];
  const tagRe = /<(\/)?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)(\/)?>/g;
  for (let m = tagRe.exec(cleaned); m; m = tagRe.exec(cleaned)) {
    const isClose = Boolean(m[1]);
    const tag = m[2].toLowerCase();
    const isSelfClose = Boolean(m[4]) || VOID_TAGS.has(tag);
    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.splice(i);
          break;
        }
      }
    } else if (!isSelfClose) {
      stack.push({ tag, openTag: m[0] });
    }
  }
  return stack;
}

interface CssStatement {
  start: number;
  end: number;
  raw: string;
  prelude: string;
  body: string | null;
}

/** Split top-level CSS statements inside a `<style>` body while preserving exact offsets and verbatim text. */
export function splitCssStatements(css: string): CssStatement[] {
  const out: CssStatement[] = [];
  let i = 0;
  const len = css.length;

  const skipWsAndComments = () => {
    while (i < len) {
      if (/\s/.test(css[i])) {
        i += 1;
      } else if (css[i] === '/' && css[i + 1] === '*') {
        const close = css.indexOf('*/', i + 2);
        i = close < 0 ? len : close + 2;
      } else {
        break;
      }
    }
  };

  while (i < len) {
    skipWsAndComments();
    if (i >= len) break;
    const start = i;
    let braceStart = -1;
    let depth = 0;

    while (i < len) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        i += 1;
        while (i < len) {
          if (css[i] === '\\') i += 2;
          else if (css[i] === q) {
            i += 1;
            break;
          } else i += 1;
        }
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        const close = css.indexOf('*/', i + 2);
        i = close < 0 ? len : close + 2;
        continue;
      }
      if (ch === ';' && depth === 0) {
        i += 1;
        out.push({
          start,
          end: i,
          raw: css.slice(start, i),
          prelude: css.slice(start, i - 1).trim(),
          body: null,
        });
        break;
      }
      if (ch === '{') {
        if (depth === 0) braceStart = i;
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth <= 0) {
          i += 1;
          out.push({
            start,
            end: i,
            raw: css.slice(start, i),
            prelude: braceStart >= 0 ? css.slice(start, braceStart).trim() : '',
            body: braceStart >= 0 ? css.slice(braceStart + 1, i - 1) : '',
          });
          break;
        }
      }
      i += 1;
    }
    if (i >= len && depth > 0) break; // unclosed block
  }
  return out;
}

/** True when a single comma-free selector applies to root/document or could hit target/ancestors. */
function selectorRelevant(
  sel: string,
  target: TagTokens,
  directParent: TagTokens,
  allAllowedClasses: Set<string>,
  allAllowedIds: Set<string>,
  allAllowedTags: Set<string>,
): boolean {
  const clean = sel.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!clean) return false;

  // Document-wide rules: CSS variables, base typography, box-sizing resets.
  if (/^(?::root|html|body|\*)(?:[\s>+~:,[\].#]|$)/i.test(clean) && !/[.#]/.test(clean)) {
    return true;
  }

  // Strip pseudo-elements and functional pseudo-classes like :not(...) / :nth-child(...)
  // while keeping simple tokens for matching.
  const withoutAttrValues = clean.replace(/\[([^\]]+)\]/g, (_, inner: string) => {
    const attrName = inner.split(/[=~|^$*\s]/)[0].trim().toLowerCase();
    return `[${attrName}]`;
  });

  const classes = [...withoutAttrValues.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  const ids = [...withoutAttrValues.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  const attrs = [...withoutAttrValues.matchAll(/\[([a-zA-Z][\w:-]*)\]/g)].map((m) => m[1].toLowerCase());
  const stripped = withoutAttrValues
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/:{1,2}[a-zA-Z-]+(?:\([^)]*\))?/g, ' ')
    .replace(/[.#]-?[_a-zA-Z][\w-]*/g, ' ');
  const tags = [...stripped.matchAll(/\b([a-zA-Z][\w-]*)\b/g)].map((m) => m[1].toLowerCase());

  // Every class/id in the selector must exist somewhere in target or its ancestors.
  if (classes.some((c) => !allAllowedClasses.has(c))) return false;
  if (ids.some((id) => !allAllowedIds.has(id))) return false;

  // If the selector uses classes or ids, at least one must belong to the target or its direct parent
  // (or an ancestor rule that also targets a tag inside the target, e.g. `.page h1`).
  if (classes.length > 0 || ids.length > 0) {
    const hitsTargetOrParent =
      classes.some((c) => target.classes.has(c) || directParent.classes.has(c)) ||
      ids.some((id) => target.ids.has(id) || directParent.ids.has(id)) ||
      tags.some((t) => target.tags.has(t));
    if (hitsTargetOrParent) return true;
    // Also keep root container rules (e.g. `.frame`, `.page`) if they define custom properties or base fonts,
    // handled separately by the caller via body inspection.
    return false;
  }

  // Attribute selector with no classes/ids: keep if attribute is present on target.
  if (attrs.length > 0 && attrs.some((a) => target.attrs.has(a))) return true;

  // Bare tag selector (e.g. `h1`, `button`, `p`, `div > a`): keep if all tags exist in target/ancestors and
  // at least one tag is in target or direct parent.
  if (tags.length > 0) {
    return (
      tags.every((t) => allAllowedTags.has(t) || t === 'html' || t === 'body') &&
      tags.some((t) => target.tags.has(t) || directParent.tags.has(t))
    );
  }

  return false;
}

/** True when a rule body defines CSS custom properties or inherited typography/colors on an ancestor. */
function isInheritedAncestorRule(
  prelude: string,
  body: string | null,
  allAllowedClasses: Set<string>,
  allAllowedIds: Set<string>,
): boolean {
  if (!body) return false;
  const definesVarsOrInherited = /(?:--[\w-]+\s*:|font-family\s*:|color\s*:|background(?:-color)?\s*:)/i.test(body);
  if (!definesVarsOrInherited) return false;
  const parts = prelude.split(',');
  return parts.some((p) => {
    const classes = [...p.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
    const ids = [...p.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
    if (classes.length === 0 && ids.length === 0) return false;
    return classes.every((c) => allAllowedClasses.has(c)) && ids.every((id) => allAllowedIds.has(id));
  });
}

function extractRelevantCss(
  frameHtml: string,
  target: TagTokens,
  directParent: TagTokens,
  allAllowedClasses: Set<string>,
  allAllowedIds: Set<string>,
  allAllowedTags: Set<string>,
): { css: string; hasStyleBlock: boolean } {
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  const blocks: string[] = [];
  let hasStyleBlock = false;

  for (let m = styleRe.exec(frameHtml); m; m = styleRe.exec(frameHtml)) {
    hasStyleBlock = true;
    const styleBody = m[1];
    const statements = splitCssStatements(styleBody);

    const keptIndices = new Set<number>();
    const keyframesByName = new Map<string, number>();

    const ruleMatches = (stmt: CssStatement): boolean => {
      const p = stmt.prelude;
      if (!p) return false;
      if (/^@(?:import|font-face|charset|layer)\b/i.test(p)) return true;
      if (/^@keyframes\s+([\w-]+)/i.test(p)) return false; // resolved in second pass
      if (/^@(?:media|supports|container)\b/i.test(p) && stmt.body !== null) {
        const inner = splitCssStatements(stmt.body);
        return inner.some(ruleMatches);
      }
      if (p.startsWith('@')) return false;
      const parts = p.split(',');
      if (parts.some((part) => selectorRelevant(part, target, directParent, allAllowedClasses, allAllowedIds, allAllowedTags))) {
        return true;
      }
      return isInheritedAncestorRule(p, stmt.body, allAllowedClasses, allAllowedIds);
    };

    statements.forEach((stmt, idx) => {
      const kf = /^@keyframes\s+([\w-]+)/i.exec(stmt.prelude);
      if (kf) {
        keyframesByName.set(kf[1], idx);
        return;
      }
      if (ruleMatches(stmt)) keptIndices.add(idx);
    });

    // Include any @keyframes referenced by the kept rules.
    if (keyframesByName.size > 0) {
      const keptCssText = [...keptIndices].map((idx) => statements[idx].raw).join('\n');
      for (const [name, idx] of keyframesByName) {
        if (new RegExp(`\\b${name}\\b`).test(keptCssText)) keptIndices.add(idx);
      }
    }

    const sorted = [...keptIndices].sort((a, b) => a - b);
    const pieces: string[] = [];
    let prevIdx = -1;
    for (const idx of sorted) {
      if (prevIdx >= 0 && idx > prevIdx + 1) {
        pieces.push('/* ... */');
      } else if (prevIdx === -1 && idx > 0) {
        pieces.push('/* ... */');
      }
      pieces.push(statements[idx].raw);
      prevIdx = idx;
    }
    if (sorted.length > 0 && sorted[sorted.length - 1] < statements.length - 1) {
      pieces.push('/* ... */');
    }
    blocks.push(`<style>\n${pieces.join('\n')}\n</style>`);
  }

  return { css: blocks.join('\n'), hasStyleBlock };
}

function buildCompactDesignSummary(frameHtml: string): string {
  const facts = extractFrameFacts(frameHtml);
  const lines: string[] = [];
  if (facts.colors.length) lines.push(`colors: ${facts.colors.slice(0, 10).join(' ')}`);
  if (facts.fonts.length) lines.push(`fonts: ${facts.fonts.slice(0, 6).join(', ')}`);
  if (facts.fontSizes.length) lines.push(`sizes: ${facts.fontSizes.slice(0, 6).join(' ')}`);
  if (facts.radii.length) lines.push(`radii: ${facts.radii.slice(0, 5).join(' | ')}`);
  return lines.join(' | ');
}

export function sliceElementContext(input: {
  frameHtml: string;
  elementHtml: string | undefined;
  promptText: string;
}): ElementContextSlice | null {
  const { frameHtml, elementHtml, promptText } = input;
  if (!elementHtml || frameHtml.length < MIN_FRAME_CHARS_TO_SLICE) return null;
  if (NEEDS_FULL_FRAME.test(promptText)) return null;

  const targetRange = locateTarget(frameHtml, elementHtml);
  if (!targetRange) return null;

  const targetTokens = collectMarkupTokens(elementHtml);
  const ancestors = findAncestors(frameHtml.slice(0, targetRange.start));
  const directParentObj = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
  const directParentTokens = directParentObj
    ? collectMarkupTokens(directParentObj.openTag)
    : { classes: new Set<string>(), ids: new Set<string>(), tags: new Set<string>(), attrs: new Set<string>() };

  const allAllowedClasses = new Set<string>(targetTokens.classes);
  const allAllowedIds = new Set<string>(targetTokens.ids);
  const allAllowedTags = new Set<string>(targetTokens.tags);
  for (const anc of ancestors) {
    const t = collectMarkupTokens(anc.openTag);
    t.classes.forEach((c) => allAllowedClasses.add(c));
    t.ids.forEach((id) => allAllowedIds.add(id));
    t.tags.forEach((tag) => allAllowedTags.add(tag));
  }

  const { css, hasStyleBlock } = extractRelevantCss(
    frameHtml,
    targetTokens,
    directParentTokens,
    allAllowedClasses,
    allAllowedIds,
    allAllowedTags,
  );

  const fontLinks = [
    ...new Set(
      [...frameHtml.matchAll(/<link\b[^>]*rel\s*=\s*["']stylesheet["'][^>]*>/gi)].map((m) => m[0]),
    ),
  ].slice(0, 4);

  const designSummary = buildCompactDesignSummary(frameHtml);
  const parentTag = directParentObj?.openTag ?? '';
  const slicedChars =
    css.length +
    elementHtml.length +
    parentTag.length +
    fontLinks.join('\n').length +
    designSummary.length;

  if (slicedChars >= frameHtml.length * MAX_SLICE_RATIO) return null;

  return {
    css,
    hasStyleBlock,
    parentTag,
    fontLinks,
    designSummary,
    slicedChars,
  };
}
