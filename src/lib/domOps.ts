import type { BridgeCommand, LayerNode } from '@shared/types';

/**
 * Bridge v2 DOM operations.
 *
 * IMPORTANT: `createDomOps` is serialized with `Function.prototype.toString()` and re-evaluated inside each
 * frame iframe (see iframeBridge.ts). It must stay fully self-contained: no imports used at runtime, no
 * references to outer variables, no classes. Type-only imports are fine (erased at compile time).
 *
 * Elements get an in-memory `data-mid` id the first time the tree is built. Ids are stripped by `serialize()`,
 * so they never reach disk and agents never have to preserve them.
 */
export function createDomOps(doc: Document) {
  const MID = 'data-mid';
  const NAME = 'data-name';
  const HIDDEN = 'data-mache-hidden';
  const MAX_NODES = 2000;
  const SKIP_TAGS = ['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT'];

  function isLayer(el: Element | null): el is HTMLElement {
    if (!el || el.nodeType !== 1) return false;
    if (el === doc.body || el === doc.documentElement) return false;
    if (el.hasAttribute('data-mache-ui')) return false;
    return !SKIP_TAGS.includes(el.tagName);
  }

  function layerChildren(parent: Element): HTMLElement[] {
    return Array.from(parent.children).filter(isLayer);
  }

  function newMid(): string {
    let id = '';
    do {
      id = 'm-' + Math.random().toString(36).slice(2, 8);
    } while (doc.querySelector('[' + MID + '="' + id + '"]'));
    return id;
  }

  function ensureMid(el: Element): string {
    let id = el.getAttribute(MID);
    if (!id) {
      id = newMid();
      el.setAttribute(MID, id);
    }
    return id;
  }

  function get(mid: string | null): HTMLElement | null {
    if (mid === null) return doc.body;
    const el = doc.querySelector('[' + MID + '="' + mid.replace(/"/g, '') + '"]');
    return isLayer(el) ? el : null;
  }

  function mustGet(mid: string): HTMLElement {
    const el = get(mid);
    if (!el) throw new Error('Element ' + mid + ' not found');
    return el;
  }

  function mustGetParent(mid: string | null): HTMLElement {
    if (mid === null) return doc.body;
    return mustGet(mid);
  }

  function displayName(el: HTMLElement): string {
    const named = el.getAttribute(NAME);
    if (named) return named;
    if (el.id) return '#' + el.id;
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/)[0];
    if (cls) return '.' + cls;
    const text = (el.childElementCount === 0 ? el.textContent || '' : '').trim().replace(/\s+/g, ' ');
    if (text) return text.length > 28 ? text.slice(0, 27) + '…' : text;
    return el.tagName.toLowerCase();
  }

  function tree(): LayerNode[] {
    let count = 0;
    const build = (el: HTMLElement): LayerNode => {
      count += 1;
      return {
        mid: ensureMid(el),
        tag: el.tagName.toLowerCase(),
        name: displayName(el),
        hidden: el.hasAttribute(HIDDEN),
        children: count < MAX_NODES ? layerChildren(el).map(build) : [],
      };
    };
    return layerChildren(doc.body).map(build);
  }

  /** Insert `node` among the layer children of `parent` at layer index `index` (clamped). */
  function placeAt(parent: HTMLElement, node: Element, index: number): void {
    const siblings = layerChildren(parent).filter((c) => c !== node);
    const i = Math.max(0, Math.min(index, siblings.length));
    if (i < siblings.length) {
      parent.insertBefore(node, siblings[i]);
    } else if (siblings.length > 0) {
      parent.insertBefore(node, siblings[siblings.length - 1].nextSibling);
    } else {
      // No layers yet: go before any bridge/UI nodes so authored content stays first.
      const firstUi = Array.from(parent.children).find(
        (c) => c.hasAttribute('data-mache-ui') || c.hasAttribute('data-mache-bridge'),
      );
      parent.insertBefore(node, firstUi || null);
    }
  }

  function sanitize(root: ParentNode): void {
    root.querySelectorAll('script').forEach((s) => s.remove());
    root.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
        else if (/^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
      }
    });
  }

  function toKebab(prop: string): string {
    return prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  }

  function selectorFor(el: HTMLElement): string {
    const parts: string[] = [];
    let cur: HTMLElement | null = el;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      const parent: HTMLElement | null = cur.parentElement;
      if (!parent) break;
      const tag = cur.tagName;
      const same = Array.from(parent.children).filter((c) => c.tagName === tag && !c.hasAttribute('data-mache-ui'));
      const name = tag.toLowerCase();
      parts.unshift(same.length > 1 ? name + ':nth-of-type(' + (same.indexOf(cur) + 1) + ')' : name);
      cur = parent;
    }
    return 'body > ' + parts.join(' > ');
  }

  // Uploaded images are shown through data URLs inside the sandboxed frame (it can't fetch from localhost);
  // the real /api/assets/… URL is kept in data-mache-src and restored whenever HTML leaves the frame.
  function restoreAssets(root: Element): void {
    const all = [root, ...Array.from(root.querySelectorAll('[data-mache-src]'))];
    for (const n of all) {
      const src = n.getAttribute('data-mache-src');
      if (src === null) continue;
      n.setAttribute('src', src);
      n.removeAttribute('data-mache-src');
    }
    // <style> blocks whose /api/assets/ URLs were swapped for data URLs (fonts) get their original CSS back.
    for (const st of [root, ...Array.from(root.querySelectorAll('style[data-mache-css]'))]) {
      const css = st.getAttribute('data-mache-css');
      if (css === null) continue;
      st.textContent = css;
      st.removeAttribute('data-mache-css');
    }
  }

  function serialize(): string {
    const clone = doc.body.cloneNode(true) as HTMLElement;
    restoreAssets(clone);
    clone.querySelectorAll('[data-mache-ui], script[data-mache-bridge]').forEach((n) => n.remove());
    clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    clone.querySelectorAll('[' + MID + ']').forEach((n) => n.removeAttribute(MID));
    return clone.innerHTML.trim();
  }

  /** outerHTML of one element exactly as it is saved to disk (no editor ids, UI nodes or contenteditable). */
  function cleanOuterHtml(el: Element): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-mache-ui], script[data-mache-bridge]').forEach((n) => n.remove());
    restoreAssets(clone);
    for (const n of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
      n.removeAttribute(MID);
      n.removeAttribute('contenteditable');
    }
    return clone.outerHTML;
  }

  // Visual properties copied by "copy style". Layout/position properties stay with the target.
  const STYLE_PROPS = [
    'color', 'background-color', 'background-image', 'font-family', 'font-size', 'font-weight', 'font-style',
    'line-height', 'letter-spacing', 'text-transform', 'text-decoration-line', 'text-align',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-top-style', 'border-top-color', 'border-right-width', 'border-right-style',
    'border-right-color', 'border-bottom-width', 'border-bottom-style', 'border-bottom-color',
    'border-left-width', 'border-left-style', 'border-left-color',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'box-shadow', 'opacity',
  ];

  function computed(el: HTMLElement): CSSStyleDeclaration {
    return (doc.defaultView as Window).getComputedStyle(el);
  }

  function stripMids(el: Element): void {
    el.removeAttribute(MID);
    el.querySelectorAll('[' + MID + ']').forEach((n) => n.removeAttribute(MID));
  }

  /**
   * outerHTML that still looks the same in another frame: the page CSS rules that style this element (or its
   * descendants), its font links, and the values of the CSS variables it uses, set on the root element.
   */
  function portableHtml(el: HTMLElement): string {
    const rules: string[] = [];
    const vars = new Set<string>();
    const matchesTree = (sel: string): boolean => {
      try {
        return el.matches(sel) || el.querySelector(sel) !== null;
      } catch {
        return false;
      }
    };
    const isGlobal = (sel: string) => /(^|,)\s*(html|body|:root|\*)\s*($|,|\{)/i.test(sel);
    const collect = (list: CSSRuleList, out: string[]) => {
      for (const rule of Array.from(list)) {
        const r = rule as CSSRule & { selectorText?: string; cssRules?: CSSRuleList; conditionText?: string };
        if (r.selectorText !== undefined) {
          // Only the selector parts that hit this subtree; global resets stay with the target frame.
          const parts = r.selectorText.split(',').map((p) => p.trim()).filter((p) => !isGlobal(p) && matchesTree(p));
          if (parts.length === 0) continue;
          const body = r.cssText.slice(r.cssText.indexOf('{'));
          out.push(parts.join(', ') + ' ' + body);
          (body.match(/var\(\s*(--[\w-]+)/g) || []).forEach((v) => vars.add(v.replace(/var\(\s*/, '')));
        } else if (r.cssRules && r.conditionText !== undefined) {
          const inner: string[] = [];
          collect(r.cssRules, inner);
          if (inner.length) out.push('@media ' + r.conditionText + ' { ' + inner.join(' ') + ' }');
        } else if (rule.cssText.startsWith('@font-face') || rule.cssText.startsWith('@import')) {
          out.push(rule.cssText);
        }
      }
    };
    for (const sheet of Array.from(doc.styleSheets)) {
      const owner = sheet.ownerNode as Element | null;
      // tokens.css is shared by every frame: no need to carry it.
      if (owner && (owner.id === 'mache-tokens' || owner.hasAttribute('data-mache-ui'))) continue;
      let list: CSSRuleList | null = null;
      try {
        list = sheet.cssRules;
      } catch {
        list = null;
      }
      if (list) collect(list, rules);
    }
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-mache-ui], script[data-mache-bridge]').forEach((n) => n.remove());
    restoreAssets(clone);
    for (const n of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
      n.removeAttribute(MID);
      n.removeAttribute('contenteditable');
    }
    (el.getAttribute('style') || '').match(/var\(\s*(--[\w-]+)/g)?.forEach((v) => vars.add(v.replace(/var\(\s*/, '')));
    // Values from the shared tokens are the same in every frame: only carry the ones this frame changed.
    const tokenVars: Record<string, string> = {};
    const tokensSheet = doc.getElementById('mache-tokens') as HTMLStyleElement | null;
    try {
      for (const rule of Array.from(tokensSheet?.sheet?.cssRules || [])) {
        const st = (rule as CSSStyleRule).style;
        if (!st) continue;
        for (let i = 0; i < st.length; i += 1) {
          const name = st[i];
          if (name.startsWith('--')) tokenVars[name] = st.getPropertyValue(name).trim();
        }
      }
    } catch {
      // no tokens sheet
    }
    const cs = computed(el);
    for (const v of Array.from(vars)) {
      const value = cs.getPropertyValue(v).trim();
      if (value && value !== tokenVars[v] && !clone.style.getPropertyValue(v)) clone.style.setProperty(v, value);
    }
    const links = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'))
      .map((l) => '<link rel="stylesheet" href="' + (l.getAttribute('href') || '').replace(/"/g, '&quot;') + '">')
      .join('');
    const style = rules.length ? '<style>' + rules.join('\n') + '</style>' : '';
    return links + style + clone.outerHTML;
  }

  /** Run one command. Returns the command's result; throws on invalid input. */
  function run(cmd: BridgeCommand): unknown {
    switch (cmd.op) {
      case 'tree':
        return tree();
      case 'serialize':
        return serialize();
      case 'select':
      case 'hover':
        return cmd.mid === null ? null : mustGet(cmd.mid) && cmd.mid;
      case 'select-many':
        return cmd.mids.filter((m) => get(m) !== null);
      case 'find': {
        let el: Element | null = null;
        try {
          el = doc.querySelector(cmd.selector);
        } catch {
          el = null;
        }
        return isLayer(el) ? ensureMid(el) : null;
      }
      case 'set-style': {
        const el = mustGet(cmd.mid);
        for (const [prop, value] of Object.entries(cmd.styles)) {
          if (value === null || value === '') el.style.removeProperty(toKebab(prop));
          else el.style.setProperty(toKebab(prop), value);
        }
        if (el.getAttribute('style') === '') el.removeAttribute('style');
        return cmd.mid;
      }
      case 'set-attr': {
        const el = mustGet(cmd.mid);
        if (/^on/i.test(cmd.name) || cmd.name === MID) throw new Error('Attribute not allowed: ' + cmd.name);
        if (cmd.value === null) el.removeAttribute(cmd.name);
        else if (/^\s*javascript:/i.test(cmd.value)) throw new Error('javascript: URLs are not allowed');
        else el.setAttribute(cmd.name, cmd.value);
        return cmd.mid;
      }
      case 'set-text': {
        const el = mustGet(cmd.mid);
        if (layerChildren(el).length > 0) throw new Error('set-text only works on leaf elements');
        el.textContent = cmd.text;
        return cmd.mid;
      }
      case 'insert': {
        const parent = mustGetParent(cmd.parentMid);
        const tpl = doc.createElement('template');
        tpl.innerHTML = cmd.html;
        sanitize(tpl.content);
        const nodes = Array.from(tpl.content.children);
        if (nodes.length === 0) throw new Error('insert needs at least one element');
        const mids: string[] = [];
        nodes.forEach((node, i) => {
          placeAt(parent, node, cmd.index + i);
          mids.push(ensureMid(node));
        });
        return mids;
      }
      case 'move': {
        const el = mustGet(cmd.mid);
        const parent = mustGetParent(cmd.parentMid);
        if (parent === el || el.contains(parent)) throw new Error('Cannot move an element into itself');
        placeAt(parent, el, cmd.index);
        return cmd.mid;
      }
      case 'remove': {
        mustGet(cmd.mid).remove();
        return cmd.mid;
      }
      case 'duplicate': {
        const el = mustGet(cmd.mid);
        const copy = el.cloneNode(true) as HTMLElement;
        copy.removeAttribute(MID);
        copy.querySelectorAll('[' + MID + ']').forEach((n) => n.removeAttribute(MID));
        el.after(copy);
        return ensureMid(copy);
      }
      case 'wrap': {
        const el = mustGet(cmd.mid);
        const tag = (cmd.tag || 'div').toLowerCase();
        if (!/^[a-z][a-z0-9-]*$/.test(tag) || tag === 'script' || tag === 'style') throw new Error('Bad tag: ' + tag);
        const wrapper = doc.createElement(tag);
        for (const [prop, value] of Object.entries(cmd.styles || {})) wrapper.style.setProperty(toKebab(prop), value);
        el.before(wrapper);
        wrapper.appendChild(el);
        return ensureMid(wrapper);
      }
      case 'set-hidden': {
        const el = mustGet(cmd.mid);
        if (cmd.hidden) el.setAttribute(HIDDEN, '');
        else el.removeAttribute(HIDDEN);
        return cmd.mid;
      }
      case 'rename': {
        const el = mustGet(cmd.mid);
        const name = cmd.name.trim();
        if (name) el.setAttribute(NAME, name);
        else el.removeAttribute(NAME);
        return cmd.mid;
      }
      case 'nav': {
        const el = mustGet(cmd.mid);
        let target: Element | null = null;
        if (cmd.to === 'child') target = layerChildren(el)[0] || null;
        else if (cmd.to === 'parent') target = el.parentElement;
        else {
          const sibs = el.parentElement ? layerChildren(el.parentElement) : [];
          const i = sibs.indexOf(el);
          // Wrap around, like Tab in design tools.
          target = sibs.length > 1 ? sibs[(i + (cmd.to === 'next' ? 1 : sibs.length - 1)) % sibs.length] : null;
        }
        return isLayer(target) ? ensureMid(target) : null;
      }
      case 'outer-html':
        return cmd.portable ? portableHtml(mustGet(cmd.mid)) : cleanOuterHtml(mustGet(cmd.mid));
      case 'measure': {
        const r = mustGet(cmd.mid).getBoundingClientRect();
        return { width: Math.round(r.width), height: Math.round(r.height) };
      }
      case 'get-style': {
        const cs = computed(mustGet(cmd.mid));
        const out: Record<string, string> = {};
        for (const p of STYLE_PROPS) {
          const v = cs.getPropertyValue(p);
          if (v) out[p] = v;
        }
        return out;
      }
      case 'paste-style': {
        const el = mustGet(cmd.mid);
        const cs = computed(el);
        for (const [prop, value] of Object.entries(cmd.styles)) {
          if (!STYLE_PROPS.includes(prop)) continue;
          if (cs.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
        }
        return cmd.mid;
      }
      case 'group': {
        const els = cmd.mids.map(mustGet);
        if (els.length === 0) throw new Error('Nothing to group');
        const parent = els[0].parentElement;
        if (!parent || els.some((e) => e.parentElement !== parent)) throw new Error('Only siblings can be grouped');
        const order = layerChildren(parent);
        els.sort((a, b) => order.indexOf(a) - order.indexOf(b));
        const wrapper = doc.createElement('div');
        wrapper.setAttribute(NAME, 'Group');
        // Keep the layout: in a flex/grid parent the group lays its children out the same way.
        const pcs = computed(parent);
        if (pcs.display.includes('flex')) {
          wrapper.style.display = 'flex';
          wrapper.style.flexDirection = pcs.flexDirection;
          if (pcs.gap && pcs.gap !== 'normal') wrapper.style.gap = pcs.gap;
          if (pcs.alignItems && pcs.alignItems !== 'normal') wrapper.style.alignItems = pcs.alignItems;
          if (pcs.flexWrap === 'wrap') wrapper.style.flexWrap = 'wrap';
        }
        els[0].before(wrapper);
        els.forEach((e) => wrapper.appendChild(e));
        return ensureMid(wrapper);
      }
      case 'ungroup': {
        const el = mustGet(cmd.mid);
        const kids = layerChildren(el);
        if (kids.length === 0) throw new Error('Nothing inside to ungroup');
        el.replaceWith(...Array.from(el.childNodes));
        return kids.map(ensureMid);
      }
      case 'reorder': {
        const el = mustGet(cmd.mid);
        const parent = el.parentElement;
        if (!parent) return cmd.mid;
        const sibs = layerChildren(parent);
        const i = sibs.indexOf(el);
        const to =
          cmd.to === 'front' ? sibs.length - 1 : cmd.to === 'back' ? 0 : cmd.to === 'forward' ? i + 1 : i - 1;
        placeAt(parent, el, Math.max(0, Math.min(to, sibs.length - 1)));
        return cmd.mid;
      }
      case 'insert-after': {
        const tpl = doc.createElement('template');
        tpl.innerHTML = cmd.html;
        sanitize(tpl.content);
        const nodes = Array.from(tpl.content.children);
        if (nodes.length === 0) throw new Error('Nothing to insert');
        nodes.forEach(stripMids);
        const anchor = cmd.mid ? mustGet(cmd.mid) : null;
        if (anchor) anchor.after(...nodes);
        else nodes.forEach((n) => placeAt(doc.body, n, layerChildren(doc.body).length));
        // <style>/<link> travel with pasted content but aren't layers.
        return nodes.filter(isLayer).map(ensureMid);
      }
      default:
        throw new Error('Unknown op');
    }
  }

  /** Replace authored body content in place while preserving Mâché UI overlays and bridge script. */
  function patchBody(html: string): void {
    const keep = Array.from(doc.body.children).filter(
      (n) => n.hasAttribute('data-mache-ui') || n.hasAttribute('data-mache-bridge'),
    );
    const tpl = doc.createElement('template');
    tpl.innerHTML = html;
    tpl.content.querySelectorAll('script').forEach((s) => s.remove());
    doc.body.replaceChildren(tpl.content, ...keep);
  }

  /** Ops that change the document (and so must be saved and re-sent as a tree). */
  function mutates(cmd: BridgeCommand): boolean {
    return ![
      'tree', 'select', 'select-many', 'hover', 'find', 'serialize', 'nav', 'outer-html', 'get-style', 'measure',
    ].includes(cmd.op);
  }

  return { run, mutates, tree, get, ensureMid, selectorFor, serialize, isLayer, cleanOuterHtml, patchBody };
}

export type DomOps = ReturnType<typeof createDomOps>;
