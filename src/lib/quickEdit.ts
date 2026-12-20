/**
 * Instant edits: simple prompts ("vermelho", "maior e bold", "padding 24", "texto: Começar") are understood in the
 * browser and applied through the bridge, with no AI call. Conservative on purpose: if any word is left that we
 * don't understand, return null and the prompt goes to the AI as usual.
 */

export interface QuickTarget {
  tag: string;
  isLeafText: boolean;
  styles: { color?: string; backgroundColor?: string; fontSize?: string; padding?: string };
}

export interface QuickEdit {
  styles: Record<string, string | null>;
  text?: string;
  remove?: boolean;
  hidden?: boolean;
  /** No element selected: change the frame's own background. */
  frameBackground?: string;
  summary: string;
}

const COLORS: Record<string, [base: string, dark: string, light: string]> = {
  preto: ['#111111', '#000000', '#3a3a3a'],
  black: ['#111111', '#000000', '#3a3a3a'],
  branco: ['#ffffff', '#f4f4f2', '#ffffff'],
  white: ['#ffffff', '#f4f4f2', '#ffffff'],
  cinza: ['#8a8a86', '#4a4a47', '#d9d9d5'],
  cinzento: ['#8a8a86', '#4a4a47', '#d9d9d5'],
  gray: ['#8a8a86', '#4a4a47', '#d9d9d5'],
  grey: ['#8a8a86', '#4a4a47', '#d9d9d5'],
  vermelho: ['#e5372b', '#a51d16', '#fca5a0'],
  red: ['#e5372b', '#a51d16', '#fca5a0'],
  laranja: ['#f97316', '#c2410c', '#fdba74'],
  orange: ['#f97316', '#c2410c', '#fdba74'],
  amarelo: ['#facc15', '#ca8a04', '#fef08a'],
  yellow: ['#facc15', '#ca8a04', '#fef08a'],
  verde: ['#22a55a', '#15653a', '#a7f3c4'],
  green: ['#22a55a', '#15653a', '#a7f3c4'],
  azul: ['#2563eb', '#1e3a8a', '#93c5fd'],
  blue: ['#2563eb', '#1e3a8a', '#93c5fd'],
  roxo: ['#7c3aed', '#4c1d95', '#c4b5fd'],
  violeta: ['#7c3aed', '#4c1d95', '#c4b5fd'],
  purple: ['#7c3aed', '#4c1d95', '#c4b5fd'],
  rosa: ['#ec4899', '#9d174d', '#fbcfe8'],
  pink: ['#ec4899', '#9d174d', '#fbcfe8'],
  castanho: ['#92400e', '#5a2808', '#d6a77a'],
  brown: ['#92400e', '#5a2808', '#d6a77a'],
  bege: ['#e8dcc6', '#c9b590', '#f5efe3'],
  beige: ['#e8dcc6', '#c9b590', '#f5efe3'],
};
// Feminine forms (a cor... "letra preta", "borda vermelha").
for (const [m, f] of [
  ['preto', 'preta'], ['branco', 'branca'], ['vermelho', 'vermelha'], ['amarelo', 'amarela'], ['roxo', 'roxa'],
  ['castanho', 'castanha'], ['cinzento', 'cinzenta'],
] as const) COLORS[f] = COLORS[m];

const COLOR_WORD = Object.keys(COLORS).sort((a, b) => b.length - a.length).join('|');
const SHADE = '(?:\\s+(escuro|escura|dark|claro|clara|light))?';
const COLOR_RE = new RegExp(
  [
    '(#[0-9a-f]{3,8})\\b',
    '((?:rgb|rgba|hsl|hsla|oklch|oklab)\\([^)]*\\))',
    '(var\\(--[\\w-]+\\))',
    '\\b(transparente|transparent)\\b',
    '\\b(accent|cor da marca|da marca|brand|destaque)\\b',
    `\\b(${COLOR_WORD})\\b${SHADE}`,
  ].join('|'),
);

