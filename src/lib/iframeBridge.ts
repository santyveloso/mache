import { HIDDEN_LAYER_CSS } from '@shared/constants';
import { createDomOps } from './domOps';

// Serialized once: the DOM ops run inside every frame iframe (see domOps.ts for the self-containment rule).
const DOM_OPS_SOURCE = createDomOps.toString();

export function buildFrameSrcDoc(
  frameId: string,
  tokens: string,
  html: string,
  hasShader: boolean,
  revealNonce = 0,
): string {
  const safeId = JSON.stringify(frameId);
  const shouldReveal = revealNonce > 0;
  const bridgeScript = `
<script>
(function() {
  const FRAME_ID = ${safeId};
  const ops = (${DOM_OPS_SOURCE})(document);
  let inspectEnabled = false;
  let hoveredEl = null;
  let selectedEl = null;

  const hoverBox = document.createElement('div');
  hoverBox.setAttribute('data-mache-ui', '1');
  Object.assign(hoverBox.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: '2147483646',
    border: '1.5px solid #d94e28', background: 'rgba(217,78,40,0.06)',
    display: 'none', borderRadius: '3px', transition: 'all 45ms linear'
  });

  const label = document.createElement('div');
  label.setAttribute('data-mache-ui', '1');
  Object.assign(label.style, {
    position: 'absolute', top: '-20px', left: '-1px',
    background: '#d94e28', color: '#fff', fontSize: '10px',
    fontFamily: 'ui-monospace, monospace', padding: '1px 5px',
    borderRadius: '3px', whiteSpace: 'nowrap', lineHeight: '14px'
  });
  hoverBox.appendChild(label);

  const selectBox = document.createElement('div');
  selectBox.setAttribute('data-mache-ui', '1');
  Object.assign(selectBox.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: '2147483645',
    border: '2px solid #d94e28', display: 'none', borderRadius: '3px',
    boxShadow: '0 0 0 2px rgba(217,78,40,0.18)'
  });

  // Extra selected elements (Shift+click), drawn with lighter boxes. selectedEl stays the primary one.
  let extraEls = [];
  const extraBoxes = [];
  function drawExtras() {
    extraEls = extraEls.filter((el) => document.body.contains(el) && el !== selectedEl);
    while (extraBoxes.length < extraEls.length) {
      const b = document.createElement('div');
      b.setAttribute('data-mache-ui', '1');
      Object.assign(b.style, {
        position: 'fixed', pointerEvents: 'none', zIndex: '2147483645',
        border: '1.5px dashed #d94e28', display: 'none', borderRadius: '3px'
      });
      document.body.appendChild(b);
      extraBoxes.push(b);
    }
    extraBoxes.forEach((b, i) => positionBox(b, extraEls[i] || null));
  }
  function emitMulti() {
    drawExtras();
    const mids = selectedEl ? [selectedEl, ...extraEls].map((el) => ops.ensureMid(el)) : [];
    window.parent.postMessage({ type: 'mache:multi-selected', frameId: FRAME_ID, mids }, '*');
  }

  function mountUi() {
    if (!document.body.contains(selectBox)) document.body.appendChild(selectBox);
    if (!document.body.contains(hoverBox)) document.body.appendChild(hoverBox);
    extraBoxes.forEach((b) => { if (!document.body.contains(b)) document.body.appendChild(b); });
  }

  function runDraftReveal() {
    const preHide = document.getElementById('mache-prehide');

    // Collect meaningful structural & leaf elements in real DOM order
    const all = Array.from(document.body.querySelectorAll('*')).filter((el) => {
      if (isUi(el)) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 2) return false;
      return r.top < window.innerHeight * 1.5;
    });

    // Separate full-canvas root wrapper vs individual blocks/leaves
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const items = [];
    for (const el of all) {
      const r = el.getBoundingClientRect();
      const coversViewport = r.width >= vw * 0.92 && r.height >= vh * 0.85;
      const childEls = Array.from(el.children).filter((c) => !isUi(c));
      const hasDirectText = Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0
      );
      const isVisualBlock =
        hasDirectText ||
        childEls.length === 0 ||
        ['HEADER', 'NAV', 'FOOTER', 'BUTTON', 'A', 'FORM', 'INPUT', 'IMG', 'SVG', 'LI'].includes(el.tagName) ||
        (el.tagName === 'DIV' && childEls.length <= 4 && !coversViewport && r.height < vh * 0.55 && r.height >= 24);

      if (!coversViewport && isVisualBlock) {
        items.push(el);
      }
    }

    // Remove redundant parent wrappers that strictly match a single child's bounds
    const filtered = items.filter((el) => {
      const r = el.getBoundingClientRect();
      const childEls = Array.from(el.children).filter((c) => !isUi(c));
      if (childEls.length === 1 && items.includes(childEls[0])) {
        const cr = childEls[0].getBoundingClientRect();
        if (Math.abs(r.width - cr.width) < 4 && Math.abs(r.height - cr.height) < 4) return false;
      }
      return true;
    });

    // Sort top-to-bottom, left-to-right (natural drafting order)
    filtered.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return Math.abs(ra.top - rb.top) > 12 ? ra.top - rb.top : ra.left - rb.left;
    });

    const targets = filtered.slice(0, 32);

    const draftLayer = document.createElement('div');
    draftLayer.setAttribute('data-mache-ui', '1');
    Object.assign(draftLayer.style, {
      position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483644', overflow: 'hidden'
    });
    document.body.appendChild(draftLayer);

    // Save & hide each target element before removing the pre-paint veil
    const saved = targets.map((el) => ({
      el,
      opacity: el.style.opacity,
      transform: el.style.transform,
      transition: el.style.transition
    }));

    for (const { el } of saved) {
      el.style.transition = 'none';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px) scale(0.985)';
    }

    // Fade in the canvas surface / background first
    document.body.style.transition = 'none';
    document.body.style.opacity = '0';
    if (preHide) preHide.remove();
    void document.body.offsetHeight;
    document.body.style.transition = 'opacity 260ms cubic-bezier(0.22, 1, 0.36, 1)';
    document.body.style.opacity = '1';

    if (targets.length === 0) {
      setTimeout(() => {
        document.body.style.transition = '';
        document.body.style.opacity = '';
        draftLayer.remove();
      }, 300);
      return;
    }

    // Pacing: slower per item when there are few elements so you really see each piece build
    const stepMs = targets.length <= 6 ? 190 : Math.max(55, Math.min(130, Math.round(1350 / targets.length)));

    saved.forEach(({ el, opacity, transform, transition }, i) => {
      setTimeout(() => {
        const r = el.getBoundingClientRect();

        // Crisp Paper-style blue bounding box around this element
        const box = document.createElement('div');
        box.setAttribute('data-mache-ui', '1');
        Object.assign(box.style, {
          position: 'fixed',
          left: (r.left - 1) + 'px',
          top: (r.top - 1) + 'px',
          width: Math.max(6, r.width + 2) + 'px',
          height: Math.max(4, r.height + 2) + 'px',
          border: '1px solid rgba(59, 130, 246, 0.9)',
          background: 'rgba(59, 130, 246, 0.08)',
          borderRadius: '2px',
          opacity: '0',
          transform: 'scale(0.985)',
          transition: 'opacity 140ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
        });
        draftLayer.appendChild(box);
        void box.offsetHeight;
        box.style.opacity = '1';
        box.style.transform = 'scale(1)';

        // Reveal the element inside its bounding box
        el.style.transition = 'opacity 280ms cubic-bezier(0.22, 1, 0.36, 1), transform 340ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.opacity = opacity || '1';
        el.style.transform = transform || 'none';

        // Keep the bounding box briefly so multiple active boxes overlap gracefully, then dissolve
        setTimeout(() => {
          box.style.transition = 'opacity 360ms ease';
          box.style.opacity = '0';
          setTimeout(() => box.remove(), 380);
        }, 420);

        setTimeout(() => {
          el.style.opacity = opacity;
          el.style.transform = transform;
          el.style.transition = transition;
        }, 380);
      }, 140 + i * stepMs);
    });

    setTimeout(() => {
      document.body.style.transition = '';
      document.body.style.opacity = '';
      draftLayer.remove();
    }, 1050 + targets.length * stepMs);
  }

  let treeTimer = null;
  function emitTree() {
    if (treeTimer) clearTimeout(treeTimer);
    treeTimer = setTimeout(() => {
      window.parent.postMessage({ type: 'mache:tree', frameId: FRAME_ID, nodes: ops.tree() }, '*');
      emitLinks();
    }, 30);
  }

  // Flow links: where each linked element sits in the frame (document coordinates), for the canvas arrows.
  function emitLinks() {
    const links = Array.from(document.querySelectorAll('[data-link]'))
      .filter((el) => !isUi(el) && !el.closest('[data-mache-hidden]'))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          target: el.getAttribute('data-link'),
          x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY),
          w: Math.round(r.width), h: Math.round(r.height)
        };
      });
    window.parent.postMessage({ type: 'mache:links', frameId: FRAME_ID, links }, '*');
  }
  window.addEventListener('load', () => setTimeout(emitLinks, 200));

  // Uploaded images (/api/assets/…): a sandboxed frame can't fetch from localhost, so the editor sends them as
  // data URLs. The original URL stays in data-mache-src and is what gets saved.
  const assetCache = {};
  function resolveAssets(root) {
    const imgs = Array.from((root || document).querySelectorAll('img[src*="/api/assets/"]'));
    const wanted = [];
    for (const img of imgs) {
      const src = img.getAttribute('src');
      if (!src || src.startsWith('data:')) continue;
      const key = src.slice(src.indexOf('/api/assets/'));
      if (assetCache[key]) {
        img.setAttribute('data-mache-src', src);
        img.setAttribute('src', assetCache[key]);
      } else if (!wanted.includes(key)) {
        wanted.push(key);
      }
    }
    // Fonts and backgrounds in <style> (e.g. extracted @font-face rules) point at /api/assets too.
    for (const st of Array.from((root || document).querySelectorAll('style:not([data-mache-ui])'))) {
      const css = st.textContent || '';
      if (!css.includes('/api/assets/')) continue;
      let next = css;
      for (const m of css.matchAll(new RegExp('/api/assets/[A-Za-z0-9_.-]+', 'g'))) {
        const key = m[0];
        if (assetCache[key]) next = next.split(key).join(assetCache[key]);
        else if (!wanted.includes(key)) wanted.push(key);
      }
      if (next !== css) {
        if (!st.hasAttribute('data-mache-css')) st.setAttribute('data-mache-css', css);
        st.textContent = next;
      }
    }
    if (wanted.length) window.parent.postMessage({ type: 'mache:resolve-assets', frameId: FRAME_ID, urls: wanted }, '*');
  }
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes' || r.addedNodes.length) { resolveAssets(document); return; }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => resolveAssets(document));
  else resolveAssets(document);

  // Files dropped on a frame that's being inspected: hand them to the editor (never let the iframe open them).
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
    if (files.length === 0) return;
    e.preventDefault();
    window.parent.postMessage({ type: 'mache:drop-files', frameId: FRAME_ID, files }, '*');
  });

  // Play / Present: clicking a linked element asks the editor to go to that frame.
  document.addEventListener('click', (e) => {
    if (inspectEnabled) return;
    const el = e.target && e.target.closest ? e.target.closest('[data-link]') : null;
    if (!el) return;
    e.preventDefault();
    window.parent.postMessage({ type: 'mache:navigate', frameId: FRAME_ID, target: el.getAttribute('data-link') }, '*');
  });

  function emitHtml() {
    window.parent.postMessage({ type: 'mache:html-updated', frameId: FRAME_ID, html: ops.serialize() }, '*');
  }

  function boot() {
    mountUi();
    emitTree();
    if (${shouldReveal ? 'true' : 'false'} && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      requestAnimationFrame(() => runDraftReveal());
    } else {
      const preHide = document.getElementById('mache-prehide');
      if (preHide) preHide.remove();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  function isUi(el) {
    return !el || el.nodeType !== 1 || el.hasAttribute('data-mache-ui') || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el === document.body || el === document.documentElement;
  }

  function getSelector(el) {
    return ops.selectorFor(el);
  }

  function rgbToHex(val) {
    const m = String(val || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return val || '';
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return 'transparent';
    return '#' + [m[1], m[2], m[3]].map(n => parseInt(n, 10).toString(16).padStart(2, '0')).join('');
  }

  function positionBox(box, el) {
    if (!el || !document.body.contains(el)) { box.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function emitSelection(el) {
    if (!el) {
      window.parent.postMessage({ type: 'mache:element-selected', frameId: FRAME_ID, element: null }, '*');
      return;
    }
    const cs = getComputedStyle(el);
    const hasChildElements = Array.from(el.children).some(c => !c.hasAttribute('data-mache-ui'));
    const isLeafText = !hasChildElements && el.tagName !== 'IMG' && el.tagName !== 'SVG';
    window.parent.postMessage({
      type: 'mache:element-selected',
      frameId: FRAME_ID,
      element: {
        frameId: FRAME_ID,
        mid: ops.ensureMid(el),
        selector: getSelector(el),
        html: (() => { const h = ops.cleanOuterHtml(el); return h.length <= 12000 ? h : undefined; })(),
        tag: el.tagName.toLowerCase(),
        link: el.getAttribute('data-link') || undefined,
        text: isLeafText ? el.textContent : null,
        isLeafText,
        styles: {
          color: rgbToHex(cs.color),
          backgroundColor: rgbToHex(cs.backgroundColor),
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          lineHeight: cs.lineHeight,
          letterSpacing: cs.letterSpacing,
          padding: cs.padding,
          borderRadius: cs.borderRadius,
          opacity: cs.opacity
        }
      }
    }, '*');
  }

  document.addEventListener('mousemove', (e) => {
    if (!inspectEnabled) return;
    const el = e.target;
    if (isUi(el) || el === selectedEl) { hoverBox.style.display = 'none'; hoveredEl = null; return; }
    hoveredEl = el;
    const r = el.getBoundingClientRect();
    label.textContent = el.tagName.toLowerCase() + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    positionBox(hoverBox, el);
  }, true);

  document.addEventListener('mouseleave', () => {
    hoverBox.style.display = 'none';
  });

  document.addEventListener('click', (e) => {
    if (!inspectEnabled) return;
    const el = e.target;
    if (isUi(el)) return;
    if (el.isContentEditable) return;
    e.preventDefault();
    e.stopPropagation();
    hoverBox.style.display = 'none';
    if (e.shiftKey && selectedEl && el !== selectedEl) {
      // Shift+click toggles extra elements in the selection.
      const i = extraEls.indexOf(el);
      if (i >= 0) extraEls.splice(i, 1);
      else extraEls.push(el);
      emitMulti();
      return;
    }
    selectedEl = el;
    extraEls = [];
    positionBox(selectBox, el);
    emitSelection(el);
    emitMulti();
  }, true);

  document.addEventListener('contextmenu', (e) => {
    if (!inspectEnabled) return;
    const el = e.target;
    if (isUi(el)) return;
    e.preventDefault();
    if (el !== selectedEl && !extraEls.includes(el)) {
      selectedEl = el;
      extraEls = [];
      positionBox(selectBox, el);
      emitSelection(el);
      emitMulti();
    }
    window.parent.postMessage({ type: 'mache:contextmenu', frameId: FRAME_ID, x: e.clientX, y: e.clientY }, '*');
  }, true);

  document.addEventListener('dblclick', (e) => {
    if (!inspectEnabled) return;
    const el = e.target;
    if (isUi(el)) return;
    const hasChildElements = Array.from(el.children).some(c => !c.hasAttribute('data-mache-ui'));
    if (hasChildElements) return;
    e.preventDefault();
    e.stopPropagation();
    el.setAttribute('contenteditable', 'true');
    el.focus();
    const finish = () => {
      el.removeAttribute('contenteditable');
      el.removeEventListener('blur', finish);
      positionBox(selectBox, el);
      emitSelection(el);
      emitHtml();
      emitTree();
    };
    el.addEventListener('blur', finish);
  }, true);

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      window.parent.postMessage({ type: 'mache:shortcut', frameId: FRAME_ID, action: e.shiftKey ? 'redo' : 'undo' }, '*');
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      window.parent.postMessage({ type: 'mache:shortcut', frameId: FRAME_ID, action: 'redo' }, '*');
    } else if (!inspectEnabled && (e.key === 'Escape' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !mod) {
      // Present / Play: let the editor leave or step through screens even with focus inside the frame.
      window.parent.postMessage({ type: 'mache:key', frameId: FRAME_ID, key: e.key, code: e.code, mod: false, shift: e.shiftKey, alt: e.altKey }, '*');
    } else if (inspectEnabled) {
      // Element shortcuts are handled by the editor: forward them when focus is inside the frame.
      const k = e.key;
      const plain = ['Delete', 'Backspace', 'Enter', 'Tab', 'Escape'].includes(k);
      const withMod = mod && ['d', 'c', 'v', 'g', 'j', 'k', ']', '[', '}', '{', '≠', '“', '‘'].includes(k.toLowerCase());
      if (plain || withMod || (mod && e.code && ['KeyC', 'KeyV', 'KeyG', 'BracketLeft', 'BracketRight'].includes(e.code))) {
        e.preventDefault();
        window.parent.postMessage({
          type: 'mache:key', frameId: FRAME_ID,
          key: k, code: e.code, mod: mod, shift: e.shiftKey, alt: e.altKey
        }, '*');
      }
    }
  });

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (e.source !== window.parent || !msg || msg.frameId !== FRAME_ID) return;
    if (msg.type === 'mache:stream-html' && typeof msg.html === 'string') {
      // Streaming preview: swap the body content in place (no reload, no flash). The browser repairs the
      // unfinished markup; UI overlays and this script stay.
      ops.patchBody(msg.html);
      return;
    }
    if (msg.type === 'mache:patch-html' && typeof msg.html === 'string') {
      // Live AI / revert patch: swap authored body DOM in place without reloading the iframe.
      const prevSel = inspectEnabled && selectedEl && document.body.contains(selectedEl) ? getSelector(selectedEl) : null;
      ops.patchBody(msg.html);
      resolveAssets(document);
      hoverBox.style.display = 'none';
      hoveredEl = null;
      extraEls = [];
      drawExtras();
      if (prevSel) {
        let nextEl = null;
        try { nextEl = document.querySelector(prevSel); } catch {}
        if (nextEl && ops.isLayer(nextEl)) {
          selectedEl = nextEl;
          positionBox(selectBox, selectedEl);
          emitSelection(selectedEl);
          emitMulti();
        } else {
          selectedEl = null;
          selectBox.style.display = 'none';
          emitSelection(null);
          emitMulti();
        }
      } else if (selectedEl) {
        selectedEl = null;
        selectBox.style.display = 'none';
        emitSelection(null);
        emitMulti();
      }
      emitTree();
      return;
    }
    if (msg.type === 'mache:assets' && msg.map) {
      Object.assign(assetCache, msg.map);
      resolveAssets(document);
      return;
    }
    if (msg.type === 'mache:set-inspect') {
      inspectEnabled = Boolean(msg.enabled);
      if (!inspectEnabled) {
        hoverBox.style.display = 'none';
        selectBox.style.display = 'none';
        selectedEl = null;
        extraEls = [];
        drawExtras();
      }
    } else if (msg.type === 'mache:apply-style' && msg.selector) {
      const el = document.querySelector(msg.selector);
      if (!el) return;
      for (const [k, v] of Object.entries(msg.styles || {})) {
        el.style[k] = v;
      }
      if (typeof msg.text === 'string') {
        el.textContent = msg.text;
      }
      positionBox(selectBox, el);
      emitSelection(el);
      emitHtml();
      emitTree();
    } else if (msg.type === 'mache:cmd' && msg.cmd && typeof msg.id === 'string') {
      runCommand(msg.id, msg.cmd);
    }
  });

  function runCommand(id, cmd) {
    try {
      const result = ops.run(cmd);
      if (cmd.op === 'hover') {
        const el = cmd.mid ? ops.get(cmd.mid) : null;
        if (el && el !== selectedEl) {
          const r = el.getBoundingClientRect();
          label.textContent = el.tagName.toLowerCase() + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
          positionBox(hoverBox, el);
          if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } else {
          hoverBox.style.display = 'none';
        }
      }
      if (cmd.op === 'select') {
        selectedEl = cmd.mid ? ops.get(cmd.mid) : null;
        extraEls = [];
        positionBox(selectBox, selectedEl);
        emitSelection(selectedEl);
        emitMulti();
        if (selectedEl) {
          const r = selectedEl.getBoundingClientRect();
          if (r.bottom < 0 || r.top > window.innerHeight) selectedEl.scrollIntoView({ block: 'nearest' });
        }
      }
      if (cmd.op === 'select-many') {
        const els = result.map((m) => ops.get(m)).filter(Boolean);
        selectedEl = els[0] || null;
        extraEls = els.slice(1);
        positionBox(selectBox, selectedEl);
        emitSelection(selectedEl);
        emitMulti();
      }
      if (ops.mutates(cmd)) {
        if (selectedEl && !document.body.contains(selectedEl)) {
          selectedEl = null;
          emitSelection(null);
        }
        positionBox(selectBox, selectedEl);
        if (selectedEl) emitSelection(selectedEl);
        emitMulti();
        emitHtml();
        emitTree();
      }
      window.parent.postMessage({ type: 'mache:result', frameId: FRAME_ID, id, ok: true, result }, '*');
    } catch (err) {
      const error = err && err.message ? err.message : String(err);
      window.parent.postMessage({ type: 'mache:result', frameId: FRAME_ID, id, ok: false, error }, '*');
    }
  }
})();
</script>`;

  const taggedScript = bridgeScript.replace('<script>', '<script data-mache-bridge="1">');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    ${typeof window !== 'undefined' ? `<base href="${window.location.origin}/" />` : ''}
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
    <style data-mache-ui="1">${HIDDEN_LAYER_CSS}</style>
    <style id="mache-tokens">${tokens}${hasShader ? '\nhtml, body { background: transparent !important; }' : ''}</style>
    ${shouldReveal ? '<style id="mache-prehide" data-mache-ui="1">body { opacity: 0; }</style>' : ''}
  </head>
  <body>${html}${shouldReveal ? `<!-- r:${revealNonce} -->` : ''}${taggedScript}</body>
</html>`;
}
