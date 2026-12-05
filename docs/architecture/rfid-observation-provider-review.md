# Revisão da qualificação de inventário e das recusas RFID

## Adjudicação após a correção da fronteira do provedor

Revisão do head `3597d680fb82be7863344714896204bf6184a779`, incluindo a correção `8d50f8934202deaac4735e9774648c1c9df47754`.
A revisão original de `01daa872137f33dada8f442f4709d7378bf87e92` permanece abaixo como histórico, com suas contraprovas e blobs.
Os rótulos P1 históricos não estabelecem um desvio atual de autorização remota.

### Classificação atual

- O primeiro achado descreve o limite de uma API pura e um risco de composição futura. `offerRfidSpool` calcula sobre dados fornecidos pelo chamador. Uma flag `observed-exhaustive`, UUIDs válidos ou timestamps antigos podem produzir um resultado local, mas não concedem leitura, comando nem identidade física confirmada. O contrato original aceita entrada bruta e não contém autoridade de execução.
- O segundo achado expunha o risco de um consumidor futuro qualificar um subconjunto mutável. A correção fecha esse caminho na fronteira atual de consumo. `snapshot()` continua sendo uma cópia de apresentação, cujo descritor não autentica suas linhas. `consumeCurrent()` fornece as linhas completas pertencentes ao provedor, congeladas recursivamente, e verifica fazenda, serviço e observação vigente. Após o callback, verifica novamente a identidade do inventário e `isCurrent()`, inclusive na conclusão de uma Promise. O callback deve produzir apenas resultados consultivos, sem efeitos irreversíveis.
- O terceiro achado está corrigido na entrada do matcher. Bytes fora de 0 a 255 e uma identidade não vazia inválida junto de outra válida são recusados. As contraprovas antigas documentam o comportamento anterior, não o resultado atual.

### Chamadores e autoridade

A busca limitada por `offerRfidSpool`, `createRfidOfferProvider` e `consumeCurrent` em `apps` e `packages`, excluindo testes, encontra a função pura sem chamador de produção e o produtor local `runtime/rfid-offer-provider.ts` sem instanciação de produção.
Esse produtor usa `consumeCurrent`, confere contexto, geração, ciclo de vida e prazo, e prepara a correspondência com todas as linhas recebidas nessa fronteira.
Sua interface local admite observações do coletor, não mensagens RPC. Forjar uma implementação de `Source` em código interno não demonstra acesso remoto.

O chamador real `runtime/collect.ts` instancia `createSpoolmanProvider` e entrega snapshots a `summarizeSpoolman` e `onInventory`.
O transporte de status `webrtc/farm-status-sender.ts` filtra propostas conforme a negociação do peer. A aceitação de propostas consultivas não instancia o produtor nem autoriza comandos.
O fluxo de leitura usa `spoolman/inventory-read-session.ts`, com contexto próprio de sessão, geração e provedor. O executor `runtime/api-command.ts` exige assinatura do emissor, identidade, validade, concessão, proteção contra repetição e verificações locais de segurança.
Não foi encontrado um caminho de entrada HTTP ou RTC que leve dados arbitrários aos dois construtores RFID para obter leitura ou comando não autorizado. Assim, esta revisão não estabelece os passos de uma exploração remota. Também não prova a segurança de toda a aplicação.

A ativação das linhas extras continua sem ligação de produção e depende da decisão do proprietário. Recuperação histórica continua proibida.
Qualquer integração futura deve consumir a fronteira vigente, descartar resultados invalidados e manter as autorizações próprias de leitura e comando. Esta classificação não dispensa esses requisitos.

### Evidência limitada e verificações pendentes

Uma sondagem local independente usou o construtor real `createSpoolmanProvider`, respostas HTTP em memória e um socket falso, sem conexão externa.
Com linhas 17 e 18 da mesma tag, remover 18 da cópia de apresentação não alterou as duas linhas consumidas. O array e os extras estavam congelados, e tentativas de mutação foram recusadas.
A sondagem recusou serviço divergente, descartou o resultado assíncrono após expiração monotônica e descartou o resultado quando o callback encerrou o provedor. O descritor retido deixou de ser vigente.
A leitura do construtor confirmou ciclo de vida exclusivo, comparação de geração e invalidação por encerramento, aborto, desconexão e substituição da observação. Esses últimos cenários não foram todos executados pela sondagem.
A API pura ainda calculou uma oferta sobre entrada local válida com timestamps 1. As entradas com bytes -1, 260, 1.5, NaN e Infinity, e a combinação de `tray_uuid` válido com `tag_uid = 'invalid'`, retornaram `unresolved`.

O Gortex não vinculou este worktree a uma view. A navegação usou buscas textuais limitadas como alternativa, sem indexação.
Somente este documento foi alterado. Nenhum arquivo de teste alterado exigiu execução de suíte. Foram feitas sondagens locais e verificação de formatação e diff.
Lint, typecheck e build pertencem ao gate nativo. Integração, banco, segurança e aceitação final permanecem pendentes, sem dispensa.

