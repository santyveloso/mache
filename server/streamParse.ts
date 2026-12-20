/**
 * Incremental reading of a model response that is still being written.
 *
 * The model answers with JSON. While it streams, the text is an unfinished JSON document such as
 *   {"placement":"right","frames":[{"name":"Pricing","background":"#fff","html":"<style>.a{color:
 * This module pulls out what is already known (each new frame's name, background, width and the HTML written so far)
 * so the canvas can draw frames while they are being generated.
 */

export interface StreamingFrame {
  name?: string;
  background?: string;
  width?: number;
  height?: number;
  html: string;
  /** True once the closing quote of this frame's "html" string has arrived. */
  htmlDone: boolean;
}

/** Decode a JSON string body starting right after its opening quote. Stops at the closing quote or at the end. */
function readJsonString(text: string, start: number): { value: string; end: number; done: boolean } {
  let out = '';
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') return { value: out, end: i + 1, done: true };
    if (ch === '\\') {
      if (i + 1 >= text.length) break; // escape cut in half: wait for more text
      const next = text[i + 1];
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 6;
        continue;
      }
      const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };
      out += map[next] ?? next;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { value: out, end: text.length, done: false };
}

/** Skip a JSON string starting at its opening quote; returns the index after it (or text.length if unfinished). */
function skipString(text: string, quoteAt: number): number {
  return readJsonString(text, quoteAt + 1).end;
}

/**
 * Parse the objects of the top-level "frames" array, tolerating a cut at any point.
 * Only keys at the frame object's own depth are read, so `"html"` text that contains `"name"` is never confused.
 */
export function parseStreamingFrames(text: string): StreamingFrame[] {
  const key = /"frames"\s*:\s*\[/.exec(text);
  if (!key) return [];
  const frames: StreamingFrame[] = [];
  let i = key.index + key[0].length;
  let current: StreamingFrame | null = null;
  let depth = 0; // depth inside the frames array: 1 = inside a frame object
  let pendingKey: string | null = null;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      if (depth === 1 && current) {
        if (pendingKey === null) {
          const k = readJsonString(text, i + 1);
          if (!k.done) break;
          i = k.end;
          const colon = /^\s*:\s*/.exec(text.slice(i));
          if (!colon) break;
          i += colon[0].length;
          pendingKey = k.value;
          continue;
        }
        const v = readJsonString(text, i + 1);
        if (pendingKey === 'html') {
          current.html = v.value;
          current.htmlDone = v.done;
        } else if (pendingKey === 'name' && v.done) current.name = v.value;
        else if (pendingKey === 'background' && v.done) current.background = v.value;
        pendingKey = null;
        if (!v.done) break;
        i = v.end;
        continue;
      }
      i = skipString(text, i);
      continue;
    }
    if (depth === 1 && current && pendingKey && /[-\d]/.test(ch)) {
      const num = /^-?\d+(\.\d+)?/.exec(text.slice(i));
      if (!num) break;
      // A number is only final once a delimiter follows it.
      const after = text[i + num[0].length];
      if (after === undefined) break;
      if (pendingKey === 'width') current.width = Number(num[0]);
      if (pendingKey === 'height') current.height = Number(num[0]);
      pendingKey = null;
      i += num[0].length;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth === 1 && ch === '{') {
        current = { html: '', htmlDone: false };
        frames.push(current);
      }
      if (depth > 1) pendingKey = null;
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) break; // end of the frames array
      depth -= 1;
      if (depth === 0) current = null;
    } else if (ch === ',' && depth === 1) {
      pendingKey = null;
    } else if (depth === 1 && pendingKey && /[tfn]/.test(ch)) {
      pendingKey = null; // true/false/null values we don't use
    }
    i += 1;
  }
  return frames;
}

export interface StreamingEdit {
  find: string;
  replace: string;
}

