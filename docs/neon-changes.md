# NEON_CHANGES.md

Local, zero-extra-cost latency optimizations implemented on top of lean `command-code` mode. No provider/model changes, no speculative AI calls, `cc-mod/lean.ts` and `src/lib/quickEdit.ts` untouched.

## Changes

### 1. Live iframe DOM patching + off-critical-path disk saves (with undo/redo safety)
- **Files**: `src/lib/domOps.ts`, `src/lib/iframeBridge.ts`, `src/lib/frameHtmlSync.ts` (+ `frameHtmlSync.test.ts`), `src/components/Canvas.tsx`, `src/store/canvasStore.ts`, `src/App.tsx`, `server/storage.ts` (+ `storage.test.ts`), `server/reviews.ts`, `server/index.ts`, `shared/types.ts`
- **What it does**:
  - Replaces authored body DOM in place via `mache:patch-html` (`ops.patchBody`) on AI edits, streaming patches, and review reverts instead of reloading the entire `srcDoc` iframe (and stops running the ~1s `runDraftReveal` blank veil on edits to existing frames, keeping it only for brand-new agent frames, taste reveals, and manual replay). Preserves `data-mache-ui`/bridge nodes, resolves assets, re-selects the inspected element if still present, and refreshes the layer tree.
  - Pure `reconcileFrameHtml` state machine tracks `srcDocHtml` vs `liveHtml`: undo/redo (`historyVersion` jump) always forces a clean `srcDoc` reload when `liveHtml` differs (bumping a reload nonce when reverting back to the original `srcDocHtml`), token/shader changes sync `srcDocHtml` to `liveHtml`, script-bearing HTML falls back to `srcDoc` reload, and pending debounced manual saves are cancelled on history jumps.
  - `FileStorage.updateFrameDeferred` updates in-memory state immediately so `frame:upsert` broadcasts at ~0 ms disk wait, while queueing writes strictly on `writeQueue` (plus `SIGINT`/`SIGTERM` flush) so no write is lost or reordered. HTML-only `updateFrame` skips rewriting `canvas.json`. `addReview` and `appendPerfLog` run off the critical path (with serialized `.mache-reviews.json` writes).
- **Expected savings**: **~110–170 ms** per edit (iframe reload/re-parse/paint + synchronous `canvas.json`/frame/review/perf disk I/O), plus removal of the ~1s `runDraftReveal` fade-in delay on existing-frame edits.
- **Risks**:
  - *Correctness/undo*: Covered by unit tests (`frameHtmlSync.test.ts`, `domOps.test.ts`, `storage.test.ts`), but live-DOM patching relies on `mache:patch-html` keeping `liveHtml` in sync with browser DOM; frames with `<script>` fall back to full reload. Deferred disk writes can only be lost on a hard `SIGKILL`/power cut during the ~5–15 ms write window.

### 2. Stream-apply find/replace patches as each closes
- **Files**: `server/streamParse.ts` (+ `streamParse.test.ts`), `server/index.ts`, `shared/types.ts`, `src/store/canvasStore.ts`, `src/components/Canvas.tsx`
- **What it does**:
  - `parseStreamingEdits` incrementally parses completed `{find, replace}` objects from the top-level `"edits"` array in the model's NDJSON stream.
  - As soon as each edit's closing `}` arrives, `createStreamSession` runs `scopeEdits` against the original frame/target, applies it to a working HTML copy, and broadcasts `frame:live-patch` with 0 ms throttle.
  - When final `frame:upsert` arrives with matching HTML, `reconcileFrameHtml` treats it as a 0 ms no-op (no double paint, single undo entry). If the run errors or produces no frame edit, `frame:live-patch` (`html: null`) restores the live DOM to the original HTML.
- **Expected savings**: **~150–400 ms** time-to-pixels on edits (pixels update as soon as the last patch closes, before `"reply"` finishes generating and before CLI exit; even bigger on multi-patch edits).
- **Risks**:
  - *Correctness*: If the model emits a malformed JSON tail after valid edits, the final parse fails and `frame:live-patch` (`null`) visually snaps the DOM back to pre-edit HTML. Scope enforcement uses the exact same `scopeEdits(source.html, targetHtml, ...)` check as final commit.

### 3. Element-scoped compact prompt for selected-element edits
- **Files**: `server/elementContext.ts` (+ `elementContext.test.ts`), `server/agent.ts` (+ `agent.test.ts`)
- **What it does**:
  - When a single element is selected inside a frame ≥2,200 chars (and the prompt does not ask for new frames or reference siblings/other sections), sends a Mode-A-only prompt with: verbatim `TARGET ELEMENT`, immediate `PARENT` opening tag, verbatim matching CSS rules (`:root`/`html`/`body`/`*`, `@import`/`@font-face`, target/parent/ancestor rules, referenced `@keyframes`, matching `@media`, plus `</style>`), font `<link>` tags, compact full-frame visual summary (palette/fonts/sizes/radii), and `tokens.css`.
  - Falls back to the full frame HTML if the slice wouldn't save ≥28% of frame chars, if the target isn't uniquely located, or on create/sibling intent. Also omits unused `PAGE_CONTEXT_RULE` when `pageContext` is empty.
