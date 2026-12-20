# Plano — Velocidade (#11 + #12)

Data: 2026-12-18. Direção: "design fast, ship it faster" (ver ROADMAP).

## Medições (command-code 1.99, deepseek-v4.1-flash-ultrafast)

| Medida | Valor |
|---|---|
| Edições na app (perf log, últimas 19) | mediana 3,7s · p90 9,7s · prompt mediano 8,3k chars |
| `command-code -p` trivial | 1,1s no total |
| Arranque do CLI até `model_request_start` | ~0,45s |
| Primeiro `text_delta` (NDJSON) | ~1,1–1,9s |
| `--effort off` vs `low` numa edição média | sem thinking (0 vs ~1,3k chars) · 0,3–0,5s mais rápido em média |

Conclusões:
1. O tempo está no modelo, não no arranque. Um daemon (ACP) poupa ~0,45s por pedido: útil mas não é o maior ganho.
2. O maior ganho **percebido** é streaming: o `--output-format json` dá `text_delta` token a token. Um frame novo
   pode começar a aparecer a ~1,2s em vez de surgir pronto aos 4–10s.
3. O thinking não ajuda em edições pequenas: `--effort off` para edições com seleção ou notas curtas, `low` para
   frames novos e pedidos longos.

## Passos

1. **Streaming no runner do command-code**: `--output-format json`, parse NDJSON, acumular `text_delta`, callback
   `onDelta(textSoFar)`. Fallback para texto se o CLI falhar.
2. **Parser incremental de frames** (`server/streamParse.ts`, com testes): de um JSON incompleto
   `{"frames":[{"name":…,"html":"<sty…` tirar `name`, `background`, `width` e o `html` parcial de cada frame.
3. **Eventos WS**:
   - `frame:stream` → `{ key, frameId?, pageId, x, y, width, height, name, background, html }`, com throttle de 150ms.
     Frames novos aparecem como "fantasmas" só de leitura na posição final; o "gerar frame" da prompt bar
     escreve no próprio frame placeholder.
   - `frame:stream-end` → `{ keys }` remove os fantasmas quando os frames reais são criados.
   - `frame:agent-active` ganha `phase` (`thinking` | `writing`) e `chars`, para edições por patch (que não dá para
     mostrar a meio).
4. **Esforço adaptativo**: `off` para edições rápidas, `low` para o resto.
5. **Medir** antes/depois com o perf log (`firstByteMs` passa a ser o primeiro `text_delta` real).

Depois (não neste passo): daemon ACP por workspace, se as medições mostrarem que os ~0,45s ainda pesam.

## Critério de "feito"

- Pedir 2 ecrãs novos: o primeiro começa a desenhar-se em < 2s, e os frames finais ficam no sítio dos fantasmas.
- Uma edição com seleção mostra "a escrever…" com o número de caracteres a subir e termina mais depressa que hoje.
- Typecheck, testes e QA no browser sem erros na consola.

## Resultado (18/12)

Pedido de teste: "cria mais 2 screens a seguir a esta: pricing com 3 planos e um FAQ" (mesmo frame e o mesmo prompt).

| | antes | depois |
|---|---|---|
| primeiro sinal no canvas | nada até ao fim | fantasma a desenhar-se aos ~4,3s |
| frames finais no canvas | 17,9s | 6,8s |
| gravar (medir alturas) | 7,5s (Chrome lançado de novo para cada frame) | ~0s (frames criados logo, alturas ajustadas depois num Chrome partilhado) |
| effort em pedidos curtos | low (thinking ~11k chars, +3,5s) | off (mesma qualidade visual no teste) |

- Os frames finais ficam no sítio dos fantasmas.
- Uma edição normal mostra "writing · N" com os caracteres a subir.
- O primeiro token está a demorar 3–5s hoje, mesmo num `-p` trivial fora da app. É latência do provider ou do CLI, não da app: o próximo passo é o daemon ACP (evita o arranque do CLI a cada pedido), medido contra este baseline.
