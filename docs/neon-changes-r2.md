# NEON_CHANGES_R2.md

Round-2 latency optimizations for Mâché on top of Round-1's live DOM patching, streaming patch apply, element-scoped prompts, and in-memory caches.

**Constraints respected:**
- Model and provider unchanged (`deepseek/deepseek-v4.1-flash-fast` via `command-code` CLI), no paid providers or API keys added.
- Zero speculative AI calls while typing, zero pre-computed variations (no extra quota burned on edits; note that `MACHE_PARALLEL_SCREEN` intentionally splits a single new-screen request into 3 concurrent calls — see quota note below).
- **Every change is behind its own env flag, default OFF.** When no `MACHE_*` Round-2 env vars are set, runtime behavior, prompts, and `cc-mod/lean.ts` are byte-identical to baseline.
- Active flags are printed on server boot (`R2 perf flags: ...`) and recorded on `PerfEntry.r2Flags` in `.mache-perf.jsonl` for clean A/B attribution.

---

## Summary of Flags (Ranked by Expected Gain)

| Flag (default OFF) | Target | Expected Gain (standalone) |
|---|---|---|
| `MACHE_CC_DAEMON=1` (`MACHE_CC_DAEMON_WORKERS=2`) | Every AI edit & screen | **-450 to -650 ms** (kills CLI spawn + mod transpile + cold TLS) |
| `MACHE_PARALLEL_SCREEN=1` (or `=fast`) | New screens (`generateFrameWithAi`) | **-5.0 to -7.5 s** on 1280×800 screens (10.1 s → ~2.5–3.8 s combined) |
| `MACHE_COMPACT_HTML=1` | New screens (& Mode B frames) | **-2.5 to -4.0 s** on 1280×800 screens (~30–45% fewer output tokens) |
| `MACHE_RAW_SCREEN=1` | New screens (`generateFrameWithAi`) | **-1.0 to -1.8 s** (~10–15% fewer output tokens, no `\"` escaping) |
| `MACHE_COMPACT_EDIT=1` | Selected-element AI edits | **-250 to -600 ms** to first pixels & done (~40–55% fewer output tokens) |
| `MACHE_PROMPT_CACHE=1` | Repeat edits & parallel screen calls | **-200 to -500 ms** TTFT via DeepSeek V4 automatic 64-token KV prefix cache |

---

## Detailed Changes

### 1. Warm Lean `command-code acp` Daemon Pool
- **Flag**: `MACHE_CC_DAEMON=1` (optional `MACHE_CC_DAEMON_WORKERS=1..4`, default `2`)
- **Files**: `server/ccDaemon.ts` (+ `server/ccDaemon.test.ts`), `server/perfFlags.ts` (+ `server/perfFlags.test.ts`), `server/agent.ts`, `server/index.ts`
- **What it does**:
  - Replaces the per-request `command-code -p ...` spawn with a warm pool of persistent `command-code --no-session --no-skills --no-plugins --no-auto-update --skip-onboarding --mod cc-mod/lean.ts acp` JSON-RPC daemons over stdio.
  - **Empirical facts verified locally against `command-code 1.100.0` (no network/AI call made)**:
    - Passing `--mod cc-mod/lean.ts` before `acp` loads `lean.ts` **once** per worker and executes `transformSystemPrompt` + `setActiveTools([])` on every `session/prompt`.
    - Passing `--no-skills --no-plugins` before `acp` drops `available_commands_update` from 100+ skills to 4 built-in commands.
    - Passing `-m` / `--effort` CLI flags to `acp` does **not** change `session/new` defaults (every new session starts at `deepseek/deepseek-v4.1-flash`, `effort: low`). Instead, `session/set_config_option` (`configId: "model"`, `configId: "effort"`) sets exact model and effort in ~2–6 ms — and must be awaited sequentially before `session/prompt`.
    - A single ACP worker runs multiple concurrent `session/prompt` calls on separate `sessionId`s and supports `session/cancel` and `session/close`.
  - On server boot (when enabled), `warmCommandCodeDaemon` starts the pool in the background and pre-warms 2 fresh sessions per worker already configured for `(defaultModel, effort: "off")`.
  - When a request arrives, it pops a pre-warmed session in **<1 ms** (calling `session/set_config_option` only if `model` or `effort` differs), streams `session/update` (`agent_message_chunk` / `agent_thought_chunk`) into `onProgress`, closes the used session asynchronously (`session/close`) so every request has a 100% fresh context, and replenishes a new warm session in the background.
  - Unexpected `session/request_permission` requests are immediately cancelled so a worker can never stall. Timeouts send `session/cancel`. Crashed workers reject in-flight requests cleanly, respawn with exponential backoff, and `runCommandCodeStreaming` **automatically falls back to `runCommandCodeOnce` (spawn path)** on any non-timeout daemon error. `SIGINT`/`SIGTERM` shut down all workers cleanly.