const FILLERS = new Set(
  (
    'o a os as um uma uns umas isto isso este esta it this that the make set faz fazer faca poe por pôr mete meter ' +
    'torna tornar deixa deixar fica ficar muda mudar coloca colocar quero queria com with to para pf please favor ' +
    'de do da dos das em no na in on cor color colour fica-me tudo all ser be is mais more pouco um-pouco bit little ' +
    'agora now ai aqui here bem very'
  ).split(' '),
);

const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'button', 'label', 'li', 'strong', 'em', 'small', 'blockquote', 'figcaption', 'td', 'th']);

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[!?.]+$/g, '')
    .trim();
}

function isTransparent(c: string | undefined): boolean {
  return !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c.replace(/\s+/g, ' ')) || /\/\s*0\)$/.test(c);
}

function px(value: string | undefined, fallback: number): number {
  const n = parseFloat(value ?? '');
  return Number.isFinite(n) ? n : fallback;
}

function scalePadding(padding: string | undefined, factor: number): string {
  const parts = (padding || '16px').split(/\s+/).map((p) => Math.round(px(p, 16) * factor));
  return parts.map((n) => `${Math.max(0, n)}px`).join(' ');
}

/** Split on commas / "e" / "and" / "+" / ";" outside parentheses. */
function clauses(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || ch === ';' || ch === '+')) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out
    .flatMap((c) => c.split(/\s+(?:e|and|&)\s+/))
    .map((c) => c.trim())
    .filter(Boolean);
}

type Ctx = { target: QuickTarget | null; out: QuickEdit; labels: Set<string> };
type Matcher = (c: string, ctx: Ctx) => string | null;

const isTexty = (t: QuickTarget | null) => !!t && (t.isLeafText || TEXT_TAGS.has(t.tag));

function colorValue(m: RegExpMatchArray): string {
  const [, hex, fn, v, transparent, brand, word, shade] = m;
  if (hex) return hex;
  if (fn) return fn;
  if (v) return v;
  if (transparent) return 'transparent';
  if (brand) return 'var(--accent)';
  const [base, dark, light] = COLORS[word];
  if (!shade) return base;
  return /^(escur|dark)/.test(shade) ? dark : light;
}

