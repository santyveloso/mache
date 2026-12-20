# Plano — Velocidade v2: edições quase instantâneas

Data: 2026-12-18. Objetivo: "quero que seja near instant".

## Medições de hoje (command-code 1.100, deepseek-v4.1-flash-fast)

| Medida | Valor |
|---|---|
| `-p "Reply with just: ok"` | 2,4–4,1s no total; arranque do CLI até ao pedido ~0,5s |
| Tokens de entrada desse "ok" | **~14,3k**: é o prompt de agente do próprio CLI, que vai em todos os pedidos e não há flag para o tirar (`--safe-mode --no-plugins` não muda nada) |
| Processo pré-lançado, prompt por stdin | 5,0s: não ganha nada |
| ACP com sessão viva | 1,8–7,8s, com thinking e prompt de agente: pior |
| Edições na app (perf log) | primeiro token 3–8s, total 5–7s |

Conclusão: pelo Command Code, uma edição feita pela IA nunca fica abaixo de ~2,5s. O daemon ACP não resolve isto.
"Near instant" tem de vir de **não esperar pelo modelo** quando não é preciso.

## Passos

1. **Edições instantâneas locais (sem IA)** — `src/lib/quickEdit.ts` + testes.
   - Com um elemento selecionado, o prompt é interpretado no browser (PT e EN). Se for um pedido simples, aplica-se pela ponte em < 50ms.
   - Cobre: cores (texto, fundo, borda; nomes, hex, rgb/oklch, tokens), tamanho de letra (maior/menor/Npx), peso,
     itálico, sublinhado, maiúsculas, alinhamento, padding/margin/gap, cantos, sombra, borda, opacidade, largura
     total, esconder, apagar e trocar o texto.
   - Várias ordens num só prompt ("azul e bold, padding 24") também contam.
   - Conservador: se sobrar alguma palavra que não percebe, vai para a IA como hoje. Nunca adivinha.
   - O undo funciona como numa edição manual. A barra mostra "⚡ instant".
   - Sem elemento selecionado e com um frame selecionado: "fundo X" muda o fundo do frame.
2. **Medir**: a edição instantânea é medida no browser, desde o Enter até o HTML estar gravado.

## Depois (precisa de decisão)

- **Via rápida por API direta** (DeepSeek ou OpenRouter com a chave dele). Sem o prompt de agente de 14k tokens, o
  primeiro token deve chegar em ~0,5–1s. O caminho OpenAI-compatível já existe na app; falta pô-lo em streaming.
  Implica uma chave e um custo novo, por isso só com `go`.
- Aplicar os patches à medida que chegam no stream (poupa ≤ 1s em edições com vários patches).

## Feito quando

- "vermelho", "maior e bold", "padding 24", "texto: Começar agora" aplicam-se em < 100ms, sem chamar a IA.
- "faz isto mais premium" continua a ir para a IA.
- Typecheck, testes e QA no browser.

## Resultado (18/12)

- No browser, com o título selecionado, "vermelho e maior" aplicou-se em **109ms** sem chamar a IA. O tempo inclui a gravação e a atualização do inspector.
- Também testados:
  - "texto: Começar agora" e "azul escuro, arredondado e sombra" no botão: ~120ms cada.
  - Undo (o redo não foi testado).
- Pedidos vagos ("faz isto mais premium", "adiciona um botão de login") vão para a IA. Isto está coberto por testes.
  Não fiz uma chamada real à IA, para não gastar plano.
- **Bug corrigido pelo caminho:** um undo de volta ao HTML original não recarregava o frame. Como o frame continuava a mostrar a versão editada, a edição seguinte gravava-a outra vez por cima do undo, e perdia-se o undo. Afetava também as edições manuais. Agora o frame recarrega sempre que o DOM vivo difere do HTML que chega.

## Mod leve do Command Code (18/12)

O Command Code continua a ser o motor, mas o pedido vai sem o prompt de agente de código.

- `cc-mod/lean.ts` é um mod do próprio Command Code: troca o system prompt do CLI por uma linha e desliga os schemas das ferramentas.
  - Num "responde ok": 14.357 → 417 tokens de entrada, e primeiro token em ~1,2–1,5s em vez de ~1,6–2,0s.
  - O nosso prompt de design (instruções, tokens, DESIGN.md, contexto da página) vai inteiro na mensagem.
  - Se o mod falhar (por exemplo depois de uma atualização do CLI), a app volta sozinha ao CLI normal. `MACHE_CC_LEAN=0` desliga-o.
- **A/B às cegas, 6 pedidos reais × 2 caminhos** (página `zz-ab` no canvas; o modo leve é 1Y, 2Y, 3Y, 4Y, 5X e 6Y):
  - Qualidade ao mesmo nível em todos os pares. Não se adivinha qual é qual.
  - Edições: leve 1,6–2,2s contra normal 1,9–2,75s.
  - Uma falha de JSON no leve (ecrã de settings) não se repetiu em 5 corridas seguidas, e o normal também já tinha falhado JSON antes.
