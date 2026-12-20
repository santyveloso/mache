# Gemini 4 Neon: plano para edições 20x mais rápidas (18/12)

Resposta do Gemini 4 Neon (via `agy`, modo só de leitura) ao pedido "1,8s → 90ms nas edições, 5–12s → 400ms nos ecrãs". Os números dele são estimativas, não medições. Ver o resumo e o que já foi feito em `plan-velocidade-2.md`.


### 1. Where Every Millisecond of a 1.8 s Edit Goes (Enter → Pixels)

| Stage | Code Path | Time | Why It Costs This |
|---|---|---:|---|
| 1. Client pre-flight | `PromptBar.tsx:handleSubmit` → `tryQuickEdit`, `runFrameCommand('serialize')`, `api.promptFrame` | **20 ms** | Awaits full-iframe DOM serialization (`baseHtml`, up to 2 MB) over `postMessage` before even sending HTTP POST. |
| 2. Server prep & disk I/O | `server/index.ts` (`/api/frames/:id/prompt`) + `server/agent.ts` (`loadAiConfig`, `buildUserPrompt`) | **25 ms** | Reads frame, `tokens.css`, `DESIGN.md`, and `.mache-ai.json` from disk on every call; scans `baseHtml`; concatenates full frame HTML (~8.3k chars). |
| 3. CLI cold boot | `server/agent.ts:runCommandCodeOnce` + `cc-mod/lean.ts` | **480 ms** | Spawns `command-code` per request, loads/compiles `lean.ts`, passes full HTML via `-p` argv, opens fresh TLS connection. |
| 4. Network + prefill (TTFT) | Provider inference inside `command-code` | **720 ms** | Even with `lean.ts`, `buildSystemPrompt` (with unused Mode B/new-frame rules) + full `input.frame.html` sends ~2.5k–3k input tokens with no warm connection or prefix cache. |
| 5. Token decode + teardown | `runCommandCodeOnce` (`text_delta` → `close`) | **410 ms** | JSON patch forces verbatim echoing of `find` + `replace` + `reply`. Nothing renders until `child.on('close')` because `parseJsonResponse` runs post-completion. |
| 6. Patch, guard & disk save | `parseJsonResponse`, `scopeEdits`, `applyAnnotationResult`, `appendPerfLog` | **55 ms** | Regex/string replace + synchronous disk write before `frame:upsert` broadcast. |
| 7. Iframe reload & paint | Client `frame:upsert` handler → sandboxed iframe | **90 ms** | Full iframe reload/re-parse/layout/paint instead of live DOM mutation (same reason local `quickEdit` takes ~109 ms). |
| **Total** | | **1,800 ms** | |

---

### 2. Ranked Concrete Changes

1. **Replace `command-code` spawn with persistent HTTP/2 SSE streaming (`server/agent.ts:runAnnotationWithAi`, `runRawPrompt`)**
   - *Change*: Add streaming `fetch` (keep-alive) to the existing direct API branches (DeepSeek/OpenRouter/Groq/Cerebras/Gemini Flash) and wire `runRawPrompt` to use it instead of throwing for API providers. Cache `loadAiConfig` in memory (currently read twice per `generateFrameWithAi`).
   - *Saved*: **550–700 ms** (kills CLI boot + fresh TLS; unlocks provider prefix caching).
   - *Design risk*: **Low** (same model if DeepSeek direct; minor variance if switching to ultra-fast hosts).

2. **Element-only micro-prompt & diff-free output (`server/agent.ts:buildSystemPrompt`, `buildUserPrompt`, `parseJsonResponse`, `server/scopeGuard.ts`)**
   - *Change*: When `comment.elementHtml` exists, stop sending `input.frame.html` and Mode B rules. Send only `elementHtml` + CSS rules matching its classes/tags + a 10-line extracted palette/font summary (~250 input tokens). Return raw `CSS\n---\nHTML`—no verbatim `find` echo, no `reply`.
   - *Saved*: **400–650 ms** (prefill + ~50% fewer output tokens).
   - *Design risk*: **Medium** (less sibling context; mitigated by the extracted palette/font header).

3. **[Unrealistic at first] Keystroke-debounced speculative inference (`PromptBar.tsx`, new `POST /api/frames/:id/speculate` in `server/index.ts`)**
   - *Change*: Humans pause 250–600 ms after typing before pressing Enter. After a 180 ms typing pause (≥8 chars, `tryQuickEdit` miss), fire an abortable speculative call and cache the `Promise<Patch>` by `(frameId, selector, prompt)`. On Enter, an exact/normalized match applies immediately; even a last-word tweak reuses warmed KV prefix and frame state.
   - *Saved*: **600–1,400 ms perceived** (drops post-Enter wait to **15–50 ms** on pause-then-Enter).
   - *Design risk*: **Low** (same model; only costs ~2–4× cheap draft tokens).

4. **[Unrealistic at first] Pre-compute a per-element "transform manifold" on click (`PromptBar.tsx`, `useCanvasStore`, background worker)**
   - *Change*: The instant a user clicks an element (2–6 s before Enter), run one cheap background call generating 8–10 likely transforms for that element (`more_premium`, `high_contrast`, `minimal`, `pill`, `glass`, `compact`, `dark`, `highlight`). On Enter, match the prompt locally via lightweight embeddings/keyword-intent scoring; on high confidence (≥0.88), apply instantly.
   - *Saved*: **1,650–1,750 ms** on ~40–55% of vague styling asks ("faz isto mais premium").
   - *Design risk*: **Medium** (wrong preset if threshold is loose; guard with strict threshold + subtle "regenerate exact" button).