- **Expected gain**: **~450–650 ms** saved on every edit and every new screen (~500 ms CLI boot + `lean.ts` transpile eliminated, plus warm upstream HTTP/TLS connections inside the persistent process).
- **Risks**:
  - *Streaming schema mismatch*: Because real AI calls cannot run in this sandbox, `agent_message_chunk` / `agent_thought_chunk` extraction was implemented against the ACP v1 spec (and defensively supports `content.text`, `content[].text`, `text`, `delta`, and final `result` text fallback), but was not observed on a live response from `command-code 1.100.0`. If the CLI emits a different notification field name, `runPrompt` throws `empty response` and automatically falls back to spawn (visible in server stderr: `[mache] ACP daemon call failed, falling back to CLI spawn`).
  - *Memory*: 2 warm `command-code` processes stay resident while the server is running (set `MACHE_CC_DAEMON_WORKERS=1` if you prefer a single worker).
- **How to test**:
  ```bash
  MACHE_CC_DAEMON=1 pnpm dev
  ```
  Wait ~1.5 s after server boot for warm-up, run the 6-edit + 1-screen benchmark, and compare `firstByteMs` and `totalMs` in `.mache-perf.jsonl` against baseline (`MACHE_CC_DAEMON` unset). Check server console to confirm no fallback warning appeared; also verify `ps aux | grep command-code` shows 0 orphan processes after `Ctrl-C`.

---

### 2. Prefix-Stable Static-First Prompt Ordering
- **Flag**: `MACHE_PROMPT_CACHE=1`
- **Files**: `server/agent.ts`, `server/parallelScreen.ts`, `server/agent.test.ts`
- **What it does**:
  - Baseline prompts put dynamic fields (`Note: "..."`, `Prompt: "..."`, frame `width×height`) at the very top of the prompt — before `PAGE CONTEXT` (up to 9k chars), `tokens.css` (1.4k chars), `DESIGN.md`, and frame `HTML` — busting provider KV prefix caches on token ~30 of every call.
  - With `MACHE_PROMPT_CACHE=1`, prompts are ordered strictly **static → semi-static → dynamic**:
    1. 100% static system instructions (dynamic `${width}` / `${width}×${height}` removed from system text and moved to the dynamic tail).
    2. Workspace-static `tokens.css` (uniform 1,400-char cap instead of switching 600/1400) and `DESIGN.md`.
    3. Page-static `PAGE CONTEXT`.
    4. Frame HTML / element CSS + target.
    5. Dynamic `Note: "..."` (or `Size: W×Hpx\nPrompt: "..."`) at the very end.
  - Verified in vitest: two edits on the same frame share **>95% byte-identical prompt prefix**; all 3 parallel screen workers share **>85% byte-identical prefix**.
