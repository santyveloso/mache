# Mâché — Roadmap

Estado em 2026-12-17. Tamanhos: **S** ≈ meio dia · **M** ≈ 1–2 dias · **L** ≈ 3–5 dias (trabalho de agente, com QA).

## Contexto (da sessão "Mâché Dev" no Antigravity, 17/12)

- **Objetivo:** alternativa open source ao Paper.design, **feita de raiz** para CV e entrevistas. Do doop-design/doop (AGPL-3.0)
  e do Elyx usamos só ideias, **nunca código**. Do Paper nada é extraído (clean-room); os `@paper-design/shaders` são
  Apache-2.0 e podem ser usados.
- **Inspiração Elyx já aplicada:** prompt bar `⌘J`, captions nos frames. **Por fazer:** token contexts (#14), git diff (#16)
  e a organização do workspace em `controls/ blocks/ screens/ flows/`, que não está na lista de 18 → candidata a #19.
- **Animação de criação é requisito teu:** nada deve "aparecer feito por magia". Hoje há o reveal wireframe→ink no fim.
  O #12 (streaming) deve alimentar essa animação elemento a elemento, e não substituí-la.
- **Pendentes de sessões antigas:** a escolha do logo (Peel/Crease/Weave/Mold/Deckle, ainda sem escolha), e o
  repo não tem `LICENSE` (a intenção era MIT) → entra na Fase 0.
- **Motor de IA:** `command-code` + `deepseek-v4.1-flash-fast` (~2–4s, preço do flash normal; o ultrafast saiu a 18/12 por custar 8x mais), com patches find/replace (~2–5s). O próximo salto de velocidade
  é o #11, como o próprio Antigravity já tinha apontado.

## Direção (18/12): design fast, ship it faster

Testei o Paper e achei-o demasiado "Illustrator/Photoshop". O Mâché **não** é um editor de pixel: é para
**ir de ideia a ecrãs prontos a enviar o mais depressa possível**. O controlo fino fica para um modo "tweak" mais tarde.

Regra para decidir uma feature: *poupa tempo entre o prompt e o código enviado?* Se sim, sobe. Se é só controlo
manual que a IA faz melhor com uma frase, desce.

**Ordem nova (substitui a ordem das fases abaixo):**

| Prioridade | Feature | Porquê |
|---|---|---|
| 1 | **#11 Daemon persistente + #12 streaming** | Velocidade é o produto. Edição < 1s e frames a construírem-se à frente (alimenta a animação de criação). |
| 2 | **Ship: export de código** (novo #27) | "Ship it": copiar/exportar um ecrã ou um flow como HTML standalone, React + Tailwind, ou escrever direto numa pasta do teu repo. Sem isto não se envia nada. |
| 3 | **Variantes rápidas** (novo #28) | "Dá-me 3 versões" → 3 frames lado a lado, escolhes um com um clique e os outros vão para o lixo. Explorar sem tweak. |
| 4 | **#25 Biblioteca de blocos** | Arrastar secções prontas (hero, pricing, FAQ…) e a IA adapta-as à marca da página. |
| 5 | **#24 Fila de revisão da IA** | Aceitar/reverter num clique; deixa a IA fazer mais sem medo. |
| 6 | **#17 Flows clicáveis** | Ligar ecrãs e mostrar o protótipo: é o que se mostra a um cliente. |
| 7 | **#20 atalhos + #21 copiar/colar + #23 export PNG** | Baratos (S) e tiram fricção do dia a dia. |
| 8 | **#4 Upload de imagens**, **#7 ⌘K**, **#8 `npx mache ./pasta`** | Úteis e pequenos. |

**Adiado para o modo tweak (não fazer agora):** #1 desenhar R/O/T, #3 inspector Flex/Grid, #5 color picker OKLCH,
#9 alinhar/distribuir, #10 rich text, #22 agrupar, #26 z-order, #13 snapshot de sites, #15 componentes a sério, conta-gotas,
rodar/espelhar. O inspector atual (cor, tamanho, padding) chega para retoques.

## Decisão principal

Quase todas as features de editor (1, 2, 3, 5, 10, 17) mexem em elementos **dentro** do iframe do frame.
Hoje a ponte (`src/lib/iframeBridge.ts`) só sabe 3 coisas: selecionar, aplicar estilo inline e devolver o HTML.
Se cada feature estender a ponte à sua maneira, ficam 6 protocolos a pisarem-se.

→ **Fase 0 primeiro: Ponte v2.** É um protocolo de comandos único, com ids estáveis por elemento. Todas as features
de editor passam a ser só UI por cima dele. Sem isto, nada da Fase 1 deve começar.

## Fase 0 — Fundação (bloqueia tudo o resto)

| # | O quê | Tam. |
|---|---|---|
| 0.1 | `git init` + `.gitignore` (já existe) + `LICENSE` MIT + primeiro commit. Também é pré-requisito do #16. ✅ | S |
| 0.2 | **Ponte v2** — ver abaixo ✅ (`src/lib/domOps.ts`, `bridgeClient.ts`) | M |
| 0.3 | Vitest + happy-dom para testar as operações DOM da ponte sem browser ✅ (`pnpm test`, 15 testes) | S |

**Ponte v2 — contrato**
- Ids: cada elemento recebe `data-mid="m-xxxx"` **só em memória** dentro do iframe, e o id é removido ao gravar.
  O HTML em disco fica limpo e os agentes não têm de preservar nada. Se um agente recarregar o frame, a seleção
  volta pelo seletor CSS (comando `find`). ✅ Decidido e feito.
- Comandos parent → iframe (todos com `frameId` e verificação de `e.source`, como já está):
  `select`, `hover`, `get-tree`, `set-style`, `set-attr`, `set-text`, `insert {parentMid, index, html}`,
  `move {mid, parentMid, index}`, `remove`, `duplicate`, `wrap {display:flex}`, `exec-rich-text`.
- Eventos iframe → parent: `tree {nodes}` (a cada mutação, com debounce), `selected {mid, computed}`,
  `html-updated` (como hoje).
- As operações DOM vivem num módulo puro (`src/lib/domOps.ts`) que é serializado para dentro do iframe.
  Assim pode ser testado no 0.3.
- O undo continua por snapshot de HTML do frame (o `pushHistory` atual chega).

## Fase 1 — Essenciais (editor a sério)

Ordem recomendada: 2 → 3 → 5 → 1 → 4. A árvore de camadas (2) é a forma de ver e selecionar o que 1, 3 e 5 editam.

| # | Feature | Depende de | Tam. | Notas / critério de "feito" |
|---|---|---|---|---|
| 2 | **Árvore de camadas** na sidebar esquerda | 0.2 | M | Tab "Layers" ao lado de Frames. Expandir/colapsar; clicar seleciona no iframe e vice-versa; drag para reordenar (`move`); olho = `display:none` via `data-mhidden`; duplicar/apagar; renomear = `data-name`. |
| 3 | **Inspector Flex/Grid** | 0.2 | M | Secção "Layout" no RightInspector: direction, gap, align, justify, wrap, grid cols. Hug/Fill/Fixed traduz para `width: fit-content / 100% (ou flex:1) / Npx`. Botão "Auto layout" = `wrap` com flex. |
| 5 | **Color picker OKLCH + alpha + filtros** | 0.2 | M | Picker próprio (área L×C + barra H + alpha), com saída `oklch(L C H / a)` e chips das `var(--*)` de tokens.css. Secção Effects: `filter: blur/brightness`, `backdrop-filter: blur`. Sem libs pesadas; o `culori` (~15kb) dá as conversões. |
| 1 | **Desenhar R / O / T / I** | 0.2, 2 | M | Atalhos no BottomDock. Arrastar dentro de um frame em modo inspect cria `div` / `div` com radius 50% / `p` contenteditable / `img`. Inserção: absoluto se o pai não for flex, filho normal se for. O I abre o file picker (reusa o #4). |
| 4 | **Upload / drag & drop de imagens** | — (servidor), 1 para inserir no frame | S–M | `POST /api/assets` (multer ou raw body, limite de 15MB, só tipos de imagem, nome sanitizado e com hash) → `workspace/assets/`. Largar no canvas vazio = frame novo com a imagem; largar num frame = `insert <img src="/api/assets/...">`. O screenshot headless precisa de resolver `/api/assets` (hoje usa `setContent`, por isso é preciso pôr `baseURL`). |

## Fase 1b — Essenciais em falta (comparação com o Elyx, 17/12)

Tirado dos menus e da UI do Elyx (o Paper ficou no ecrã de criar equipa e não foi explorado). Nada disto estava no roadmap. A ordem é a de impacto no uso diário.

| # | Feature | Tam. | Notas / critério de "feito" |
|---|---|---|---|
| 20 | **Atalhos de elemento em modo Inspect** | S | Delete apaga, ⌘D duplica, Enter seleciona o filho, Shift+Enter o pai, Tab/Shift+Tab o irmão seguinte/anterior, Esc sobe ao frame. Hoje só o Delete de frames existe. A ponte já tem `remove`, `duplicate` e `select`; falta reencaminhar as teclas do iframe. |
| 21 | **Copiar / colar layers** (dentro e entre frames) | S | ⌘C guarda o outerHTML limpo (`cleanOuterHtml`), ⌘V faz `insert` a seguir à seleção ou dentro do frame alvo. "Copy/Paste appearance" (⌥⌘C/⌥⌘V) copia só o `style` e as classes. |
| 22 | **Agrupar / desagrupar** ⌘G / ⇧⌘G | S | Agrupar = `wrap` (já existe) com `display:flex` opcional ("Group as Stack"). Falta o op `unwrap`. |
| 23 | **Export** | S–M | Por frame ou layer: PNG @1x/2x (o endpoint de screenshot já existe), HTML standalone com tokens inline, e "Copy code". Botão no inspector + menu de contexto. |
| 24 | **Fila de revisão da IA** | M | No Elyx cada pedido fica "To Review" numa lista de agentes, com aceitar/rejeitar. Aqui: guardar o antes/depois de cada edição da IA, com um painel com diff visual (screenshot) e Accept/Revert. Liga com o #16. |
| 25 | **Biblioteca de blocos com thumbnails** | M | O painel Components do Elyx mostra `blocks/`, `screens/` e `controls/` com preview, pesquisa e filtro. É o #19 que estava pendente. Arrastar um bloco para o canvas insere-o. Começa antes dos componentes a sério (#15). |
| 26 | **Z-order e menu de contexto** | S | Bring forward / send backward para frames e layers, e um menu de clique direito com as ações acima. |

Menores, para depois: conta-gotas, rodar/espelhar, "Zoom to selection", navegação para trás/para a frente entre frames e input por voz no prompt.

## Fase 2 — Qualidade de vida

| # | Feature | Depende de | Tam. | Notas |
|---|---|---|---|---|
| 6 | **CodeMirror 6** em Code / Tokens / Design | — | S | `@codemirror/lang-html`, `lang-css`, `lang-markdown`. Autocomplete de `var(--…)` lido de tokens.css. Substitui as 3 `<textarea>`. Independente do resto: **bom candidato a paralelo**. |
| 7 | **Command palette ⌘K** | — | S | `cmdk` (~10kb). Fontes: frames, páginas, ações do store (novo frame, duplicar, dark mode, extract taste), presets de shader. Independente: **paralelo**. |
| 9 | **Alinhar / distribuir** | — | S | O marquee e o `selectedIds` já existem em `Canvas.tsx`. Falta a barra flutuante com 6 alinhamentos + distribuir H/V + um único `commitFrame` em lote (precisa de `PATCH /api/frames` em batch para não fazer N writes). |
| 10 | **Rich text inline** | 0.2 | M | Num `contenteditable`, a seleção vira `<strong>/<em>/<span style="color">` via Range API (não `execCommand`, que está deprecated). Uma mini toolbar flutua sobre a seleção. |
| 8 | **Abrir pasta + CLI `npx mache ./pasta`** | — | M | `bin/mache.js`: arranca o servidor com `WORKSPACE_DIR` e abre o browser. No UI, "Open folder" exige trocar o workspace com o servidor a correr (`storage` e `watcher` recriados). Publicar no npm é passo à parte e precisa do teu `go`. |

## Fase 3 — Diferenciais

| # | Feature | Depende de | Tam. | Notas / riscos |
|---|---|---|---|---|
| 11 | **Daemon persistente** | — | M | `command-code acp` e `opencode acp/serve` existem (verificado com `--help`). Um processo ACP é mantido vivo por workspace, com reconexão e timeout. Meta: edição < 1s. **Risco:** latência real do modelo; o arranque do CLI é só parte dos ~3–5s atuais. Medir primeiro com o perf log que já existe. |
| 12 | **Streaming de HTML** | 11 (ideal) | M | `command-code -p --output-format json` dá NDJSON; o `claude` tem `stream-json`. Só faz sentido para HTML completo (frames novos ou `html`), porque patches `find/replace` não dão para mostrar a meio. Parser JSON incremental → `frame:stream` por WS → iframe re-render com throttle a 150ms. |
| 14 | **Token contexts (Light/Dark/Brand)** | — | M | `tokens.css` passa a ter `[data-theme="dark"] { … }`. O frame ganha `theme`, e "View as" duplica a vista (não o ficheiro) lado a lado. Barato e vistoso. |
| 16 | **Histórico visual / git diff** | 0.1 | M–L | Cada edição de agente = commit automático num branch `mache/history` (opt-in). A UI mostra antes/depois lado a lado com screenshot ou slider. **Regra:** commits automáticos só se ativares, e nunca push. |
| 17 | **Protótipos clicáveis** | 0.2 | M | `data-link="frame-id"` em elementos, ligado pelo inspector com setas no canvas. O modo Play navega entre frames com fullscreen e transição. |
| 13 | **Snapshot de sites** | — | L | Reusa o headless do taste: escolher uma secção (seletor ou clique) → inline dos computed styles relevantes → HTML/CSS limpo. **Risco:** qualidade (CSS de sites reais é sujo) e direitos (só para referência pessoal, como o taste já avisa). |
| 15 | **Componentes + import React** | 0.2, 2 | L | Componentes = HTML com `<slot>` e props como `data-prop-*`, com instâncias ligadas por `data-component`. Importar React real do repo = renderizar com Vite SSR para HTML estático. É a feature mais pesada e arriscada, por isso fica no fim. |
| 18 | **App desktop** | 8 | M | **Tauri** em vez de Electron: binário pequeno e já tens Chrome para o headless. O servidor Node vai como sidecar. Só no fim, quando o resto estiver estável. |

## O que pode correr em paralelo

Depois da Fase 0 há 3 frentes que não tocam nos mesmos ficheiros:
- **A — Editor** (2, 3, 5, 1, 10): `iframeBridge.ts`, `domOps.ts`, `RightInspector.tsx`, `LeftSidebar.tsx` (tab Layers). Sequencial dentro da frente.
- **B — Shell** (6, 7, 9): `LeftSidebar.tsx` (só as textareas), `RightInspector.tsx` (só a tab Code), novo `CommandPalette.tsx`, `Canvas.tsx`.
  ⚠️ Toca em 2 ficheiros da frente A, por isso tem de ir depois do 2 e do 3, ou extrair primeiro as textareas para um `CodeEditor.tsx`.
- **C — Servidor/IA** (4 servidor, 11, 12, 8): `server/*`, sem tocar em `src/` exceto o mínimo.

Regra: nunca dois agentes no mesmo ficheiro. Cada frente no seu branch ou worktree, o que exige o 0.1.

## Riscos transversais

- **Sem testes hoje.** A 0.3 cobre a ponte. Para o UI usamos o `ver-ecras` (screenshots em vários tamanhos) depois de cada feature.
- ~~Ids `data-mid` no HTML~~ resolvido: os ids ficam só em memória (ver 0.2).
- **Sandbox dos iframes** (fix desta sessão): as imagens de `/api/assets` carregam na mesma porque `<img>` cross-origin funciona num iframe com origem opaca. Confirmar no #4.

## Proposta de arranque

1. 0.1 git init + commit (precisa do teu ok para o commit)
2. 0.2 + 0.3 Ponte v2 com testes
3. #2 Layers, depois #3 Flex/Grid → primeiro marco usável como editor
4. Em paralelo com o 3: #6 CodeMirror + #7 ⌘K (frente B, depois de extrair o `CodeEditor.tsx`)