## Registro histórico da revisão original

O texto seguinte descreve exclusivamente o commit original. Os rótulos de gravidade e as linhas de código referem-se àquela revisão e devem ser lidos com a adjudicação acima.

Revisão estática do commit `01daa872137f33dada8f442f4709d7378bf87e92`.
A qualificação de `8a4a85c0d62cdeee1e87354cd8ef0112baabb221` está integrada sem alteração no arquivo do provedor.
Os exemplos abaixo são contraprovas derivadas do código, sem execução de serviços ou testes.
Não comprovam publicação, ativação nem funcionamento de ponta a ponta.

## Resultado e lacunas

1. **P1: o matcher não exige a qualificação do provedor.**
   `offerRfidSpool`, em `packages/connector/src/spoolman/rfid-offer.ts:78`, aceita `inventoryState` fornecido pelo chamador.
   A função valida o formato dos identificadores e números, mas não compara fazenda, serviço, ciclo de vida ou geração com uma observação do provedor.
   Também não consulta `isCurrent`, nem verifica a idade dos dois timestamps.
   Contraprova: uma linha ativa 17 com `extra.tag = '04AA1122334455'`, identidade igual, escopo válido, `live = true`, timestamps 1 e `inventoryState = 'observed-exhaustive'` produz uma oferta mesmo sem provedor.
   Trocar `serviceId` por outro UUID válido continua permitido. Os testes existentes documentam essa propriedade.
   Isso é uma lacuna de composição, não uma prova de oferta publicada: a busca por `offerRfidSpool` em `packages` e `apps` encontra apenas sua definição em código de produto neste commit.

2. **P1: a qualificação não vincula o conteúdo entregue ao consumidor.**
   `snapshot`, em `packages/connector/src/runtime/spoolman-provider.ts:110`, clona o inventário e entrega um objeto mutável.
   O descritor congelado contém o intervalo e o ciclo de vida, mas sua função consulta o estado interno, não o conteúdo do clone.
   Contraprova: após uma leitura válida com linhas 17 e 18 de mesma tag, remover 18 de `snapshot.inventory.items` não revoga `snapshot.qualification`.
   Um futuro consumidor que use esse clone reduzido e converta a qualificação em uma flag obterá uma falsa unicidade local.
   A composição precisa preservar e vincular as linhas completas, além de conferir a qualificação no uso.
   Não basta congelar o descritor ou receber um callback que retorna verdadeiro.

3. **P2: o matcher isolado aceita bytes inválidos e descarta identidades sem canonicalização.**
   Em `rfid-offer.ts:129`, bytes precisam ser inteiros seguros, mas não precisam estar entre 0 e 255.
   `[260, 170, 17, 34, 51, 68, 85]` vira `04AA1122334455` por `b & 0xff` e pode oferecer a linha 17.
   O adaptador U1 real recusa 260 como `malformed`; portanto, esse exemplo atravessa apenas a entrada direta do matcher.
   Outra contraprova direta: um `tray_uuid` válido e um `tag_uid = 'invalid'` deixam só a primeira identidade em `evidence` e podem gerar oferta.
   O adaptador Bambu real torna toda a evidência indisponível nesse caso. A entrada do matcher não substitui essa fronteira.

## O que o provedor realmente atesta

`createSpoolmanProvider` mantém uma conexão, uma travessia ativa e invalidação pendente.
A qualificação identifica fazenda, serviço, um objeto de ciclo de vida exclusivo e a geração da conexão.
O descritor é local e não enumerável no snapshot. JSON e clonagem comum não o transportam.
Essas propriedades fornecem dados para uma comparação estrita pelo consumidor; não executam essa comparação por ele.
Dois provedores simultâneos têm ciclos distintos. Criar um substituto não fecha automaticamente o anterior.
O teste de substituição fecha explicitamente o primeiro provedor antes de criar o segundo.

O intervalo começa antes de `reader(signal)` e termina depois de sua conclusão.
`isCurrent` exige a mesma observação interna, conexão ativa, ausência de encerramento, aborto ou estado obsoleto e geração igual.
Exige relógios finitos, intervalo ordenado e idade monotônica desde o início menor que 30 segundos.
Uma leitura iniciada em 0 e concluída em 100 perde qualificação em 30.000, embora o resumo ainda possa dizer `observed`.
Usar `ageMs` do resumo como autorização perderia essa diferença.

Uma mensagem válida de alteração torna a observação obsoleta imediatamente.
Invalidação durante a travessia impede promover sua resposta.
Desconexão incrementa a geração, remove listeners e invalida a observação.
Callbacks antigos conferem identidade do socket e geração antes de agir.
Encerramento e aborto revogam descritores retidos. Uma leitura posterior substitui a identidade da observação anterior.
Não há consulta compensatória no getter ou em `isCurrent`. As releituras periódicas pertencem ao coletor existente.

