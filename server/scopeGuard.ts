/**
 * Keeps an AI edit inside the element the user selected.
 *
 * Text models get the target as a verbatim snippet, but they still drift: they restyle a shared class or patch a
 * sibling. Every find/replace edit is checked against the frame HTML before it is applied:
 * - edits whose `find` lies inside the target's markup are allowed;
 * - edits inside a <style> block are allowed when they only add CSS (the replacement keeps the original text),
 *   or when every class they touch is used by the target subtree only.
 * Anything else would change elements the user did not select, so it is dropped.
 */

export interface Edit {
  find: string;
  replace: string;
}

interface Range {
  start: number;
  end: number;
}

function styleRanges(html: string): Range[] {
  const ranges: Range[] = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) ranges.push({ start: m.index, end: m.index + m[0].length });
  return ranges;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** True when every CSS rule (and the closing tag) in `find` survives in `replace`, i.e. the edit only adds CSS. */
function onlyAddsCss(find: string, replace: string): boolean {
  if (replace.includes(find)) return true;
  const after = squash(replace);
  const pieces = find
    .split('}')
    .map((p, i, all) => squash(i < all.length - 1 ? `${p}}` : p))
    .filter((p) => p.length > 0);
  return pieces.length > 0 && pieces.every((p) => after.includes(p));
}

function inside(r: Range, start: number, len: number): boolean {
  return start >= r.start && start + len <= r.end;
}

/** Class names used in class="" attributes of `markup`. */
function classesUsedIn(markup: string): Set<string> {
  const out = new Set<string>();
  for (const m of markup.matchAll(/\bclass\s*=\s*["']([^"']*)["']/gi)) {
    for (const c of m[1].split(/\s+/)) if (c) out.add(c);
  }
  return out;
}

export function locateTarget(html: string, targetHtml: string | undefined): Range | null {
  if (!targetHtml) return null;
  const start = html.indexOf(targetHtml);
  if (start < 0 || html.indexOf(targetHtml, start + 1) >= 0) return null; // missing or ambiguous
  return { start, end: start + targetHtml.length };
}

export function scopeEdits(
  html: string,
  targetHtml: string | undefined,
  edits: Edit[],
): { allowed: Edit[]; rejected: Edit[] } {
  const target = locateTarget(html, targetHtml);
  if (!target) return { allowed: edits, rejected: [] };

  const styles = styleRanges(html);
  const markupOutside = html.slice(0, target.start) + html.slice(target.end);
  const outsideClasses = classesUsedIn(markupOutside.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ''));
  const targetClasses = classesUsedIn(targetHtml!);

  const allowed: Edit[] = [];
  const rejected: Edit[] = [];
  for (const edit of edits) {
    const at = html.indexOf(edit.find);
    if (at < 0) {
      allowed.push(edit); // won't apply anyway; parse step counts it as a miss
      continue;
    }
    if (inside(target, at, edit.find.length)) {
      allowed.push(edit);
      continue;
    }
    if (styles.some((r) => inside(r, at, edit.find.length))) {
      const additive = onlyAddsCss(edit.find, edit.replace);
      const touched = [...edit.find.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
      const onlyTarget =
        touched.length > 0 && touched.every((c) => targetClasses.has(c) && !outsideClasses.has(c));
      if (additive || onlyTarget) {
        allowed.push(edit);
        continue;
      }
    }
    rejected.push(edit);
  }
  return { allowed, rejected };
}

/**
 * For a full-HTML rewrite with a selection: accept only if the markup outside the target is unchanged
 * (ignoring <style> blocks, which may gain rules for the target).
 */
export function rewriteKeepsOutside(html: string, targetHtml: string | undefined, nextHtml: string): boolean {
  const target = locateTarget(html, targetHtml);
  if (!target) return true;
  const strip = (s: string) => s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const before = strip(html.slice(0, target.start));
  const after = strip(html.slice(target.end));
  const next = strip(nextHtml);
  return next.startsWith(before) && next.endsWith(after) && next.length >= before.length + after.length;
}
