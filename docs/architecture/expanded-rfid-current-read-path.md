# Caminho atual para sugestões RFID expandidas

## Decisão baseada no código

Não adicionar um pedido RFID ao protocolo. A resolução local já produz `spoolId`;
o pedido estrito `row` recupera a projeção atual desse ID. A busca `page` sozinha
não resolve RFID: `createSpoolInventoryReadSession` compara substring em ID,
nome, material e localização, sem consultar tags. Enumerar páginas não recupera
identidades ocultas e não deve substituir o resolvedor local.

## Produtores e contratos existentes

`bambu/orca-rfid-observation.ts` extrai a identidade; `bambu/ams.ts` mantém
`rfidEvidence`. `runtime/rfid-offer-provider.ts:createRfidOfferProvider` recebe
observações de material e usa `prepareRfidInventory` dentro de `consumeCurrent`.
Seu resultado contém ID, escopo, slot e evidência; não concede autorização.
A busca de chamadas encontra a fábrica, sem montagem no runtime atual.
`farm-status-sender.ts` e `readonly-session.ts` preservam a negociação legada
`rfidOffersAccepted`/`rfidOfferSupport`; ACK apenas seleciona entrega legada.
O caminho legado permitido a viewer deve continuar independente.

`spoolman/rfid-offer.ts:prepareRfidInventory` exige inventário completo,
até 10.000 linhas, 4 MiB serializados e 100.000 entradas de índice.
`spoolTagIds` aceita JSON textual/arrays, uid/id, separadores vírgula,
ponto e vírgula, barra vertical e quebra de linha; remove espaços, dois-pontos,
hífens e aspas, converte para maiúsculas e exige hexadecimal não nulo com
pelo menos oito caracteres. CARD_UID em bytes vira hexadecimal de dois dígitos.
`extra.tag` tem precedência; somente sem tags primárias válidas usa os extras
do carretel e filamento. Evidência desconhecida não pode esconder conflito;
ambiguidade, arquivamento e identidades conflitantes impedem a sugestão.

`runtime/spoolman-provider.ts` mantém linhas próprias e congeladas;
`consumeCurrent` confere farm/serviço e qualificação antes e depois do consumidor.
Ele reutiliza `createBoundedSpoolmanReader`: endpoint fixo `/api/v1/spool`,
`limit`, `offset` e `sort=id:asc`, com credencial local. Nenhuma URL do navegador.
A projeção comum de status corta em oito linhas (`MAX_INVENTORY_SPOOLS`);
não é inventário exaustivo. Não existe teto de 100 linhas nesse resolvedor.

## Integração mínima e limites

Reutilizar `authenticateExpandedInventoryObservation` e sua observação nominal
com `isCurrent()`, já consumida por `createInventoryReadDispatcher`, e o vínculo
`InventoryServiceObservation` atual. Não criar outra identidade do servidor.
A sugestão deve nascer de material local da atribuição atual e de consumo local
completo do mesmo provider; `row` apenas confirma/projeta o ID resolvido.
`projectSpoolSummary` fornece os campos existentes, sem extras ou histórico.
O protocolo `spool-inventory-read.ts` já oferece `page` e `row`: busca aparada,
NFC, até 64 caracteres/256 bytes, sem controles; comparação local minúscula.
Página tem no máximo duas linhas; pedido e resposta cabem em 2.048 bytes.
Cursor é opaco, vinculado à busca/limite e consumido; TTL do snapshot é 30 s.
Revalidar papel OPERATOR/ADMIN/OWNER, observação, peer, farm/agente/atribuição,
serviço, revisão e identidade/geração do provider antes e depois de awaits e
antes de entregar. Rebaixamento, revogação, prazo ou troca limpa a sugestão.

## Uma próxima unidade de implementação

Criar somente `packages/connector/src/runtime/expanded-rfid-read-adapter.ts` e
`tests/unit/expanded-rfid-read-adapter.test.ts`, sem editar arquivos de peer,
carrier, dispatcher, protocolo ou provider. Adaptador local inativo recebe a
observação autenticada atual e serviço atual, usa o resolvedor existente sobre
`consumeCurrent` e retorna apenas candidato projetado para confirmação por row.
Aceitação: ID 137 fora das oito linhas resolve; UID `aa:bb-cc dd` corresponde
a `AABBCCDD`; dois ativos correspondentes recusam; viewer e observação vencida
recusam; troca de provider/serviço/atribuição durante await descarta resultado;
linha ausente/arquivada não confirma. Medir envelope literal com duas linhas
multibyte no limite de 2.048 bytes e recusar excesso, sem corte silencioso.
Executar somente o novo arquivo Vitest por caminho exato quando implementado.
Não montar transporte, ativar produto, provisionar serviço ou emitir comandos.

Fonte consultada por buscas limitadas: Gortex não retornou navegação útil.
Nenhum teste inalterado ou suíte de integração/e2e/hardware foi executado.