`createBoundedSpoolmanReader` solicita `id:asc` e `allow_archived=true` até receber uma página curta, inclusive vazia após página cheia.
Recusa status e conteúdo inválidos, falha de stream, timeout, limites excedidos, IDs repetidos ou não crescentes.
`parseSpoolmanSpoolInventory` também exige sequência completa, offsets e tempos válidos e IDs únicos.
Só o retorno integral substitui o inventário. Falha posterior mantém o inventário anterior obsoleto, sem qualificar páginas parciais.

A hipótese declarada é `upstream-honors-requested-slices`.
Contraprova da atomicidade: primeira página `[1, 2]`; o servidor remove 1 antes da consulta com offset 2; a próxima página fica vazia e uma linha 3 pode nunca aparecer.
Contagem igual ou pong não corrige esse caso. Uma alteração remota ainda não recebida também não é invalidação local conhecida.
A qualificação não garante inventário remoto atômico, unicidade global, ausência de mudanças futuras ou instalação física.

## Evidência literal e regras de correspondência

Bambu conserva `tray_uuid` e `tag_uid` separadamente, com grafia original.
Campos ausentes, vazios e zero não dão identidade. Um campo malformado ou grande demais indisponibiliza o conjunto.
Atualização de identidade da bandeja virtual remove a evidência anterior, mesmo quando a nova identidade é inutilizável.
U1 lê `filament_detect.info[head].CARD_UID` por cabeça física, conserva texto original ou copia os bytes e registra `physicalHead`.
Não reconstrói a evidência a partir da tag de exibição. Bytes fora de 0 a 255, frações e tipos inválidos são recusados.
Ausência, vazio, NONE, zero e arrays só de zeros não dão identidade. Texto incompatível com o protocolo vira evidência indisponível.

O matcher não altera os argumentos. Copia escopo, arrays literais e listas canônicas para o resultado.
`readonly` não congela entradas nem resultados em tempo de execução.
Ele procura todas as linhas recebidas, sem limite de oito, usando `extra.tag` quando utilizável e outros extras somente como alternativa.
Duas linhas ativas da mesma tag dão `ambiguous`; IDs duplicados dão `inventory`.
Identidades utilizáveis que apontam para linhas distintas, uma identidade sem correspondência junto de outra encontrada ou ID explícito divergente dão `conflicting-identity`.
ID explícito sozinho não oferece nada. Somente correspondências arquivadas dão `archived`.
Uma linha arquivada e uma ativa da mesma tag permitem oferecer a ativa, por definição de unicidade entre linhas ativas observadas.
Linhas omitidas pelo servidor ou por um resumo não entram nessa prova. Não se deve refazer a correspondência a partir do resumo de oito itens.

## Blobs examinados

Todos os blobs abaixo pertencem ao commit revisado. Os caminhos são relativos à raiz.

| Caminho                                                    | Blob Git                                   |
| ---------------------------------------------------------- | ------------------------------------------ |
| `packages/connector/src/runtime/spoolman-provider.ts`      | `c4b5e0fef44080af59ad17b7f6fd61a5c63cb2e2` |
| `packages/connector/src/spoolman/bounded-read.ts`          | `f4fdd146f9bb7d4689424d3f1fa722b34545d1b5` |
| `packages/connector/src/spoolman/read.ts`                  | `5b5891f2fdca2ed54face36064739050bcc0a7aa` |
| `packages/connector/src/spoolman/rfid-offer.ts`            | `2c8e4093a62cff0d101cbc7b61a95be4dc2057ef` |
| `packages/connector/src/spoolman/identity.ts`              | `e46ca00b8d51b969887528b23a6d0cc723e931d7` |
| `packages/connector/src/bambu/ams.ts`                      | `f8c8ba929bc3ad4c63f34a99d915a000e3508bc4` |
| `packages/connector/src/moonraker/orca-u1-observations.ts` | `f63032110ccf800ed438b0510802edbfc5ec6596` |
| `packages/connector/src/moonraker/u1-tools.ts`             | `22159c7dbaf5493c91bf4d7695c3511950e383e8` |
| `packages/farm-protocol/src/state.ts`                      | `e4ca9351be76a11e30b04972e1c1ac92aec80276` |
| `packages/connector/src/runtime/farm-snapshot-provider.ts` | `c19028f9b0dc95154860b2fd34ec95efd6eef477` |
| `tests/unit/spoolman-rfid-offer.test.ts`                   | `2afbdec3734bf57cb3b145cb6f2ecb888433c17f` |
| `tests/unit/spoolman-rfid-inventory-qualification.test.ts` | `4a777c73709db8322d6e0546d4b3e129c971d5f6` |

O teste de qualificação foi lido como evidência de cenários existentes, sem reexecução ou alegação de aprovação.
A revisão usa leitura limitada dos arquivos porque o Gortex disponível informa índice base obsoleto.
Somente este documento mudou. Nenhum teste por arquivo alterado se aplica a esta mudança documental.
Lint, typecheck e build pertencem ao gate nativo. Integração, banco, segurança e aceitação final continuam pendentes conforme a política do projeto.