const matchers: Matcher[] = [
  // Colour, with an optional target word.
  (c, ctx) => {
    const m = c.match(COLOR_RE);
    if (!m) return null;
    let rest = c.replace(m[0], ' ');
    const value = colorValue(m);
    let prop: 'color' | 'backgroundColor' | 'border';
    if (/\b(fundo|background|bg)\b/.test(rest)) {
      prop = 'backgroundColor';
      rest = rest.replace(/\b(fundo|background|bg)\b/, ' ');
    } else if (/\b(borda|border|contorno)\b/.test(rest)) {
      prop = 'border';
      rest = rest.replace(/\b(borda|border|contorno)\b/, ' ');
    } else if (/\b(texto|letra|letras|text|font|fonte)\b/.test(rest)) {
      prop = 'color';
      rest = rest.replace(/\b(texto|letra|letras|text|font|fonte)\b/, ' ');
    } else {
      const t = ctx.target;
      prop = !t ? 'backgroundColor' : !isTransparent(t.styles.backgroundColor) ? 'backgroundColor' : isTexty(t) ? 'color' : 'backgroundColor';
    }
    if (!ctx.target) {
      if (prop !== 'backgroundColor') return null;
      ctx.out.frameBackground = value;
      ctx.labels.add('background');
      return rest;
    }
    if (prop === 'border') {
      ctx.out.styles.border = `1px solid ${value}`;
      ctx.labels.add('border');
    } else {
      ctx.out.styles[prop] = value;
      ctx.labels.add(prop === 'color' ? 'text colour' : 'background');
    }
    return rest;
  },
  // Spacing, explicit: "padding 24", "gap de 16", "24 de padding".
  (c, ctx) => {
    const m =
      c.match(/\b(padding|margem|margin|gap|espaco|espacamento|spacing)\s*(?:de\s*|:\s*)?(\d+)\s*(?:px)?\b/) ??
      c.match(/\b(\d+)\s*(?:px)?\s*(?:de\s*)?(padding|margem|margin|gap)\b/);
    if (!m || !ctx.target) return null;
    const [word, n] = /\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    const prop = /^(margem|margin)$/.test(word) ? 'margin' : word === 'gap' ? 'gap' : 'padding';
    ctx.out.styles[prop] = `${n}px`;
    ctx.labels.add(prop);
    return c.replace(m[0], ' ');
  },
  (c, ctx) => {
    if (!ctx.target) return null;
    const none = c.match(/\b(sem|no|zero|tira o|remove)\s+(padding|espaco|margem|margin|gap)\b/);
    if (none) {
      const prop = /^(margem|margin)$/.test(none[2]) ? 'margin' : none[2] === 'gap' ? 'gap' : 'padding';
      ctx.out.styles[prop] = '0';
      ctx.labels.add(prop);
      return c.replace(none[0], ' ');
    }
    const rel = c.match(/\b(mais|more|menos|less)\s+(padding|espaco|respiro|spacing|space)\b/);
    if (!rel) return null;
    const more = /^(mais|more)$/.test(rel[1]);
    ctx.out.styles.padding = scalePadding(ctx.target.styles.padding, more ? 1.5 : 0.66);
    ctx.labels.add('padding');
    return c.replace(rel[0], ' ');
  },
  // Corners.
  (c, ctx) => {
    if (!ctx.target) return null;
    let m = c.match(/\b(?:radius|raio|cantos?|corners?|border-radius)\s*(?:de\s*|:\s*)?(\d+)\s*(?:px)?\b/);
    if (m) {
      ctx.out.styles.borderRadius = `${m[1]}px`;
      ctx.labels.add('corners');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(sem cantos|cantos retos|sem arredondar|square|quadrado|quadrada|sharp)\b/);
    if (m) {
      ctx.out.styles.borderRadius = '0';
      ctx.labels.add('corners');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(circulo|circle|redondo|redonda)\b/);
    if (m) {
      ctx.out.styles.borderRadius = '50%';
      ctx.labels.add('corners');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(?:(muito|bem|very|totalmente|fully)\s+)?(arredondado|arredondada|arredonda|arredondar|rounded|round|pill|capsula|cantos redondos)\b/);
    if (m) {
      ctx.out.styles.borderRadius = m[1] || /pill|capsula/.test(m[2]) ? '999px' : '12px';
      ctx.labels.add('corners');
      return c.replace(m[0], ' ');
    }
    return null;
  },
  // Shadow and border on/off.
  (c, ctx) => {
    if (!ctx.target) return null;
    let m = c.match(/\b(sem|no|tira a|remove)\s+(sombra|shadow)\b/);
    if (m) {
      ctx.out.styles.boxShadow = 'none';
      ctx.labels.add('shadow');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(?:(grande|forte|big|strong|large)\s+)?(sombra|shadow)(?:\s+(grande|forte|big|strong|large|suave|soft|subtle))?\b/);
    if (m) {
      const big = /grande|forte|big|strong|large/.test(`${m[1] ?? ''} ${m[3] ?? ''}`);
      const soft = /suave|soft|subtle/.test(m[3] ?? '');
      ctx.out.styles.boxShadow = big
        ? '0 24px 60px rgba(0,0,0,0.22)'
        : soft
          ? '0 2px 8px rgba(0,0,0,0.06)'
          : '0 8px 24px rgba(0,0,0,0.12)';
      ctx.labels.add('shadow');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(sem|no|tira a|remove)\s+(borda|border|contorno)\b/);
    if (m) {
      ctx.out.styles.border = 'none';
      ctx.labels.add('border');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(borda|border|contorno)\b/);
    if (m) {
      ctx.out.styles.border = '1px solid rgba(0,0,0,0.15)';
      ctx.labels.add('border');
      return c.replace(m[0], ' ');
    }
    return null;
  },
  // Font size.
  (c, ctx) => {
    const t = ctx.target;
    if (!t) return null;
    const explicit =
      c.match(/\b(?:tamanho|size|font-size|font|letra|texto|text)\s*(?:de\s*|:\s*)?(\d+(?:\.\d+)?)\s*(px|rem)?\b/) ??
      (isTexty(t) ? c.match(/^\s*(\d+(?:\.\d+)?)\s*(px|rem)?\s*$/) : null);
    if (explicit) {
      ctx.out.styles.fontSize = `${explicit[1]}${explicit[2] ?? 'px'}`;
      ctx.labels.add('size');
      return c.replace(explicit[0], ' ');
    }
    const m = c.match(
      /\b(?:(muito|much|bem|way|um pouco|a bit|ligeiramente|slightly|pouco)\s+)?(maior|mais grande|bigger|larger|aumenta|aumentar|grande|big|menor|mais pequeno|mais pequena|pequeno|pequena|smaller|diminui|diminuir|small)\b/,
    );
    if (!m || !isTexty(t)) return null;
    const grow = /maior|grande|bigger|larger|aumenta|big/.test(m[2]);
    const amount = !m[1] ? 1 : /muito|much|bem|way/.test(m[1]) ? 2 : 0.5;
    const factor = grow ? 1 + 0.25 * amount : 1 - 0.2 * amount;
    ctx.out.styles.fontSize = `${Math.round(px(t.styles.fontSize, 16) * factor)}px`;
    ctx.labels.add('size');
    return c.replace(m[0], ' ');
  },
  // Weight, style, decoration, case.
  (c, ctx) => {
    if (!ctx.target) return null;
    const rules: [RegExp, string, string | null, string][] = [
      [/\b(sem negrito|not bold|no bold|unbold)\b/, 'fontWeight', '400', 'weight'],
      [/\b(bold|negrito|negrita|grosso|grossa|bolder)\b/, 'fontWeight', '700', 'weight'],
      [/\b(semibold|semi bold|semi-bold)\b/, 'fontWeight', '600', 'weight'],
      [/\b(light|fino|fina|thin|leve)\b/, 'fontWeight', '300', 'weight'],
      [/\b(regular|peso normal)\b/, 'fontWeight', '400', 'weight'],
      [/\b(sem italico|no italic|not italic)\b/, 'fontStyle', 'normal', 'italic'],
      [/\b(italico|italica|italic|italics)\b/, 'fontStyle', 'italic', 'italic'],
      [/\b(sem sublinhado|no underline)\b/, 'textDecoration', 'none', 'underline'],
      [/\b(sublinhado|sublinhada|sublinha|underline|underlined)\b/, 'textDecoration', 'underline', 'underline'],
      [/\b(maiusculas|uppercase|caps|all caps|caixa alta)\b/, 'textTransform', 'uppercase', 'case'],
      [/\b(minusculas|lowercase|caixa baixa)\b/, 'textTransform', 'lowercase', 'case'],
    ];
    for (const [re, prop, value, label] of rules) {
      const m = c.match(re);
      if (m) {
        ctx.out.styles[prop] = value;
        ctx.labels.add(label);
        return c.replace(m[0], ' ');
      }
    }
    return null;
  },
  // Alignment.
  (c, ctx) => {
    if (!ctx.target) return null;
    const m = c.match(
      /\b(?:alinha(?:do|da|r)?|align(?:ed)?|a|ao|no|to the)?\s*(centra|centrar|centrado|centrada|centro|center|centered|centre|esquerda|left|direita|right)\b/,
    );
    if (!m) return null;
    const v = /esquerda|left/.test(m[1]) ? 'left' : /direita|right/.test(m[1]) ? 'right' : 'center';
    ctx.out.styles.textAlign = v;
    ctx.labels.add('align');
    return c.replace(m[0], ' ');
  },
  // Opacity.
  (c, ctx) => {
    if (!ctx.target) return null;
    let m = c.match(/\b(?:opacidade|opacity)\s*(?:de\s*|:\s*)?(\d{1,3}|0?\.\d+)\s*%?/) ?? c.match(/\b(\d{1,3})\s*%\s*(?:de\s*)?(?:opacidade|opacity)\b/);
    if (m) {
      const n = parseFloat(m[1]);
      ctx.out.styles.opacity = String(n > 1 ? Math.min(100, n) / 100 : n);
      ctx.labels.add('opacity');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(semi ?transparente|translucido|translucida|translucent|faded|esbatido|esbatida)\b/);
    if (m) {
      ctx.out.styles.opacity = '0.6';
      ctx.labels.add('opacity');
      return c.replace(m[0], ' ');
    }
    return null;
  },
  // Width / height.
  (c, ctx) => {
    if (!ctx.target) return null;
    let m = c.match(/\b(largura total|largura toda|full width|full-width|w-full|ocupa a largura toda|100% (?:de )?largura)\b/);
    if (m) {
      ctx.out.styles.width = '100%';
      ctx.labels.add('width');
      return c.replace(m[0], ' ');
    }
    m = c.match(/\b(largura|width|altura|height)\s*(?:de\s*|:\s*)?(\d+)\s*(px|%)?/);
    if (m) {
      const prop = /largura|width/.test(m[1]) ? 'width' : 'height';
      ctx.out.styles[prop] = `${m[2]}${m[3] ?? 'px'}`;
      ctx.labels.add(prop);
      return c.replace(m[0], ' ');
    }
    return null;
  },
  // Hide.
  (c, ctx) => {
    if (!ctx.target) return null;
    const m = c.match(/\b(esconde|esconder|oculta|ocultar|hide)\b/);
    if (!m) return null;
    ctx.out.hidden = true;
    ctx.labels.add('hidden');
    return c.replace(m[0], ' ');
  },
];

