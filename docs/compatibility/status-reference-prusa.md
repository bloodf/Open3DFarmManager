# PrusaLink: semântica do status configurado

Inspeção em 2026-12-05, base `fb25d06ab60019131d3e9016ac75214f137312ab`. Escopo: leitura do binding `prusa-link` efetivamente registrado, sem qualificação de modelos ou firmware. **Contrato parcial, ainda não qualificado.** Não há evidência de hardware nem de suporte à marca inteira.

## Referências primárias delimitadas

Os pins vêm de [evidências Prusa](../fullfarmmanager/evidence/prusa.md) e das [notas de protocolo](../protocols/prusa.md). Foram lidos somente estes três arquivos públicos, sem seguir `master` ou buscar versões recentes:

- [Prusa-Link-Web, `a67f306bc878009be0e27864a01a1837e5c4cf06`, `spec/openapi.yaml`](https://github.com/prusa3d/Prusa-Link-Web/blob/a67f306bc878009be0e27864a01a1837e5c4cf06/spec/openapi.yaml): `StatusJob` e `StatusPrinter`, linhas 1242–1320.
- [Buddy, `b1043d68be188ad27ea72a14e160140e30e589f0`, `lib/WUI/nhttp/status_renderer.cpp`](https://github.com/prusa3d/Prusa-Firmware-Buddy/blob/b1043d68be188ad27ea72a14e160140e30e589f0/lib/WUI/nhttp/status_renderer.cpp): montagem de `job` e `printer`, linhas 28–78.
- [Mesmo pin Buddy, `src/state/printer_state.cpp`](https://github.com/prusa3d/Prusa-Firmware-Buddy/blob/b1043d68be188ad27ea72a14e160140e30e589f0/src/state/printer_state.cpp): cálculo de estados e `to_str`, linhas 220–376 e 626–649.

O schema é uma referência publicada; o renderer mostra uma implementação específica. Nenhum deles prova o comportamento de todas as instalações. O pin Pi listado no documento anterior não foi relido nesta tarefa; comportamento específico desse host permanece não comprovado. As notas citam PrusaSlicer para autenticação/upload, sem um pin de status Orca aplicável a esta leitura. Não foi usado um port Orca nem um helper como substituto de evidência primária.

## Caminho alcançável e blobs inspecionados

`prusa/config.ts` registra `prusa-link` em `DriverBinding`; `runtime/collect.ts` despacha para `createPrusaLinkCollection`. Antes de cada leitura, o coletor chama `discover()` e exige igualdade exata do modelo e serial configurados. `createPrusaLink().status()` lê `/api/v1/status`, valida estado não vazio, números finitos de temperatura/ventoinha quando presentes e ID de job inteiro não negativo. Preserva o restante do JSON: não é uma normalização de unidades.

O coletor normaliza apenas o estado e emite identidade, instante e `prusa-link-unqualified`. Falha de leitura, validação ou identidade chama `onUnavailable`; não equivale a um estado `error` reportado pela impressora. O despacho entrega a observação por `onRawObservation`, sem enfileirar telemetria/comandos Prusa nessa ramificação.

| Arquivo relativo à raiz                                    | Blob Git inspecionado                      |
| ---------------------------------------------------------- | ------------------------------------------ |
| `packages/connector/src/prusa/index.ts`                    | `c137c401078dbf59fbb43c36b1081fb15535557d` |
| `packages/connector/src/runtime/prusa-link-collection.ts`  | `dcb00a63ee0bf7e53bb3788d55f890395090c9a8` |
| `packages/connector/src/runtime/farm-snapshot-provider.ts` | `c19028f9b0dc95154860b2fd34ec95efd6eef477` |
| `packages/farm-protocol/src/state.ts`                      | `e4ca9351be76a11e30b04972e1c1ac92aec80276` |
| `packages/connector/src/webrtc/readonly-session.ts`        | `253d02a62bf27c0c6403fe2feeac0ead2ec0ff7f` |
| `packages/connector/src/webrtc/farm-status-sender.ts`      | `616dc2a5e87939636fa743d0cda0cd6d7240ceb9` |
| `apps/farm/server/utils/integration-printers.ts`           | `9143172d1743d8a878387d0e92a3cbaa88f972b9` |

`createFarmSnapshotSource` valida `PrinterState` e preserva os campos recebidos com seus carimbos. O schema admite Prusa sem progresso quando a identidade é `Prusa`, o motivo é `prusa-link-unqualified` e não há controles. `farm-status-sender` usa a projeção genérica `projectReadonlyStatusForSession`, que remove evidência RFID bruta; não calcula telemetria Prusa. A API genérica `getIntegrationPrinterStatus` copia estado, motivo, progresso, tempo restante e temperaturas medidas somente quando existem no estado armazenado. Não reconstrói campos omitidos pelo coletor. Essa inspeção da projeção não prova entrega ponta a ponta nem persistência de uma observação Prusa.

## Comparação por campo

“Correspondente” significa correspondência limitada da leitura/categoria, não aprovação operacional. “Divergente” identifica perda observável em relação ao payload de referência, sem pressupor que adicionar campos seja autorizado. “Não comprovado” mantém a lacuna explícita.

| Campo                      | Referência primária                                                                                    | Resultado no caminho configurado                                                                   | Classificação                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Estado ativo/pausa         | Spec `StatusPrinter.state`; Buddy `to_str`                                                             | `PRINTING → printing`, `PAUSED → paused`                                                           | Correspondente para essas categorias; inspeção estática do coletor                                                              |
| Estado terminal            | Mesmos pins: `IDLE`, `FINISHED`, `STOPPED` distintos                                                   | Todos viram `idle`; distinção terminal não é preservada                                            | Divergente quanto ao detalhe; não prova histórico de conclusão                                                                  |
| Erro                       | Spec `ERROR`; Buddy `DeviceState::Error`                                                               | `ERROR → error`; não publica código/diagnóstico específico                                         | Correspondente para categoria; diagnóstico não comprovado                                                                       |
| Ocupação/atenção           | Buddy calcula `BUSY` e `ATTENTION` em situações distintas; atenção não implica sempre pausa            | Ambos viram `unknown`, com palavra original em `statusMessage` e motivo não qualificado            | Correspondente como representação conservadora no WebRTC; API genérica não copia `statusMessage`, portanto perde essa distinção |
| Prontidão                  | Spec e Buddy incluem `READY`                                                                           | Cai em `unknown`, sem palavra original                                                             | Divergente quanto à preservação; equivalência com `idle` não comprovada                                                         |
| Progresso                  | Spec `StatusJob.progress`: percentuais; Buddy usa `sd_percent_done`                                    | Adaptador preserva `42`; coletor omite; schema genérico espera 0–1                                 | Divergente por ausência na projeção; conversão ao vivo não comprovada, sem bug demonstrado de escala                            |
| Temperaturas medidas       | Spec `temp_nozzle`, `temp_bed`; Buddy emite hotend ativo e mesa                                        | Adaptador preserva números finitos; coletor omite ambos; API não recebe temperaturas desse caminho | Divergente por ausência; unidade física não declarada no trecho do schema, sem qualificação adicional de calibração/unidade     |
| Alvos reportados           | Spec `target_nozzle`, `target_bed`; Buddy emite alvos do hotend ativo e mesa                           | Adaptador preserva; coletor omite; projeção API inspecionada só possui temperaturas medidas        | Divergente por ausência; não confundir alvo com medição nem generalizar hotend ativo para todas as ferramentas XL               |
| Tempo                      | Spec `time_remaining` e `time_printing`: segundos, opcionais; Buddy condiciona restante a valor válido | Adaptador preserva valores; coletor omite os dois; não calcula ETA                                 | Divergente por ausência; disponibilidade universal não comprovada                                                               |
| Camada atual/total         | Não constam em `StatusJob` nem no renderer lido; `axis_z` é posição, não camada                        | Coletor não emite camada                                                                           | Não comprovado; não derivar camada de Z nem inventar total                                                                      |
| Ausência de job/telemetria | Spec declara campos opcionais, exceto estado; Buddy condiciona `job` a `has_job()`                     | Adaptador aceita estado sem job; coletor continua limitado ao estado                               | Correspondente para ausência; dados ausentes não equivalem a zero                                                               |

## Provas executadas e limites

Uma sonda direta importou o export real `createPrusaLink` com `globalThis.fetch` falso e origem sintética. Foram exatamente três chamadas falsas a `/api/v1/status`, sem socket ou serviço:

1. Payload `PRINTING`, temperaturas `214.9/59.5`, alvos `215/60`, job `progress: 42`, `time_remaining: 520`, `time_printing: 526`: igualdade literal do retorno com o payload.
2. Payload apenas `printer.state: READY`: retorno aceito, `job` indefinido.
3. `temp_nozzle: "214.9"`: rejeição `Malformed Prusa printer telemetry`.

Resultado: três casos passaram. Isso prova comportamento do export do adaptador, **não qualifica o contrato vivo**. A sonda planejada do coletor não carregou: `ERR_MODULE_NOT_FOUND` para `zod` neste checkout. Nenhuma asserção desse coletor foi executada; mapeamentos e projeções acima são evidência estática. Não foram instaladas dependências para contornar a limitação.

Não há correção de implementação neste relatório. As perdas acima são candidatas a decisões futuras de contrato; nenhuma exige inventar disponibilidade, unidade ou escopo. Prusa Connect Local, métodos de câmera/upload/controle e outros exports não registrados ficam fora da evidência de runtime.

Não foram executados lint, typecheck, build, suítes unitárias, integração, segurança, navegador ou aceitação. A tarefa restringe a execução a sondas diretas e alteração documental; gates de publicação continuam pendentes, sem alegação de aprovação. Integração e aceitação permanecem adiadas conforme AGENTS.md.

## Recursos e encerramento

Baseline de Git, worktrees e disco registrado fora do repositório; checkout inicialmente limpo, disco com aproximadamente 172 GiB disponíveis. Gortex recusou a consulta porque a view deste worktree não está vinculada; a inspeção usou busca textual delimitada, sem indexação ou alteração de hooks.

Nenhum serviço, simulador, container, worktree ou dependência foi criado. A credencial sintética e saídas vazias foram removidas. Sondas, três fontes públicas e diagnóstico da dependência ausente ficam em um único diretório local de evidências para revisão. Nenhum recurso de outra tarefa foi alterado. Auditoria final registra aproximadamente 171 GiB disponíveis. O commit contém somente este relatório.
