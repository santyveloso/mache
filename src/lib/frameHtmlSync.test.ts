import { describe, expect, it } from 'vitest';
import { createFrameHtmlSyncState, reconcileFrameHtml } from './frameHtmlSync';

const BASE_ENV = {
  tokens: ':root{--accent:#d94e28}',
  hasShader: false,
  revealNonce: 0,
  historyVersion: 0,
};

describe('reconcileFrameHtml', () => {
  it('applies AI edits via live patch without changing srcDocHtml, and forces reload on undo back to H0', () => {
    let state = createFrameHtmlSyncState({ frameHtml: '<h1>V0</h1>', ...BASE_ENV });

    // AI edit arrives while iframe is loaded -> live patch, srcDocHtml stays V0
    const ai = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<h1>V1</h1>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(ai.decision).toEqual({ kind: 'patch', html: '<h1>V1</h1>', clearSelf: false });
    expect(ai.nextState.srcDocHtml).toBe('<h1>V0</h1>');
    expect(ai.nextState.liveHtml).toBe('<h1>V1</h1>');
    state = ai.nextState;

    // Undo (historyVersion increments, frameHtml returns to V0 == srcDocHtml!) -> MUST force reload via reloadNonce
    const undone = reconcileFrameHtml(state, {
      ...BASE_ENV,
      historyVersion: 1,
      frameHtml: '<h1>V0</h1>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(undone.decision).toEqual({ kind: 'reload', clearSelf: false });
    expect(undone.nextState.reloadNonce).toBe(1);
    expect(undone.nextState.srcDocHtml).toBe('<h1>V0</h1>');
    expect(undone.nextState.liveHtml).toBe('<h1>V0</h1>');
    state = undone.nextState;

    // Redo back to V1 -> reloads to V1
    const redone = reconcileFrameHtml(state, {
      ...BASE_ENV,
      historyVersion: 2,
      frameHtml: '<h1>V1</h1>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(redone.decision).toEqual({ kind: 'reload', clearSelf: false });
    expect(redone.nextState.srcDocHtml).toBe('<h1>V1</h1>');
    expect(redone.nextState.liveHtml).toBe('<h1>V1</h1>');
  });

  it('streams intermediate patches live, treats matching final upsert as 0ms noop, and reverts cleanly on abort', () => {
    let state = createFrameHtmlSyncState({ frameHtml: '<p>A</p>', ...BASE_ENV });

    // Stream patch 1
    const p1 = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>A</p>',
      livePatchHtml: '<p>B</p>',
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(p1.decision).toEqual({ kind: 'patch', html: '<p>B</p>', clearSelf: false });
    state = p1.nextState;

    // Final upsert matches streamed HTML -> 0ms noop
    const finalMatch = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>B</p>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(finalMatch.decision).toEqual({ kind: 'noop', clearSelf: false });
    state = finalMatch.nextState;

    // Next edit streams a partial patch then aborts -> live patch restores <p>B</p>
    const p2 = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>B</p>',
      livePatchHtml: '<p>C-partial</p>',
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(p2.decision).toEqual({ kind: 'patch', html: '<p>C-partial</p>', clearSelf: false });
    state = p2.nextState;

    const aborted = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>B</p>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(aborted.decision).toEqual({ kind: 'patch', html: '<p>B</p>', clearSelf: false });
  });

  it('skips reload on unrelated frame when another frame undoes, and syncs latest liveHtml when tokens change', () => {
    let state = createFrameHtmlSyncState({ frameHtml: '<div>V0</div>', ...BASE_ENV });

    // Live patch to V1
    state = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<div>V1</div>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    }).nextState;

    // History jump on another frame: this frame is still V1 -> noop
    const otherUndo = reconcileFrameHtml(state, {
      ...BASE_ENV,
      historyVersion: 1,
      frameHtml: '<div>V1</div>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(otherUndo.decision).toEqual({ kind: 'noop', clearSelf: false });
    state = otherUndo.nextState;

    // Tokens change -> must reload with V1, NOT stale srcDocHtml V0
    const tokenChange = reconcileFrameHtml(state, {
      ...BASE_ENV,
      historyVersion: 1,
      tokens: ':root{--accent:#000}',
      frameHtml: '<div>V1</div>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(tokenChange.decision).toEqual({ kind: 'reload', clearSelf: false });
    expect(tokenChange.nextState.srcDocHtml).toBe('<div>V1</div>');
  });

  it('handles self-edit echo, review revert, explicit reveal replay, and script fallback', () => {
    let state = createFrameHtmlSyncState({ frameHtml: '<p>0</p>', ...BASE_ENV });

    // In-frame edit echo -> noop, updates liveHtml
    const selfEdit = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>self</p>',
      livePatchHtml: undefined,
      lastSelfHtml: '<p>self</p>',
      iframeLoaded: true,
    });
    expect(selfEdit.decision).toEqual({ kind: 'noop', clearSelf: false });
    expect(selfEdit.nextState.liveHtml).toBe('<p>self</p>');
    state = selfEdit.nextState;

    // Review revert back to <p>0</p> without historyVersion bump -> live patch & clearSelf
    const revert = reconcileFrameHtml(state, {
      ...BASE_ENV,
      frameHtml: '<p>0</p>',
      livePatchHtml: undefined,
      lastSelfHtml: '<p>self</p>',
      iframeLoaded: true,
    });
    expect(revert.decision).toEqual({ kind: 'patch', html: '<p>0</p>', clearSelf: true });
    state = revert.nextState;

    // Explicit triggerReveal -> reload
    const reveal = reconcileFrameHtml(state, {
      ...BASE_ENV,
      revealNonce: 12345,
      frameHtml: '<p>0</p>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(reveal.decision).toEqual({ kind: 'reload', clearSelf: false });
    state = reveal.nextState;

    // Script-bearing HTML -> falls back to srcDoc reload
    const withScript = reconcileFrameHtml(state, {
      ...BASE_ENV,
      revealNonce: 12345,
      frameHtml: '<div>hi</div><script>console.log(1)</script>',
      livePatchHtml: undefined,
      lastSelfHtml: undefined,
      iframeLoaded: true,
    });
    expect(withScript.decision).toEqual({ kind: 'reload', clearSelf: false });
  });
});