5. **[Unrealistic at first] Local Apple Silicon 3B–4B drafter + Blueprint Screen Compiler (new `server/blueprintCompiler.ts` + local MLX/`llama-server` provider in `server/agent.ts`)**
   - *Change*: For edits, a quantized 4B HTML/CSS model via local MLX/`llama-server` with cached frame prefix gives ~40 ms TTFT and 200 tok/s (0 ms network, ~200 ms cold, **<50 ms** with keystroke speculation). For 1280×800 screens, stop generating 3,000 tokens of raw HTML: emit a **~150-token structured Screen Blueprint** (section archetypes + copy + `PAGE CONTEXT` token bindings) and compile it deterministically in `<5 ms` to high-craft HTML/CSS.
   - *Saved*: **1,400 ms** on edits; **4,500–11,500 ms** on new screens (5–12 s → **~350 ms**).
   - *Design risk*: **Medium–High** on screens (templated feel if catalog is narrow; mitigate via composable primitives + optional async frontier polish).

6. **Live DOM patch over iframe bridge + async disk save (`server/index.ts`, iframe bridge, `src/lib/quickEdit.ts`)**
   - *Change*: Broadcast `frame:dom-patch` (`{ selector, outerHtml, appendCss }`) directly to the live iframe *before* `storage.updateFrame` writes to disk; skip full `srcdoc` reload. Also remove synchronous `serialize` on Enter by caching element HTML on selection.
   - *Saved*: **100–140 ms** on every edit (also cuts `quickEdit` from 110 ms to ~15 ms).
   - *Design risk*: **Low** (track monotonic revision IDs to prevent undo/reload desync).

7. **Fix `runRawPrompt` hardcoded `effort: 'low'` & 140 ms stream throttle (`server/agent.ts:runRawPrompt`, `server/index.ts:/api/frames/generate`)**
   - *Change*: `runRawPrompt` hardcodes `'low'` even for short `/api/frames/generate` prompts (adding ~2–4 s of thinking already disproven in `plan-velocidade.md`). Switch to `effortFor(...)` (`'off'` for short asks) and lower `streamIntoPlaceholder` throttle from `140 ms` to `32 ms`.
   - *Saved*: **2,000–4,000 ms** on new screens.
   - *Design risk*: **Very low**.

8. **Stream-apply edits incrementally (`server/streamParse.ts`, `server/agent.ts`)**
   - *Change*: Add `parseStreamingEdits` alongside `parseStreamingFrames`; emit `frame:dom-patch` as each `{find, replace}` closes instead of waiting for `reply` and process exit.
   - *Saved*: **150–400 ms** on multi-patch edits.
   - *Design risk*: **None**.

9. **Cache workspace files & expand `src/lib/quickEdit.ts` aesthetic macros**
   - *Change*: In-memory cache with `fs.watch` for `tokens.css`, `DESIGN.md`, `.mache-ai.json`, and `pageContext`; add ~40 token-aware local styling macros ("card", "pill", "glass", "subtle border") to `quickEdit.ts`.
   - *Saved*: **25–45 ms** everywhere; **1,700 ms** on matched prompts.
   - *Design risk*: **Low**.

---

### 3. The Single Architecture to Hit 90 ms Edits & 400 ms Screens

Physics prohibits a cold CLI + remote model generating 3k HTML tokens in 400 ms or round-tripping an edit in 90 ms. The winning architecture combines **zero-reload DOM patching**, **pre-Enter speculation**, and **15–25× output compression**:

- **Fast Path (15 ms — deterministic edits)**: Expanded `src/lib/quickEdit.ts` mutating the live iframe via `frame:dom-patch`, with disk persistence off the critical path.
- **Selected-Element AI Path (40–90 ms perceived)**:
  1. **On element click**: Server extracts the element's minimal CSS+HTML context (~250 tokens), warms the persistent local MLX (or HTTP/2 direct-API) KV cache, and pre-computes 8 common visual transforms in the background.
  2. **While typing**: `PromptBar.tsx` fires an abortable speculative patch on 180 ms pauses using the compact `CSS\n---\nHTML` format (~35 tokens, ~180 ms total on local MLX / Cerebras).
  3. **On Enter**: Hit pre-computed manifold or speculative cache → apply via `frame:dom-patch` in **15–45 ms**. On a cold miss, warm-prefix direct/local inference streams the 35-token patch into the live DOM in **90–180 ms**.
- **New 1280×800 Screen Path (≤400 ms fully drawn)**:
  1. **Phase A (0–380 ms)**: Persistent direct-API (Cerebras/Groq/Gemini Flash-Lite) or local MLX with `effort: off` generates a **~150-token Screen Blueprint JSON** (~100 ms TTFT + ~180 ms decode, or <150 ms post-Enter with typing speculation). `server/blueprintCompiler.ts` compiles it deterministically in **<5 ms** into editorial-grade 1280×800 HTML/CSS using `PAGE CONTEXT` fonts/colors and mounts it once (**~45 ms** paint).
  2. **Phase B (optional async)**: For bespoke layouts outside the blueprint catalog, a frontier model refines custom sections in the background and offers a one-click swap without delaying the 400 ms screen.

**What it takes to build**: (1) Streaming HTTP/2 direct-API + local MLX adapter in `server/agent.ts`; (2) `frame:dom-patch` bridge op + async save queue; (3) element CSS slicer + compact patch format; (4) `PromptBar` typing speculator + server speculation cache; (5) `server/blueprintCompiler.ts` with ~30 composable, token-driven section primitives.