- **Expected savings**: **~200–450 ms** prefill/TTFT on selected-element edits in medium/large frames (typically 50–80% fewer input chars).
- **Risks**:
  - *Design quality*: Medium-low. The model keeps `:root` vars, parent layout CSS, target CSS, font links, `tokens.css`, and the frame's extracted color/font/type/radius summary, but does not see sibling markup. Could occasionally miss subtle sibling alignment/copy conventions on prompts that don't trigger the sibling-reference fallback regex.
  - *Correctness*: Elided CSS gaps are marked with `/* ... */` and the system prompt instructs not to span `find` across them; if a model ever spans a gap anyway, the edit misses and fails cleanly rather than corrupting HTML.

### 4. In-memory caches (storage, AI config, CLI detection, page context)
- **Files**: `server/storage.ts`, `server/agent.ts`, `server/pageContext.ts`, `server/index.ts`
- **What it does**:
  - Caches `canvas.json` metadata, per-frame HTML, `tokens.css`, `DESIGN.md`, `taste.json`, and per-page tastes inside `FileStorage` with a monotonic version counter; chokidar invalidates narrowly on external edits.
  - Caches `loadAiConfig` per workspace (invalidated on `saveAiConfig` and external `.mache-ai.json` changes via chokidar) and caches `detectLocalClis` (eliminating repeated sync `which` spawns); `generateFrameWithAi` passes its loaded config to `runRawPrompt`.
  - Memoizes `extractFrameFacts` by HTML string (also fixing `<style>` double-quoted `font-family` extraction) and caches `pageContextFor` by `(pageId, sourceId, storageVersion)`.
- **Expected savings**: **~15–40 ms** per edit and new screen (more on multi-frame pages where `pageContextFor` previously re-read every frame file and ran regexes on all of them).
- **Risks**:
  - *Correctness*: Low. External edits made during the 400 ms `wasRecentlyWrittenByServer` window right after an internal write could briefly remain cached until the next change.

### 5. Fast CLI resolution, lower stream throttle, and client pre-flight skip
- **Files**: `server/agent.ts`, `server/index.ts`, `src/components/PromptBar.tsx`, `src/lib/quickEditApply.ts`
- **What it does**:
  - `runCommandCodeOnce` resolves as soon as the NDJSON `result` event arrives with non-empty text and `subtype === 'success'` (calling `child.unref()`) instead of waiting for CLI process teardown.
  - Lowers `frame:stream` / `streamIntoPlaceholder` throttle from `140 ms` to `32 ms`.
  - `PromptBar.tsx` skips the synchronous `runFrameCommand('serialize')` round-trip (and large `baseHtml` POST body) when `selectedFrame.html` already includes `targetElement.html` (or uses in-memory `selectedFrame.html` directly if a debounced local edit hasn't flushed yet).
  - `quickEditApply.ts` drops the redundant trailing `select` bridge round-trip (mutating ops already re-emit selection).
- **Expected savings**: **~30–150 ms** on every `command-code` call (CLI teardown), **~100 ms** faster first painted stream frame on new screens, and **~10–25 ms** client pre-flight on selected-element prompts.
- **Risks**:
  - *Correctness*: Very low. Non-success `command-code` results still wait for `close` to collect `stderr`. `PromptBar` still falls back to `serialize` whenever `selectedFrame.html` does not include `targetElement.html`.

## Verification & Honest Limits

- **Verified**: `pnpm typecheck`, `pnpm test` (12 test files, 76 tests passing, including new tests for `parseStreamingEdits`, `sliceElementContext`, `buildAnnotationPrompts`, `loadAiConfig` cache, `FileStorage` caching/deferred writes, `domOps.patchBody`, and `reconcileFrameHtml` undo/redo/streaming/revert flows), and `pnpm build`.
- **Not verified here**:
  - Real end-to-end latency with live `command-code` / LLM calls (cannot invoke the real AI here), so ms savings above are engineering estimates, not live measurements.
  - Real browser verification of live iframe patching (`mache:patch-html`), streaming edit visuals, inspect-mode re-selection, undo/redo re-render, and A/B design quality of element-sliced prompts vs full-frame prompts on real frames.
  - Note on the 20x target (1.375 s → ~70 ms): local non-speculative optimizations can realistically cut ~400–900 ms off the end-to-end/perceived latency, bringing typical selected-element edits toward ~0.6–0.9 s perceived, but the remaining CLI boot (~480 ms) + remote model TTFT cannot be removed without a persistent API/daemon or local/speculative path.
