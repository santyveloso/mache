/**
 * Tiny fuzzy match for the command palette: every query character must appear in order.
 * Higher score = better (word starts and consecutive runs count more). Returns -1 for no match.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (t.includes(q)) return 1000 - t.indexOf(q) * 2 - (t.length - q.length) * 0.1;
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    score += 10;
    if (found === prev + 1) score += 8;
    if (found === 0 || /[\s\-_/·.]/.test(t[found - 1])) score += 12;
    prev = found;
    ti = found + 1;
  }
  return score - t.length * 0.1;
}