- **Ecrãs novos sem thinking** (ideia #7 do Neon, confirmada no código): `generateFrameWithAi` tinha `effort: 'low'` fixo. Passou a `off` em prompts curtos.
  - Com o leve: 2,6s, 4,8s e um outlier de 17s, contra 5–12s antes.
  - Qualidade verificada nos 3 ecrãs.

## Plano do Gemini 4 Neon

Está em `neon-velocidade-20x.md`. Ideias, por ordem de custo/benefício:

- **Locais, sem custo novo:**
  - Aplicar o patch no DOM vivo em vez de recarregar o iframe (~100ms).
  - Aplicar os patches à medida que chegam no stream.
  - Mandar só o elemento e o CSS dele quando há seleção (~400–650ms, com risco médio de qualidade).
  - Cache de tokens.css, DESIGN.md e config em memória.
- **Gastam mais plano:**
  - Pedido especulativo enquanto escreves (quando paras 180ms).
  - Pré-calcular 8 variações quando clicas num elemento.
- **Grandes:**
  - Modelo local de 3–4B no Mac (MLX) para edições.
  - "Blueprint" de ~150 tokens compilado localmente para HTML: ecrã em ~400ms, mas com risco de parecer template.

## Mudanças do Neon, validadas (18/12)

O Neon implementou as ideias locais numa cópia isolada (sandbox, sem git). O relatório dele está em `neon-changes.md`. Eu revi o diff (22 ficheiros, ~1.900 linhas) e apliquei-o ao repo, com duas correções:
- Uma edição externa a um frame (IDE ou agente) nos 400ms a seguir a uma gravação do servidor era ignorada. Agora o servidor compara o ficheiro em disco com o que tem em memória.
- Uma mudança de posição ou tamanho adiada podia perder-se se a cache fosse invalidada antes da escrita. Agora volta a ler e aplica a mudança outra vez.

Benchmark com o mesmo modelo nos dois lados (`deepseek-v4.1-flash` normal), 6 edições reais + 1 ecrã. O "antes" correu num servidor à parte com o código anterior.

| | antes | depois |
|---|---|---|
| Edição: fim (gravada e enviada) | mediana 6,3s (3,8–9,5s) | mediana 5,3s (2,6–7,1s) |
| Edição: primeiros píxeis no frame | só no fim | mediana ~3,8s (1,8–5,3s), com o patch a entrar em stream |
| Ecrã novo | 45s (primeiro sinal 3,8s) | 34s (primeiro sinal 4,2s) |
| Edição instantânea local | 109ms | 57ms |

- Com 6 amostras e um modelo tão variável, os números são indicativos. Mesmo assim, a direção é clara: ~15% mais rápido até ao fim, e os píxeis aparecem ~40% mais cedo.
- **O que pesa mais é o modelo:** com o ultrafast, a mediana das edições era 1,38s. Com o flash normal passa para 5–6s, e os ecrãs para 34–45s.
- Typecheck, 78 testes e build passam.
- No browser: edição instantânea e undo verificados. A edição pela IA com o patch em stream está medida pelo benchmark, mas não foi vista no ecrã.

### Flash-fast (depois de ficar como modelo, 18/12)

Mesmo benchmark (6 edições + 1 ecrã) com o código atual:
- Edições: fim com mediana 2,8s (1,9–5,5s); primeiros píxeis com mediana ~2,2s (1,6–4,7s).
- Ecrã novo: 10,1s até ao fim, primeiro sinal 1,6s.
- Para comparar: o flash normal deu 5,3s / 3,8s / 34s, e o ultrafast (com o código antigo) deu uma mediana de 1,38s.

## Ronda 2 do Neon (18/12): só o daemon ficou

O Neon entregou 6 mudanças atrás de flags (relatório em `neon-changes-r2.md`). Medi cada uma com IA real (flash-fast) num servidor à parte, comparando com a referência de 6 edições + 1 ecrã: edições 2,8s até ao fim, 2,2s até aos primeiros píxeis, ecrã 10,1s.

| Configuração | Edições (fim, mediana) | Primeiros píxeis | Ecrã novo | Decisão |
|---|---|---|---|---|
| Daemon Command Code (ACP sempre vivo) | **1,67s** | **1,24s** | 8,3s | **fica, ligado por defeito** |
| Daemon + cache de prompt + edição compacta | 1,93s | 1,48s | — | sai: sem ganho |
| Daemon + HTML compacto + ecrã em texto cru | — | — | 7,9s | sai: ganho dentro do ruído, e o HTML exportado fica ilegível |
| Daemon + ecrã em 3 secções paralelas | — | — | 11,8s | sai: mais lento e com 4x os pedidos |

- Com o código final, o benchmark no servidor de dev deu: edições com mediana 1,75s e primeiros píxeis ~1,0s.
- A qualidade dos ecrãs ficou equivalente nas três variantes (vista lado a lado).
- O daemon tem 2 processos `command-code` vivos com o mod leve. Se falhar, volta a lançar o CLI a cada pedido. Desliga-se com `MACHE_CC_DAEMON=0` e o número de processos regula-se com `MACHE_CC_DAEMON_WORKERS`.
- Fecham ao sair do servidor (SIGINT/SIGTERM), e um reinício do `tsx watch` não deixou órfãos.
- O código das outras 5 mudanças foi removido. Typecheck, 84 testes e build passam.
