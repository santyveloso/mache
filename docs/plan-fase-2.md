# Fase 2: ship it faster (18/12)

Ordem da ROADMAP ("Direção 18/12"), do mais importante para o menos importante.

## #27 Ship: export de código
- `server/ship.ts`: converte um frame em
  - **HTML**: documento standalone (já existe: `buildDocument`);
  - **React**: componente `.tsx` com o CSS num `<style>`. Conversão de atributos: `class` passa a `className`, `for` a `htmlFor`, `style="…"` passa a objeto, tags void fecham, e atributos de SVG/ARIA/data ficam corretos.
    Tailwind não: converter CSS arbitrário em classes Tailwind sai mal e engana. Fica para depois, se fizer falta.
- `POST /api/ship { frameIds, format, dir }` escreve numa pasta do disco (caminho absoluto escolhido por ti, lembrado em `workspace/.mache-ship.json`). Em HTML gera um site: um `.html` por frame, `index.html` = primeiro, links dos flows (#17) já apontados aos ficheiros e assets copiados. Em React gera um componente por frame + `index.ts`.
- `GET /api/frames/:id/export.tsx` para descarregar um só.
- UI: botão **Ship** na top bar → diálogo com âmbito (selecionados / página), formato, pasta e a lista de ficheiros escritos.
  "Copy code" ganha a opção React.

## #28 Variantes rápidas
- `POST /api/frames/:id/variants { prompt, count: 3 }`: N chamadas à IA em paralelo, cada uma com uma direção diferente, e cada uma escreve **um frame novo** (que aparece como fantasma a desenhar-se) numa fila por baixo do original.
- Entram na fila de revisão como `kind: 'variants'`: cada variante mostra **Pick**. Escolher uma substitui o original por ela e apaga as outras; o Revert apaga todas.
- UI: botão "3 variants" na barra de prompt, com atalho ⌘⏎.

## #17 Flows clicáveis
- `data-link="<frameId>"` num elemento. Com um elemento selecionado, o inspector mostra "Link to…" com a lista de frames da página.
- O canvas desenha uma seta de cada elemento ligado até ao frame destino (no modo Frame; o iframe reporta as caixas dos links).
- Modo **Present** (botão na top bar, ou `P`): fullscreen com o frame selecionado, onde clicar num link navega para o destino com transição. Esc sai.

## #4 Upload de imagens
- `POST /api/assets` (raw body, só imagens, ≤ 15 MB, nome com hash) → `workspace/assets/`.
- Largar um ficheiro no canvas vazio cria um frame novo com a imagem; largar sobre um frame insere a imagem a seguir ao elemento selecionado ou no fim do frame. Também funciona colar uma imagem com ⌘V.
- O screenshot headless e o export resolvem `/api/assets/…`.

## #7 Command palette ⌘K
- Sem dependência nova: lista filtrável com frames, páginas, blocos da biblioteca e ações (novo frame, Ship, Present, dark mode, Extract Taste, aceitar tudo, ir para a página…).

## #8 `npx mache ./pasta`
- `bin/mache.js` + `"bin"` no package.json: arranca o servidor com `WORKSPACE_DIR=./pasta` (cria-a com tokens e um frame de exemplo se estiver vazia) e abre o browser.
  Publicar no npm fica para quando deres `go`.

## Feito quando
- typecheck, testes e build passam; os conversores (React, ship) e o parser de links têm testes.
- QA no browser numa página temporária, uma feature de cada vez.

## Resultado (18/12)

Tudo testado no browser numa página temporária, que já foi apagada.

- **Ship:**
  - Um site HTML de 2 ecrãs foi escrito numa pasta: `index.html` com o link para o 2.º ecrã, `tokens.css` e a imagem copiada para `assets/`.
  - O export React deu 14 componentes, todos a compilar sem erros (verificado com TypeScript).
- **Variantes:**
  - 3 variantes em ~6s, desenhadas em paralelo.
  - Com as direções novas, saem bem diferentes: bold escura, split com visual, minimal.
  - O Pick substitui o original e apaga as outras, e a escolha fica revertível.
  - Uma variante chegou a falhar por JSON partido. O parser tolerante passou a recuperar os frames nesse caso.
- **Flows:**
  - "Link to" no inspector desenha a seta no canvas.
  - No Present (`P`), clicar no elemento ligado navega para o ecrã destino; Esc sai.
- **Imagens:**
  - Upload, render headless, export HTML (com a imagem embutida) e CSP nos SVG verificados.
  - Bug encontrado: o browser bloqueia pedidos a localhost feitos de dentro de iframes sandbox. Por isso as imagens chegam ao frame como data URL e o ficheiro grava sempre `/api/assets/…`.
- **⌘K:**
  - Pesquisa frames, páginas, blocos e ações; Enter executa.
  - Corrigido um bug em que apareciam ações que não batiam com a pesquisa.
- **CLI:** `node bin/mache.js <pasta>` cria o workspace, escolhe uma porta livre e serve a UI e a biblioteca.

Não testado:
- Arrastar ficheiros reais para o canvas e colar imagens do clipboard (o browser de teste não consegue simular isso). O caminho do upload foi testado pela API.
- Publicar no npm: fica para quando deres `go`.

Falta: daemon ACP (fase de velocidade), a medir contra o baseline de `plan-velocidade.md`.
