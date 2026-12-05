# Referência de status Flashforge no caminho configurado

## Resultado e escopo

A família `flashforge` é **ACTUAL**, configurada e coletada, conforme a [auditoria de outros adaptadores](evidence-other-adapters.md). Esta inspeção não qualifica sua semântica contra referência primária. Os documentos existentes não citam um pin exato do fabricante ou do Orca para os campos de status deste protocolo HTTP. Todas as comparações externas abaixo permanecem **unproven**. Não há campo promovido a **matched** nem divergência externa classificada como **mismatched** sem essa referência.

A inspeção cobre somente `POST /detail`, o normalizador, a coleção registrada e as projeções genéricas. Não inclui controles, arquivos, ativação, novos campos ou escopos. Exportações auxiliares sem registro, inclusive Prusa Connect Local, não são evidência de runtime. Não há alegação por marca inteira, modelo ou firmware físico.

## Referências disponíveis e limite primário

A [evidência Flashforge](../fullfarmmanager/evidence/flashforge.md) identifica explicitamente `Parallel-7/flashforge-api-docs` como análise comunitária, não publicação do fabricante. Os caminhos fixados são:

- [endpoints/endpoints_5m_3.2.7.yaml](https://github.com/Parallel-7/flashforge-api-docs/blob/7e3bc8b8d196f0bab25205cf0fde2c99c010798b/endpoints/endpoints_5m_3.2.7.yaml).
- [endpoints/endpoints_ad5x_1.1.7.yaml](https://github.com/Parallel-7/flashforge-api-docs/blob/7e3bc8b8d196f0bab25205cf0fde2c99c010798b/endpoints/endpoints_ad5x_1.1.7.yaml).
- [endpoints/endpoints_ad5x_1.2.1.yaml](https://github.com/Parallel-7/flashforge-api-docs/blob/7e3bc8b8d196f0bab25205cf0fde2c99c010798b/endpoints/endpoints_ad5x_1.2.1.yaml).

Os três arquivos usam o commit `7e3bc8b8d196f0bab25205cf0fde2c99c010798b`. A implementação também cita a wiki comunitária em `885702f`. A evidência cita o cliente comunitário `GhostTypes/ff-5mp-api-py`, versão 1.6.0, arquivo publicado com SHA-256 `fa4ebeaede1acab54ef365c3b5ae4f693ab0eb724624eb7f60454aff543522d0`. Nenhuma dessas referências é fonte primária do fabricante ou do Orca. Sua presença não comprova fidelidade da coleção ativa.

As [notas de protocolo](../protocols/flashforge.md) citam o [PDF de especificações 5M](https://en.fss.flashforge.com/10000/software/2a9ce576d4dc68efa85e202d82bff905.pdf) para limites físicos de temperatura, sem pin de revisão ou contrato de campos de status. A página de produto AD5X citada na evidência também trata de especificações físicas. Não estabelece unidades, tipos, nomes ou disponibilidade do JSON de `/detail`. Não foram buscadas versões atuais, clones ou fontes alternativas. Nenhum conteúdo remoto foi relido nesta tarefa; os pins acima são referências documentais existentes, não fontes externamente revalidadas.

## Caminho ativo inspecionado

`FlashforgeBindingSchema` aceita origem HTTP IPv4 local com porta explícita, identidade esperada e arquivo privado de credenciais. `config/runtime.ts` reconhece o binding; a opção de controle segue uma condição separada. Em `runtime/collect.ts:1054`, `binding.family === 'flashforge'` chama `createFlashforgeCollection`. A coleção chama o `readStatus` exportado por `createFlashforgeAdapter`, que faz `POST /detail` com credenciais, valida código de resposta, PID, firmware e estado. Não houve descoberta ou comunicação com impressora nesta inspeção.

A coleção emite `RawPrinterObservation` com timestamps por campo em `fieldObservedAtMonoMs.flashforge`. `createFarmSnapshotSource` reconhece essa procedência, aplica validade e projeta o `PrinterState`. O emissor `webrtc/farm-status-sender.ts` valida `input.printers` e os envia no snapshot genérico. Ele não lê o JSON Flashforge nem recupera campos descartados pela coleção.

A API de farm `printer-states.get.ts` chama `printerStates`, que aplica `projectPrinterState` às linhas armazenadas. A projeção conserva estado e progresso, e apresenta temperaturas opcionais em `temperatures.toolCelsius` e `bedCelsius`. A projeção de integrações em `integration-printers.ts` também depende do `PrinterState` armazenado e só inclui temperaturas e restante se presentes. Esses caminhos genéricos não constituem uma segunda leitura de `/detail`. A inspeção estática e o probe de projeção não verificam persistência, autorização HTTP ou entrega de telemetria.

## Comparação por campo

Nesta tabela, **unproven** significa falta de evidência primária fixada para a semântica externa. As perdas internas descritas são observáveis, mas não recebem classificação de divergência contra o fabricante.

| Campo                     | Comportamento inspecionado e caso literal                                                                                                                                                                                                          | Referência primária pública por caminho/pin                                                                                                   | Resultado                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Estado                    | `printing` vira `printing`; `pause` vira `paused`; `ready`, `completed` e `cancel` viram `idle`. `error` vira `error`. `heating`, `pausing` e `canceling` viram `unknown`. Estado `alien` rejeita a leitura e a coleção informa indisponibilidade. | Nenhum pin primário de status nas fontes citadas. A lista de estados deriva da implementação, não de fabricante/Orca verificado.              | **unproven** para equivalência semântica e disponibilidade por firmware. `idle` não prova conclusão bem-sucedida. |
| Erro                      | `errorCode:'E001'` é aceito pelo normalizador, mas omitido na observação. `errorCode:123` é omitido já no normalizador. Com estado `printing`, o código textual não transforma o estado em erro.                                                   | Nenhum pin primário para tipo, catálogo de códigos ou relação entre alerta e estado terminal.                                                 | **unproven**. Não inferir falha do trabalho a partir do código sintético.                                         |
| Progresso                 | `printProgress:0.5` chega como `progress:0.5`, sem conversão. `0` e `1` são preservados. `50` é omitido pelo limite 0–1; em `printing`, progresso ausente ou rejeitado torna a coleta indisponível.                                                | As notas locais dizem “progress ratio”, mas não são especificação primária. Nenhum pin fabricante/Orca estabelece a unidade no caminho ativo. | **unproven** para unidade externa e obrigatoriedade. O probe comprova somente o contrato local de fração.         |
| Temperatura atual do bico | `rightTemp:201` vira `nozzle.current:201`; a coleção não publica temperatura ou observação térmica.                                                                                                                                                | Nenhum pin primário de telemetria. Limites físicos no PDF não estabelecem representação do campo.                                             | **unproven** para unidade externa; perda interna confirmada.                                                      |
| Alvo do bico              | `rightTargetTemp:210` vira `nozzle.target:210`; não chega à observação.                                                                                                                                                                            | Nenhum pin primário para esse campo ou sua disponibilidade.                                                                                   | **unproven**; não confundir alvo reportado com autorização de comando.                                            |
| Temperatura atual da mesa | `platTemp:59` vira `bed.current:59`; não chega à observação.                                                                                                                                                                                       | Nenhum pin primário de telemetria; especificação física não valida JSON.                                                                      | **unproven**; perda interna confirmada.                                                                           |
| Alvo da mesa              | `platTargetTemp:60` vira `bed.target:60`; não chega à observação.                                                                                                                                                                                  | Nenhum pin primário para esse campo.                                                                                                          | **unproven**.                                                                                                     |
| Ausência de temperaturas  | Campos ausentes produzem objetos `nozzle` e `bed` sem leituras, não zeros. Valores aceitos exigem número finito não negativo; não há conversão de string ou unidade.                                                                               | Nenhum pin primário estabelece tipo obrigatório ou faixa válida de leitura.                                                                   | **unproven** externamente; ausência local confirmada sem temperatura inventada.                                   |
| Camada atual/total        | O normalizador e a coleção não expõem camadas. Chaves sintéticas `currentLayer:12` e `totalLayer:100` foram ignoradas. Esses nomes são sentinelas do probe, não afirmação de nomes do protocolo.                                                   | Nenhum pin primário citado estabelece nomes, base de contagem ou disponibilidade.                                                             | **unproven**, sem alegação de suporte.                                                                            |
| Tempo decorrido/restante  | Não há tempo exposto no normalizador ou na coleção. Sentinelas `printTime:120` e `remainingTime:240` foram ignoradas. Não há cálculo local a partir do progresso.                                                                                  | Nenhum pin primário citado estabelece nomes ou unidades de tempo.                                                                             | **unproven**, sem tratar ausência como zero ou derivar estimativa.                                                |

## Probes sintéticos e alcance da prova

Foram chamados os exports reais `createFlashforgeAdapter().readStatus`, `createFlashforgeCollection`, `createFarmSnapshotSource`, `validatedStatusMessage` e `projectPrinterState`. Um transporte HTTP em memória substituiu `node:http.request` antes da importação dos módulos. O fake verificou o verbo HTTP `POST`, caminho `/detail` e host sintético, sem abrir socket ou serviço. As credenciais eram fictícias em arquivo privado temporário. Não houve chamada a controle ou outro endpoint.

O frame conjunto usou PID decimal 35, firmware `3.2.7`, estado `printing`, progresso `0.5`, temperaturas 201/59, alvos 210/60 e código `E001`. O normalizador retornou as temperaturas e o código. A observação retornou `printing`, progresso `0.5`, identidade e `flashforge-simulated`, sem temperaturas, alvos, erro, camada ou tempo. Cada probe da coleção abortou o laço na primeira observação ou indisponibilidade e aguardou `done`.

O validador genérico aceitou um frame construído com essa observação e `controls:[]`. A projeção API chamada diretamente com os campos da observação preservou `printing` e `0.5`; o JSON de temperaturas foi `{}`, pois não havia leituras. Isso não prova ingestão no banco ou resposta HTTP real.

O probe de `createFarmSnapshotSource.observe/open` retornou `onUnavailable`, mesmo fornecendo lista vazia de controles. Não produziu snapshot completo. A causa não foi estabelecida e não é atribuída à impressora ou ao protocolo. Portanto, a entrega completa coleção → provider → WebRTC permanece **unproven** nesta execução. A leitura estática do emissor e a aceitação pelo validador não substituem essa prova.

A primeira tentativa de importação encontrou `zod` ausente neste checkout. O probe final usou um resolver em memória para a dependência já instalada no checkout principal e para o workspace local `farm-protocol`, sem instalar dependências ou alterar arquivos do projeto. A execução final concluiu com saída 0. Não foi executado runner de testes.

## Implementação inspecionada

Base local `02a4e6b81fee5f1ecc8f3ff47a407aedd3822722`. Identificadores abaixo são blobs Git dos arquivos efetivamente lidos, não pins de fabricante.

| Caminho no repositório                                     | Blob                                       |
| ---------------------------------------------------------- | ------------------------------------------ |
| `packages/connector/src/flashforge/index.ts`               | `e84567a731e3b0a89def92e99d1359c728b053f4` |
| `packages/connector/src/flashforge/collection.ts`          | `cf9f45167395c447f252224be9dc2b65938f4445` |
| `packages/connector/src/runtime/collect.ts`                | `cc39aa16db3dd46d10e491543b3d1a726f5269e9` |
| `packages/connector/src/config/runtime.ts`                 | `55eddb544e9b4b2b6de78b5da20252e39fdc6246` |
| `packages/connector/src/runtime/farm-snapshot-provider.ts` | `c19028f9b0dc95154860b2fd34ec95efd6eef477` |
| `packages/connector/src/webrtc/farm-status-sender.ts`      | `616dc2a5e87939636fa743d0cda0cd6d7240ceb9` |
| `apps/farm/server/services/printer-states-core.ts`         | `761c17c49c91afe247551f9a161e70678a0391dd` |
| `apps/farm/server/utils/integration-printers.ts`           | `9143172d1743d8a878387d0e92a3cbaa88f972b9` |

## Correções candidatas e verificações pendentes

Nenhuma correção foi proposta ou implementada. Há perdas internas observáveis, mas falta referência primária para satisfazer a condição de correção apoiada no contrato externo. A indisponibilidade no probe genérico permanece um limite separado, sem diagnóstico ou alteração fora do caminho de propriedade deste relatório.

Gortex não tinha view vinculada a este worktree; a navegação usou buscas textuais limitadas. Não houve indexação ou alteração de hooks. Esta tarefa alterou somente este relatório. Não executou lint, typecheck ou build, não publicou alterações e não repetiu gates. Suítes unitárias, integração, banco, segurança, navegador, e2e e aceitação não foram executadas. Integração e aceitação finais permanecem pendentes pela condição do proprietário. Nenhum hardware, rede de impressora, VM, simulador ou serviço foi usado.