/** Whether a streaming response is creating new frames (mode B) rather than patching the current one. */
export function looksLikeNewFrames(text: string): boolean {
  return /"frames"\s*:\s*\[\s*\{/.test(text);
}

/** Skip a JSON value starting at `start` (after optional whitespace). Returns index after it, or -1 if incomplete. */
function skipJsonValue(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i >= text.length) return -1;
  const ch = text[i];
  if (ch === '"') {
    const s = readJsonString(text, i + 1);
    return s.done ? s.end : -1;
  }
  if (ch === '{' || ch === '[') {
    let depth = 1;
    i += 1;
    while (i < text.length && depth > 0) {
      const c = text[i];
      if (c === '"') {
        const s = readJsonString(text, i + 1);
        if (!s.done) return -1;
        i = s.end;
        continue;
      }
      if (c === '{' || c === '[') depth += 1;
      else if (c === '}' || c === ']') depth -= 1;
      i += 1;
    }
    return depth === 0 ? i : -1;
  }
  const lit = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i));
  if (!lit) return -1;
  const end = i + lit[0].length;
  // Wait for a delimiter so truncated literals/numbers don't prematurely advance.
  return end < text.length ? end : -1;
}

/** Find the index right after `"edits": [` at top-level depth 1 of the root JSON object, or -1 if not yet present. */
function findTopLevelEditsArray(text: string): number {
  const start = text.indexOf('{');
  if (start < 0) return -1;
  let i = start + 1;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i += 1;
    if (i >= text.length || text[i] === '}') return -1;
    if (text[i] !== '"') return -1;
    const k = readJsonString(text, i + 1);
    if (!k.done) return -1;
    i = k.end;
    const colon = /^\s*:\s*/.exec(text.slice(i));
    if (!colon) return -1;
    i += colon[0].length;
    if (k.value === 'edits') {
      if (i >= text.length) return -1;
      return text[i] === '[' ? i + 1 : -1;
    }
    const next = skipJsonValue(text, i);
    if (next < 0) return -1;
    i = next;
  }
  return -1;
}

/**
 * Parse completed `{ "find": "...", "replace": "..." }` objects from the top-level `"edits"` array
 * while the model is still streaming. An edit is emitted only once its closing `}` arrives, so partial
 * replacements are never applied.
 */
export function parseStreamingEdits(text: string): StreamingEdit[] {
  const arrayStart = findTopLevelEditsArray(text);
  if (arrayStart < 0) return [];

  const edits: StreamingEdit[] = [];
  let i = arrayStart;
  let depth = 0; // 1 = inside an edit object
  let pendingKey: string | null = null;
  let current: { find: string; replace: string; findDone: boolean; replaceDone: boolean } | null = null;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      if (depth === 1 && current) {
        if (pendingKey === null) {
          const k = readJsonString(text, i + 1);
          if (!k.done) break;
          i = k.end;
          const colon = /^\s*:\s*/.exec(text.slice(i));
          if (!colon) break;
          i += colon[0].length;
          pendingKey = k.value;
          continue;
        }
        const v = readJsonString(text, i + 1);
        if (!v.done) break;
        if (pendingKey === 'find') {
          current.find = v.value;
          current.findDone = true;
        } else if (pendingKey === 'replace') {
          current.replace = v.value;
          current.replaceDone = true;
        }
        pendingKey = null;
        i = v.end;
        continue;
      }
      const next = skipString(text, i);
      if (next >= text.length && text[text.length - 1] !== '"') break;
      i = next;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      if (depth === 1 && ch === '{') {
        current = { find: '', replace: '', findDone: false, replaceDone: false };
        pendingKey = null;
      } else if (depth > 1) {
        pendingKey = null;
      }
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) break; // end of "edits" array
      depth -= 1;
      if (depth === 0) {
        if (current && current.findDone && current.replaceDone && current.find.length > 0) {
          edits.push({ find: current.find, replace: current.replace });
        }
        current = null;
        pendingKey = null;
      }
    } else if (ch === ',' && depth === 1) {
      pendingKey = null;
    } else if (depth === 1 && pendingKey && /[-\dtfn]/.test(ch)) {
      const next = skipJsonValue(text, i);
      if (next < 0) break;
      pendingKey = null;
      i = next;
      continue;
    }
    i += 1;
  }

  return edits;
}
