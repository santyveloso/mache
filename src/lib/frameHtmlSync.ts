/**
 * Pure reconciliation state machine for `FrameSurfaceIframe`.
 *
 * Tracks both the HTML baked into `srcDoc` (`srcDocHtml`) and the HTML currently displayed in the
 * iframe's live DOM (`liveHtml`, which can diverge via in-frame edits or live AI DOM patches).
 *
 * Keeping this pure lets `FrameSurfaceIframe` compute `srcDoc` deterministically under React 19
 * StrictMode while guaranteeing:
 * - AI edits and streaming patches mutate the live DOM without reloading the iframe.
 * - Final `frame:upsert` matching the last streamed patch is a 0ms no-op.
 * - Undo/redo (`historyVersion` jump) always re-renders the frame via `srcDoc` reload when its
 *   displayed DOM differs from the target snapshot, even if the target equals the old `srcDocHtml`.
 * - Token/shader changes and explicit `triggerReveal` always reload using the latest HTML.
 */

export interface FrameHtmlSyncState {
  srcDocHtml: string;
  liveHtml: string;
  reloadNonce: number;
  lastHistoryVersion: number;
  lastRevealNonce: number;
  lastTokens: string;
  lastHasShader: boolean;
}

export interface FrameHtmlSyncInput {
  frameHtml: string;
  /** Preview HTML from an in-progress streaming edit, if any. */
  livePatchHtml: string | undefined;
  /** Last HTML self-reported by this iframe via `mache:html-updated`, if any. */
  lastSelfHtml: string | undefined;
  historyVersion: number;
  revealNonce: number;
  tokens: string;
  hasShader: boolean;
  iframeLoaded: boolean;
}

export type FrameHtmlSyncDecision =
  | { kind: 'noop'; clearSelf: boolean }
  | { kind: 'patch'; html: string; clearSelf: boolean }
  | { kind: 'reload'; clearSelf: boolean };

export function createFrameHtmlSyncState(init: {
  frameHtml: string;
  historyVersion: number;
  revealNonce: number;
  tokens: string;
  hasShader: boolean;
}): FrameHtmlSyncState {
  return {
    srcDocHtml: init.frameHtml,
    liveHtml: init.frameHtml,
    reloadNonce: 0,
    lastHistoryVersion: init.historyVersion,
    lastRevealNonce: init.revealNonce,
    lastTokens: init.tokens,
    lastHasShader: init.hasShader,
  };
}

export function reconcileFrameHtml(
  prev: FrameHtmlSyncState,
  input: FrameHtmlSyncInput,
): { nextState: FrameHtmlSyncState; decision: FrameHtmlSyncDecision } {
  const effectiveHtml = input.livePatchHtml ?? input.frameHtml;
  const isHistoryJump = input.historyVersion !== prev.lastHistoryVersion;
  const isNewReveal = input.revealNonce > 0 && input.revealNonce !== prev.lastRevealNonce;
  const envChanged = input.tokens !== prev.lastTokens || input.hasShader !== prev.lastHasShader;
  const hasScript = /<script\b/i.test(effectiveHtml);
  const clearSelf = input.lastSelfHtml !== undefined && input.lastSelfHtml !== effectiveHtml;

  const base: FrameHtmlSyncState = {
    ...prev,
    lastHistoryVersion: input.historyVersion,
    lastRevealNonce: input.revealNonce,
    lastTokens: input.tokens,
    lastHasShader: input.hasShader,
  };

  // 1. Undo / Redo: always re-render cleanly when this frame's live DOM differs from the target snapshot.
  if (isHistoryJump) {
    const domDiffers = prev.liveHtml !== effectiveHtml || clearSelf;
    if (!domDiffers && !envChanged && !isNewReveal) {
      return { nextState: base, decision: { kind: 'noop', clearSelf } };
    }
    const needsNonceBump = effectiveHtml === prev.srcDocHtml && !envChanged && !isNewReveal;
    return {
      nextState: {
        ...base,
        srcDocHtml: effectiveHtml,
        liveHtml: effectiveHtml,
        reloadNonce: needsNonceBump ? prev.reloadNonce + 1 : prev.reloadNonce,
      },
      decision: { kind: 'reload', clearSelf },
    };
  }

  // 2. Explicit reveal replay, tokens/shader change, script-bearing HTML, or pre-load update: reload via srcDoc.
  if (
    isNewReveal ||
    envChanged ||
    (hasScript && effectiveHtml !== prev.liveHtml) ||
    (!input.iframeLoaded && effectiveHtml !== prev.srcDocHtml)
  ) {
    const needsNonceBump = effectiveHtml === prev.srcDocHtml && prev.liveHtml !== effectiveHtml && !isNewReveal && !envChanged;
    return {
      nextState: {
        ...base,
        srcDocHtml: effectiveHtml,
        liveHtml: effectiveHtml,
        reloadNonce: needsNonceBump ? prev.reloadNonce + 1 : prev.reloadNonce,
      },
      decision: { kind: 'reload', clearSelf },
    };
  }

  // 3. Echo of an in-frame edit (inspect/quickEdit): live DOM already matches.
  if (input.livePatchHtml === undefined && input.lastSelfHtml !== undefined && input.lastSelfHtml === input.frameHtml) {
    return {
      nextState: { ...base, liveHtml: input.frameHtml },
      decision: { kind: 'noop', clearSelf: false },
    };
  }

  // 4. Live DOM already displays effectiveHtml (e.g. final frame:upsert matching last streamed patch).
  if (effectiveHtml === prev.liveHtml) {
    return {
      nextState: base,
      decision: { kind: 'noop', clearSelf },
    };
  }

  // 5. External/AI update or streaming patch/abort: mutate live DOM in place without reloading the iframe.
  return {
    nextState: { ...base, liveHtml: effectiveHtml },
    decision: { kind: 'patch', html: effectiveHtml, clearSelf },
  };
}
