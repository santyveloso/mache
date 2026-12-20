# Fase 1b: edição rápida de elementos (18/12)

Objetivo: tudo o que se faz a um elemento dentro de um frame deve ter atalho e menu, sem abrir o inspector.
Base: Bridge v2 (`createDomOps`, comandos `mache:cmd`). Cada feature nova é uma op nova, testada em `domOps.test.ts`.

## 1. Atalhos de elemento (#20)
- Novas ops: `nav {mid, to: child|parent|next|prev}` devolve o mid alvo (ou null).
- O iframe passa a encaminhar teclas ao parent (`mache:key`) quando está em modo inspect, para os atalhos
  funcionarem com o foco dentro do frame.
- Parent (`src/lib/elementActions.ts`): Delete/Backspace remove, ⌘D duplica e seleciona a cópia,
  Enter → primeiro filho, Shift+Enter → pai, Tab / Shift+Tab → irmão seguinte / anterior, Esc limpa.
- Frames continuam com os atalhos de hoje quando não há elemento selecionado.

## 2. Copiar/colar (#21)
- ⌘C guarda o `cleanOuterHtml` num clipboard interno (e no clipboard do sistema como texto).
- ⌘V cola a seguir ao elemento selecionado, em qualquer frame; sem elemento selecionado cola no fim do frame.
- ⌥⌘C copia a aparência (estilos computados visuais), ⌥⌘V aplica só o que difere no alvo (op `paste-style`).

## 3. Agrupar (#22)
- Multi-seleção de elementos irmãos: Shift+clique no frame e no Layers.
- ⌘G: op `group {mids}` embrulha num div que herda display/flex/gap do pai, para o layout não saltar.
- ⇧⌘G: op `ungroup {mid}` substitui o elemento pelos filhos.

## 4. Z-order e menu (#26)
- Op `reorder {mid, to: front|forward|backward|back}` na ordem do DOM (= ordem do Layers).
  ⌘] ⌘[ ⌥⌘] ⌥⌘[.
- Clique direito num elemento (inspect) ou num frame abre um menu com todas as ações acima + export.

## 5. Export (#23)
- `GET /api/frames/:id/screenshot?scale=2&download=1` → PNG @2x.
- `GET /api/frames/:id/export.html` → HTML standalone (tokens, fundo, sem camadas escondidas).
- "Copy code" copia o HTML do frame ou do elemento selecionado.
- Botões no inspector do frame e no menu de clique direito.

## 6. Fila de revisão da IA (#24)
- As edições continuam a aparecer logo (velocidade), mas ficam "To review" até Accept ou Revert.
- Servidor: `workspace/.mache-reviews.json` com `{id, frameId, beforeHtml?, createdFrameIds[], note, createdAt}`.
  Criado em cada `applyAnnotationResult` e na geração de frames novos.
- `POST /api/reviews/:id/accept` apaga a entrada; `/revert` repõe o HTML anterior e apaga os frames criados.
- UI: etiqueta "To review · Accept · Revert" no nome do frame e um contador na top bar.

## 7. Biblioteca (#25, era #19)
- `workspace/library/{blocks,screens,controls}/*.html` + seeds de fábrica em `server/library-seed/`.
- `GET /api/library`, `GET /api/library/:cat/:name/thumb.png` (cache em `workspace/library/.thumbs`),
  `POST /api/library` para guardar o elemento ou frame selecionado.
- Separador "Library" na sidebar: grelha com thumbnails, pesquisa e filtro por categoria.
  Clique num block/control insere a seguir ao elemento selecionado (ou no fim do frame);
  clique num screen cria um frame novo na página.

## Feito quando
- typecheck + testes passam; cada op nova tem teste.
- QA no browser numa página temporária: cada atalho, copiar entre frames, agrupar/desagrupar, menu,
  export PNG/HTML, revert de uma edição da IA, inserir bloco e screen.

## Resultado (18/12)
Feito e testado no browser numa página temporária, já apagada:
- Atalhos: Enter, Tab, Shift+Enter, ⌘D, Delete.
- Copiar/colar entre frames, com o CSS a ir junto.
- Agrupar/desagrupar e z-order.
- Menu de clique direito do frame.
- Export PNG @2x e HTML.
- Biblioteca: 11 seeds com thumbnails; inserir num frame ou criar frame novo.
- Fila de revisão: badge, contador e Revert, que repõe o HTML no canvas.

Não testado com clique real: o menu de clique direito dentro de um frame. O browser de teste não consegue clicar dentro de um iframe com zoom. Usa o mesmo caminho de mensagens que já funciona para a seleção.

Bug encontrado e corrigido: depois de um revert, o iframe continuava a mostrar a versão da IA, porque guardava o último HTML que ele próprio tinha enviado e tratava o HTML reposto como eco dele próprio.

Limitação conhecida: colar noutro frame leva regras CSS pelo nome da classe. Se o frame de destino já tiver a mesma classe, essa regra também o afeta.