- **Expected gain**: **~200–500 ms** TTFT reduction on repeat edits on the same page/frame and on parallel calls (70–95% KV prefix cache hit on DeepSeek V4's automatic 64-token prefix cache). First cold call on a brand-new page is neutral (~0 ms change).
- **Risks**:
  - *Design quality*: None — exact same design information is sent, only reordered static-first.
  - *Instruction adherence*: Very low; putting `Note:` at the very end actually tends to improve recency focus on the user's request, though worth confirming on real edits.
- **How to test**:
  ```bash
  MACHE_PROMPT_CACHE=1 pnpm dev
  ```
  Run 3–6 consecutive edits on the same frame/page (measure edits #2–#6 specifically, where the prefix is warm). Best combined with `MACHE_CC_DAEMON=1`.

---

### 3. Anchor-Free Compact Edit Format for Selected Elements
- **Flag**: `MACHE_COMPACT_EDIT=1`
- **Files**: `server/compactEdit.ts` (+ `server/compactEdit.test.ts`), `server/agent.ts` (+ `server/agent.test.ts`), `server/index.ts`
- **What it does**:
  - For selected-element edits where `targetHtml` is uniquely located in `frame.html` (and the prompt does not ask for new frames), replaces `{"edits":[{"find":"...","replace":"..."},{"find":"</style>","replace":"...\n</style>"}],"reply":"..."}` with the zero-echo shape:
    ```json
    {"el":"<updated TARGET ELEMENT HTML>","css":".sel-x{...}","reply":"<=5 words"}
    ```
  - Eliminates echoing `targetHtml` and `</style>` in `"find"` (cuts **~40–55% of output tokens**, verified in `compactEdit.test.ts` with `chars/4`) and eliminates whitespace-mismatch misses on `"find"`.
  - Works on **any** frame size (even <2,200 chars where `sliceElementContext` doesn't slice).
  - Streams `"el"` and `"css"` via `parseStreamingCompactEdit` in `createStreamSession`: broadcasts `frame:live-patch` with 0 ms throttle the instant `"el"` closes (before `"css"` or `"reply"` finish) and again when `"css"` closes.
  - Enforces strict selection scope via `validateCompactCss`: rejects any CSS rule targeting shared classes used outside the target or bare global tags (`body`, `button`, etc.), while permitting target-exclusive classes, newly added classes on `"el"`, and `@keyframes`.
  - Seamlessly falls back to `parsed.edits` / `parsed.html` if the model outputs the legacy format anyway.
  - On whole-frame edits (no selection), adds a 1-line instruction to keep `"find"` to the shortest unique substring and `"reply"` last (≤5 words).
- **Expected gain**: **~250–600 ms** faster first pixels and total time on selected-element edits (especially larger cards/sections where echoing `find` used to add 80–200 wasted output tokens before the first replacement byte).
- **Risks**:
  - *Correctness*: Low-medium. If a model omits unchanged inner markup from `"el"` (e.g. writes `...` instead of full element HTML), the element would truncate. Mitigated by explicit `"<complete updated TARGET ELEMENT HTML>"` instruction and undo/review revert.
  - *Scope*: Stricter than legacy `scopeEdits` because `"el"` can physically only touch `[target.start, target.end]`.
- **How to test**:
  ```bash
  MACHE_COMPACT_EDIT=1 pnpm dev
  ```
  Select a button and a medium card/section (`>150` chars), run visual edits ("faz este botão mais premium", "adiciona um badge e sombra suave"), and compare `outputChars`, first-pixels time, and `totalMs` vs baseline.

---

### 4. Compact CSS/HTML Output Directive for New Screens
- **Flag**: `MACHE_COMPACT_HTML=1`
- **Files**: `server/rawScreen.ts` (+ `server/rawScreen.test.ts`), `server/agent.ts`
- **What it does**:
  - Adds `COMPACT_HTML_RULE` to `generateFrameWithAi` (and Mode B new frames in `buildSystemPrompt`): asks for single-line minified CSS inside `<style>`, short 1–3 char semantic class names (`.h`, `.nv`, `.g`, `.c`, `.btn`), shorthand properties, and unindented comment-free HTML, while explicitly keeping full visual craft (exact palette, typography, font `<link>`s, spacing rhythm, subtle hairlines, complete sections).
  - Token estimate test (`rawScreen.test.ts`, `chars/4`) shows **>35% output token reduction** on typical multi-line CSS+HTML screens with identical rendered pixels.
- **Expected gain**: **~2.5–4.0 s** saved on a 10.1 s 1280×800 screen (~30–45% fewer output tokens).
- **Risks**:
  - *Design quality*: Low-medium. Occasionally a model interprets "compact" as "sparser content" rather than just syntax minification. A/B inspect generated 1280×800 screens side-by-side for visual richness.
  - *Readability of raw HTML*: Generated `.html` frame files on disk are minified (still editable via inspect mode, bridge ops, and Ship/React export, though harder to read by hand in a text editor).
- **How to test**:
  ```bash
  MACHE_COMPACT_HTML=1 pnpm dev
  ```
  Generate a 1280×800 screen with the exact same prompt as baseline; compare `outputChars`, `totalMs`, and rendered screenshot quality side-by-side.

---

### 5. Delimiter-Framed Raw HTML Stream for New Screens
- **Flag**: `MACHE_RAW_SCREEN=1`
- **Files**: `server/rawScreen.ts` (+ `server/rawScreen.test.ts`), `server/agent.ts`, `server/index.ts`, `cc-mod/lean.ts`
- **What it does**:
  - Replaces JSON-wrapped `{"name":...,"background":...,"html":"<escaped>","reply":...}` in `generateFrameWithAi` with a raw delimiter stream:
    ```text
    NAME: Short 2-3 word title
    BG: #hex
    ---
    <style>...</style><div>...</div>
    ```
  - Eliminates backslash-escaping every `"` (`class=\"...\"` → `class="..."`) and `\n` across 250–450 HTML attributes (~10–15% fewer output tokens) and removes JSON quote-escape failures.
  - Streams raw HTML directly into `frame:stream` (`StreamProgress.preview`) right after the ~10-token header.
  - Automatically relaxes the final 5 words of `cc-mod/lean.ts` (`"answer in the requested output format only"` instead of `"answer with the requested JSON only"`) only when `MACHE_RAW_SCREEN=1` or `MACHE_PARALLEL_SCREEN` is enabled.
  - Tolerates accidental markdown fences, headerless `<style>`/`<div>` starts, and accidental JSON output via fallback parsing.
- **Expected gain**: **~1.0–1.8 s** saved on a 1280×800 screen + lower parse-failure rate.
- **Risks**:
  - *Very low*: Parser falls back cleanly if the model emits fenced HTML or JSON anyway.
- **How to test**:
  ```bash
  MACHE_RAW_SCREEN=1 pnpm dev
  ```
  Generate a 1280×800 screen; verify live progressive rendering starts quickly and final frame title/background/HTML are clean. Then test combined with `MACHE_COMPACT_HTML=1`.

---

### 6. Parallel Multi-Section Screen Generation
- **Flag**: `MACHE_PARALLEL_SCREEN=1` (cohesive 2-stage) or `MACHE_PARALLEL_SCREEN=fast` (zero-wait 1-stage)
- **Files**: `server/parallelScreen.ts` (+ `server/parallelScreen.test.ts`), `server/agent.ts`, `server/index.ts`, `cc-mod/lean.ts`
- **What it does**:
  - For screens larger than small cards (`width > 520 || height > 520`), splits HTML generation into **3 concurrent vertical bands** (`s1-` nav+hero, `s2-` core content/grid, `s3-` proof/pricing/CTA+footer), each emitting raw HTML with an exclusive CSS class prefix so rules never collide.
  - **Cohesive mode (`MACHE_PARALLEL_SCREEN=1`)**:
    1. **Stage 1 (~120-token JSON design spec, ~1.2 s)**: Authors shared `name`, `background`, `fontLinks`, minified `baseCss` (`:root` palette/type tokens + reset), and a cohesive 3-section outline.
    2. **Stage 2 (3 concurrent raw-HTML workers)**: All 3 share the exact same static prefix (`tokens.css` + `PAGE CONTEXT` + Stage-1 `baseCss` + 3-section outline + prompt) and differ only in the final `YOUR SECTION` line.
  - **Fast mode (`MACHE_PARALLEL_SCREEN=fast`)**:
    - Skips Stage 1 and synthesizes a deterministic `baseCss` + font-link contract locally in `<1 ms` from `tokens.css` + `PAGE CONTEXT`, launching all 3 workers concurrently at `t = 0`.
  - `assembleParallelScreen` deduplicates `<link>` tags, merges all `<style>` blocks in order (`baseCss → s1 → s2 → s3`), strips accidental `<html>`/`<body>`/fences/JSON wrappers, safely handles unclosed `<style>` blocks mid-stream, and broadcasts live progressive previews as sections arrive.
  - Falls back cleanly to single-shot `generateFrameWithAi` on small cards (`≤520×520`), malformed Stage-1 JSON, or total section failure.
- **Expected gain**:
  - `MACHE_PARALLEL_SCREEN=1` + `MACHE_CC_DAEMON=1` + `MACHE_COMPACT_HTML=1`: **10.1 s → ~3.2–4.2 s** (~2.5–3× faster) with cohesive model-authored palette/narrative.
  - `MACHE_PARALLEL_SCREEN=fast` + `MACHE_CC_DAEMON=1` + `MACHE_COMPACT_HTML=1`: **10.1 s → ~2.2–3.0 s** (~3.5–4.5× faster) when `PAGE CONTEXT` / `tokens.css` already establish the brand.
- **Risks**:
  - *Quota*: Uses **4 short requests** (`=1`) or **3 short requests** (`=fast`) per new screen instead of 1 long request. Total output tokens are roughly similar (~same total HTML), while input tokens are ~3× higher (mostly KV-cacheable with `MACHE_PROMPT_CACHE=1`).
  - *Visual seam / cohesion*: Low in `=1` (shared model-authored `:root` variables and outline), **medium** in `=fast` if the user prompts a brand-new mood (e.g. dark cyberpunk) that contradicts light `tokens.css` (sections could pick different dark hexes without Stage 1).
  - *Horizontal split layouts*: Works best on vertical multi-band screens (landing pages, pricing, marketing, mobile flows); sidebar+main app shells may stack less naturally unless Stage 1 plans them as bands.
- **How to test**:
  ```bash
  # Test cohesive 2-stage (recommended with daemon + compact + cache):
  MACHE_CC_DAEMON=1 MACHE_PROMPT_CACHE=1 MACHE_COMPACT_HTML=1 MACHE_PARALLEL_SCREEN=1 pnpm dev

  # Test zero-wait 1-stage (best on a page with extracted taste / PAGE CONTEXT):
  MACHE_CC_DAEMON=1 MACHE_PROMPT_CACHE=1 MACHE_COMPACT_HTML=1 MACHE_PARALLEL_SCREEN=fast pnpm dev
  ```

---

## Recommended A/B Test Matrix for the Reviewer

Run the same 6-edit + 1-screen (1280×800) benchmark in order:
1. **Baseline** (no flags): confirm unchanged baseline (~2.2 s / 2.8 s edits, ~10.1 s screen).
2. **Daemon alone**: `MACHE_CC_DAEMON=1` — isolates CLI spawn + TLS savings on both edits and screens.
3. **Edits combo**: `MACHE_CC_DAEMON=1 MACHE_PROMPT_CACHE=1 MACHE_COMPACT_EDIT=1` — full edit stack.
4. **Single-shot screens combo**: `MACHE_CC_DAEMON=1 MACHE_PROMPT_CACHE=1 MACHE_COMPACT_HTML=1 MACHE_RAW_SCREEN=1` — faster single-request screen (same 1-request quota).
5. **Parallel screens (cohesive)**: add `MACHE_PARALLEL_SCREEN=1` — compare latency & visual cohesion vs #4.
6. **Parallel screens (fast)**: switch to `MACHE_PARALLEL_SCREEN=fast` — compare latency & cohesion on a page with `PAGE CONTEXT`.

---

## Honest Limits & What Could Not Be Verified

### Verified in this sandbox
- `pnpm typecheck`: passed with 0 errors (`tsc -p tsconfig.json --noEmit && tsc -p tsconfig.server.json --noEmit`).
- `pnpm test`: **17 test files, 107 tests passed** (29 new unit tests across `ccDaemon.test.ts`, `compactEdit.test.ts`, `rawScreen.test.ts`, `parallelScreen.test.ts`, `perfFlags.test.ts`, and `agent.test.ts`).
- `pnpm build`: passed cleanly (server TypeScript compile + Vite production bundle).
- **Real `command-code 1.100.0` local ACP verification (offline, zero AI/network calls)**:
  - Verified `command-code --no-session --no-skills --no-plugins --no-auto-update --skip-onboarding --mod cc-mod/lean.ts acp` loads `lean.ts`, runs `transformSystemPrompt`, drops skills (`available_commands_update` = 4), responds to `initialize`, `session/new`, `session/set_config_option` (`model` + `effort`), concurrent multi-session prompts, `session/cancel`, and `session/close`.
  - Smoke-tested the compiled `dist-server/server/ccDaemon.js` `CommandCodeDaemonPool` (2 workers × 2 warm sessions) against the real `command-code` binary: warmed in ~1.07 s and shut down cleanly in 9 ms.

### Not verified here (must be verified by reviewer with real AI calls)
1. **Live ACP `session/update` streaming payload**: No real inference call could run in this sandbox, so live token streaming in `ccDaemon.ts` (`agent_message_chunk` / `agent_thought_chunk`) has only been tested against mock ACP responses matching the ACP v1 spec.
2. **Real latency numbers & DeepSeek KV prefix cache hit rate**: All millisecond savings above are engineering estimates based on Round-1 measurements and token math (`chars/4`).
3. **Real model compliance & visual craft**:
   - Whether `deepseek-v4.1-flash-fast` cleanly follows `{"el","css","reply"}` (`MACHE_COMPACT_EDIT=1`), `NAME:/BG:/---` (`MACHE_RAW_SCREEN=1`), and minified CSS (`MACHE_COMPACT_HTML=1`) without quality regression.
   - Visual seam quality of `MACHE_PARALLEL_SCREEN=1` and `=fast` across real prompts (dark vs light themes, dashboards vs landing pages).
4. **Honest physics note on the 20× target (110 ms edits / 500 ms screens)**:
   - Without speculative calls, pre-computed variations, a local 3–4B model, or a deterministic blueprint compiler, a remote LLM round-trip over `command-code` cannot physically reach **110 ms** first-pixels or **500 ms** full 1280×800 HTML screens — network RTT + remote prefill TTFT alone is ~700–1,200 ms even with zero spawn overhead and a warm KV prefix cache.
   - Combining all Round-2 flags realistically pushes **AI edits toward ~0.9–1.3 s to first pixels** (~2× faster than 2.2 s, on top of Round 1's ~40% speedup and 57 ms local quick edits) and **new 1280×800 screens toward ~2.2–3.8 s fully drawn** (~3–4.5× faster than 10.1 s), while preserving the exact model, zero extra quota on edits, and full design craft.
