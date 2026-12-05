# Verificação de procedência e identidade física no replay

Revisão independente de F1–F4 de [replay-spool-projection-review.md](replay-spool-projection-review.md), em `b9d825e8b11af033110cf7e060d2901ef97b7d8a`.
Correções examinadas: `d0116cd4699591a3314f2843968ae348504a3787`, procedência, e `84dc5e1cd7ec909ee81e61d9cc3fbc814dc35801`, identidade física.
Esta verificação não autoriza publicação nem encerra a aceitação do projeto.

## Resultado por achado

| Achado    | Encerramento                     | Evidência executada                                                                                                                                                                                                                                                                                                          |
| --------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1, alta  | Encerrado no escopo original     | Serviço diferente, registro arquivado, ID duplicado e seleção legada não fornecem cor, percentual ou gramas do inventário. No caso original de PLA vermelho, a cor permanece `FF0000FF`, a correspondência retorna `match` e a quantidade é `Quantidade desconhecida`.                                                       |
| F2, alta  | Encerrado                        | Com PLA vermelho no slot 0, verde no slot 1 e inventário azul no slot 1, seleção ausente, legada, serviço diferente, duplicidade, arquivo ou dados desatualizados produzem sugestão `[0]` e argumentos `{ sha256: "a".repeat(64), plate: 1, ams_mapping: [0] }`. Nenhuma cor do inventário aparece nos materiais projetados. |
| F3, alta  | Encerrado para os contraexemplos | Somente `ams:1:0` produz `[4]`. A lista esparsa e fora de ordem `[ams:3:2, ams:1:0]` produz `[14]`. Com `[ams:0:0 PETG, external PLA]`, a sugestão é `[-1]`; tanto essa escolha quanto `[1]` são recusadas pelo construtor. A bobina externa não vira a bandeja `ams:0:1`.                                                   |
| F4, média | Encerrado                        | Relógio de 50 s, recebimento recente e inventário recente, mas observação da impressora em 10 s: `stale === true`, `live === false`, sem gramas, percentual ou cor do inventário. A quantidade continua desconhecida e os argumentos calculados usam `[0]`.                                                                  |

`activeSlotSpools` aplica a elegibilidade também à cor e ao percentual. A leitura confirmada exige fazenda, impressora, atribuição e agente correspondentes. As sondagens também recusaram divergências nesses quatro campos, inventário desatualizado e observação histórica.

Com vínculo confirmado válido e `remainingGrams: null`, a quantidade é desconhecida e o percentual não aparece. A cor confirmada azul continua elegível, e pode sugerir `[1]`. Isso não é influência de vínculo inválido: o valor nulo invalida a quantidade, não a identidade confirmada. No contraexemplo original de F1, essa cor ainda retorna `colour-differs`.

Zero confirmado permanece literal `0`. Com percentual de 25, o texto é `0 g restantes; 25%, informado pelo Spoolman`. Sem percentual, é `0 g restantes`. Nenhum peso inicial foi acrescentado.

## Método e limites da evidência

Uma sondagem temporária externa ao repositório executou os módulos reais `activeSlotSpools`, `liveReplayIndex`, `suggestMapping`, `chosenReplaySlot`, `matchFilament`, `filamentAmountView`, `confirmationError` e `buildArgs`. Usou estado sintético, armazenamento em `Map` e comparações literais com `node:assert/strict`. O construtor produz os argumentos que o cliente assina; a sondagem não assinou nem enviou comandos.

Execução: empacotamento da sondagem com a API do esbuild, seguido de `node "$ORQ_TMP/probe.mjs"`. As 24 verificações nomeadas passaram, com saída zero. A sondagem e seu registro ficam no diretório local de evidências da tarefa, fora do repositório. O esbuild `0.28.2` e o Zod `4.6.7` vieram da instalação existente e correspondem às versões deste lockfile. Não houve instalação.

Nenhum arquivo de implementação ou teste mudou. Nenhum teste existente foi reexecutado. A verificação documental usa somente Prettier neste arquivo e `git diff --check`. Lint, typecheck e build pertencem ao gate nativo e não foram executados nesta revisão. Integração, banco, segurança integrada, navegador, e2e e aceitação final permanecem pendentes pelas regras do projeto.

Gortex informou índice primário desatualizado. A consulta limitada de `activeSlotSpools` não retornou antes da interrupção. A navegação atual usou leituras limitadas e `rg`, sem indexação ou alteração de hooks.

## Confirmação e autoridade

A leitura do código confirma que `ReplayDialog.confirm` exige ausência de erro, confirmação da mesa e ausência de resultado anterior. A seleção é revalidada antes do envio. A sondagem verificou literalmente `Confirme que a mesa está limpa.` quando essa confirmação falta.

O issuer fornece a capability assinada. `pause-command-client.ts` inclui `args` no comando V2 assinado pela chave do navegador e reserva um comando por sessão. O Connector passa o wire ao dispatcher, que verifica assinatura, capability, escopo, validade e observação corrente antes do driver. O caminho de envelope de API continua separado. A correção não concede escopo nem cria autoridade nova.

Os arquivos do diálogo, cliente de comando, dispatcher e `replay-live.ts` não diferem da base `073a5a57` desta revisão original. `sendLibraryReplay` continua retornando imediatamente em resultado incerto ou recusa explícita. Suas tentativas preexistentes limitam-se ao resultado sem envio e sem recusa. Esses pontos foram rastreados no código, sem execução de transporte ou enforcement integrado.

Não há severidade residual concreta de F1–F4 nos casos executados. A bobina externa permanece indisponível para associação AMS, com recusa explícita. Esta revisão não cobre F5–F7, novos formatos de slot, hardware nem o mapeamento histórico pendente da recuperação de tentativas. Não altera recuperação, retry ou regras de envio físico.