const TEXT_RE =
  /^\s*(?:(?:muda|mudar|troca|trocar|altera|alterar|change|set|replace|poe|põe|mete|escreve|write)\s+)?(?:(?:o|the)\s+)?(?:texto|text|copy|label|titulo|título|title)\s*(?:para|to|:|=|->|→)\s*(.+?)\s*$/i;

export function parseQuickEdit(prompt: string, target: QuickTarget | null): QuickEdit | null {
  const raw = prompt.trim();
  if (!raw || raw.length > 160) return null;

  // Text replacement keeps the user's exact words (accents, case).
  const textMatch = raw.match(TEXT_RE) ?? (target ? raw.match(/^["“'«](.+)["”'»]$/) : null);
  if (textMatch) {
    if (!target?.isLeafText) return null;
    const text = textMatch[1].replace(/^["“'«]|["”'»]$/g, '').trim();
    if (!text) return null;
    return { styles: {}, text, summary: 'text' };
  }

  const s = norm(raw);
  if (target && /^(apaga|apagar|elimina|eliminar|remove|remover|delete|tira|tirar)(\s+(isto|isso|this|it|o elemento|this element))?$/.test(s)) {
    return { styles: {}, remove: true, summary: 'deleted' };
  }

  const out: QuickEdit = { styles: {}, summary: '' };
  const ctx: Ctx = { target, out, labels: new Set() };
  for (const clause of clauses(s)) {
    let rest = ` ${clause} `;
    let matched = false;
    for (let guard = 0; guard < 6; guard += 1) {
      let progressed = false;
      for (const m of matchers) {
        const next = m(rest, ctx);
        if (next !== null) {
          rest = next;
          matched = progressed = true;
        }
      }
      if (!progressed) break;
    }
    const left = rest
      .replace(/[,.:;!?'"]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !FILLERS.has(w));
    if (!matched || left.length > 0) return null;
  }
  if (ctx.labels.size === 0) return null;
  out.summary = [...ctx.labels].join(', ');
  return out;
}
