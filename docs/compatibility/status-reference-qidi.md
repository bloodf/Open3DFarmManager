# Referência de estado Qidi no caminho configurado

Inspeção em 2026-12-05, base `fb25d06ab60019131d3e9016ac75214f137312ab`.
Escopo da família configurada e coletada identificada na [auditoria de outros adaptadores](evidence-other-adapters.md), vinculada a #992.
O resultado qualifica comparações com fontes, sem qualificar modelos, firmware instalado ou hardware. O runtime continua emitindo `qidi-unqualified` para bindings não simulados.

## Caminho alcançável

1. [`parseQidiBinding`](../../packages/connector/src/qidi/config.ts) exige origem local permitida, autenticação explícita e versão Moonraker esperada. Modelo e firmware são provisionados, não descobertos.
2. [`collect.ts`](../../packages/connector/src/runtime/collect.ts) seleciona `createQidiCollection` para o binding Qidi. O coletor chama `discover` e `readState` do [adaptador](../../packages/connector/src/qidi/index.ts). A cada ciclo exige versão exata, Klippy conectado e `ready`, estado conhecido e progresso entre 0 e 1.
3. O coletor normaliza o estado e conserva `virtual_sdcard.progress`. Somente com modelo selecionado chama [`qidiReadings`](../../packages/connector/src/qidi/readings.ts), que interpreta os objetos dos [perfis](../../packages/connector/src/qidi/profiles.ts). A observação contém identidade `Qidi`, motivo de qualificação e timestamps locais. `print_stats.message`, temperaturas do extrusor e mesa e durações permanecem apenas no retorno bruto do adaptador.
4. `agent.ts` encaminha a observação para `createFarmSnapshotSource.observe`. O [provedor](../../packages/connector/src/runtime/farm-snapshot-provider.ts) conserva os campos coletados e publica o snapshot completo. O [sender WebRTC](../../packages/connector/src/webrtc/farm-status-sender.ts) aplica `projectReadonlyStatusForSession` e validação do frame. A projeção de sessão remove evidência RFID privada, sem completar telemetria ausente. O probe abaixo confirmou esse trecho até a projeção, sem conexão WebRTC.
5. A API genérica tem uma fronteira diferente. [`createApiQueryReader`](../../packages/connector/src/runtime/api-query.ts) só abre consultas Moonraker para uma atribuição com `moonraker_origin` e impressora correspondente na coleção Moonraker. Não seleciona o binding Qidi por compartilhar o protocolo. [`createPrinterDetailSources`](../../packages/connector/src/runtime/printer-detail-session.ts) também não registra uma fonte Qidi. No ramo Qidi, `collect.ts` entrega observações brutas, mas não emite o evento genérico `snapshot` usado no ramo Flashforge com controle. Portanto, este relatório não atribui à API HTTP os campos confirmados no snapshot WebRTC.

Falha no polling retira o epoch. O provedor publica `unknown`, identidade, motivo e controles vazios quando uma fonte Qidi fica silenciosa; não conserva progresso antigo como leitura atual. O coletor não publica modelo ou firmware observados. Histórico, snapshot JPEG e upload exportados pelo adaptador não são evidência desse fluxo. Helpers Prusa Connect Local e outros exports sem registro também não são evidência.

## Fontes primárias inspecionadas

Os pins vêm de [evidência Qidi](../fullfarmmanager/evidence/qidi.md), complementada pelas [notas de protocolo](../protocols/qidi.md) e [evidência anterior](../fullfarmmanager/evidence/qidi-flashforge.md). Foram lidos somente arquivos públicos delimitados, sem clone ou busca de versões recentes. Os arquivos adicionais do fork abaixo usam o mesmo pin já citado para seus módulos de status.

| Chave | Fonte pública e pin | Fato delimitado |
| --- | --- | --- |
| K-state | [QIDITECH/klipper `print_stats.py`](https://github.com/QIDITECH/klipper/blob/653d7a8f6ec4700ec02c2319888ad98a92c1a0c3/klippy/extras/print_stats.py), `653d7a8f6ec4700ec02c2319888ad98a92c1a0c3` | `standby`, `printing`, `paused`, `complete`, `cancelled`, `error`; `message`, `total_duration`, `print_duration`. Durações derivam do relógio monotônico; `print_duration` desconta inicialização e pausas. O retorno não contém camadas ou ETA. |
| K-sd | [Mesmo pin, `virtual_sdcard.py`](https://github.com/QIDITECH/klipper/blob/653d7a8f6ec4700ec02c2319888ad98a92c1a0c3/klippy/extras/virtual_sdcard.py) | `progress()` retorna `file_position / file_size`, ou zero sem tamanho. É fração de bytes, sem estimativa de tempo. |
| K-display | [Mesmo pin, `display_status.py`](https://github.com/QIDITECH/klipper/blob/653d7a8f6ec4700ec02c2319888ad98a92c1a0c3/klippy/extras/display_status.py) | `M73 P` fornece percentual convertido em fração; na ausência desse valor usa progresso do SD. Os dois objetos podem divergir. |
| K-heat | [Mesmo pin, `heaters.py`](https://github.com/QIDITECH/klipper/blob/653d7a8f6ec4700ec02c2319888ad98a92c1a0c3/klippy/extras/heaters.py) | `Heater.get_status` retorna temperatura suavizada arredondada e alvo, separados de potência. O trecho não declara explicitamente a unidade Celsius. |
| Q1 | [QIDITECH/QIDI_Q1_Pro `config/printer.cfg`](https://github.com/QIDITECH/QIDI_Q1_Pro/blob/b4b417116f6c44d1d1c0a4ef3f3f9a7cdb5dbdaf/config/printer.cfg), `b4b417116f6c44d1d1c0a4ef3f3f9a7cdb5dbdaf` | Declara extrusor, mesa e `heater_generic chamber`. Sustenta o nome do objeto de câmara do perfil Q1 Pro, não sua presença em uma instalação. |
| XM3 | [QIDITECH/QIDI_MAX3 `src/mks_printer.cpp`](https://github.com/QIDITECH/QIDI_MAX3/blob/ec0932953b394552a4327e8682accf119795bacb/src/mks_printer.cpp), `ec0932953b394552a4327e8682accf119795bacb` | `subscribe_objects_status` pede extrusor, mesa, `print_stats` com mensagem e durações e `display_status.progress`; o parser multiplica esse progresso por 100. Lê temperatura e alvo separadamente. Não prova que o coletor use o mesmo progresso do painel. |

Os [pins Orca](../architecture/orca-source-ports.md) e o [registro de ports](../roadmap/source-port-evidence.md) não estabelecem um contrato Qidi para esse caminho. Não foi encontrado ali um port Qidi registrado que substitua as fontes do fabricante acima. A existência de um port ou teste, por si só, não qualifica o runtime. Os demais modelos e objetos opcionais mantêm os limites registrados na evidência Qidi; esta inspeção não os requalifica por analogia.

## Resultado por campo

`matched` significa correspondência delimitada entre código alcançável e fonte citada. `mismatched` identifica perda de um valor cuja existência a fonte sustenta, não um compromisso de implementar todos os dados do fabricante. `unproven` indica que a evidência não permite afirmar equivalência ou disponibilidade.

| Campo | Resultado | Fonte e comportamento observado |
| --- | --- | --- |
| Estado | `matched`, com redução de informação | K-state e coletor usam os mesmos seis estados de entrada. `printing`, `paused`, `error` permanecem; `standby`, `complete`, `cancelled` viram `idle`. O snapshot não distingue conclusão de cancelamento. Estado desconhecido retira a leitura. |
| Texto de erro | `mismatched`, disponibilidade | K-state publica `message`; XM3 o solicita. O adaptador conserva `printStats.message`, mas o coletor não o projeta em `statusMessage` ou alarmes. `state: error` chega ao snapshot sem o texto literal. `qidi-unqualified` descreve qualificação, não a causa da falha. Códigos e alertas proprietários continuam `unproven`. |
| Progresso SD | `matched` como fração de bytes | K-sd e coletor concordam em 0..1. `0.25` permanece `0.25`; zero e um são aceitos. `25` e ausência de progresso retiram o epoch. Não há conversão para percentual no coletor. |
| Equivalência ao progresso do painel | `unproven` como contrato geral; divergência concreta | XM3 usa K-display, enquanto o coletor lê K-sd. Com SD `0.25` e display `0.8`, o runtime emite `0.25`. Não chamar esse valor de percentual temporal nem afirmar igualdade com o painel ou slicer. A escolha atual de SD não constitui, sozinha, um defeito. |
| Temperatura e alvo do extrusor e mesa | `mismatched`, disponibilidade | K-heat e XM3 sustentam leituras e alvos separados. O adaptador entrega os objetos brutos, mas o coletor omite temperaturas e alvos do snapshot. A existência dos dados no helper não prova exposição genérica. A unidade Celsius do contrato local não foi confirmada explicitamente pelos trechos fixados inspecionados. |
| Temperatura e alvo de câmara Q1 Pro | `matched` para objetos e valores; unidade explícita `unproven` | Q1 declara `heater_generic chamber`; K-heat separa `temperature` e `target`. `42.5` e `50` chegam como `chamberTemperatureCelsius` e `chamberTargetCelsius` até a projeção de sessão, sem arredondamento adicional. O coletor não cria stamps individuais desses dois campos; eles dependem da validade da observação Qidi. Sem modelo selecionado, ambos ficam ausentes. Não há prova de leitura física, unidade declarada no trecho ou equivalência entre modelos. |
| Camada atual e total | `unproven` | K-state inspecionado não retorna camadas. O coletor não as publica. Inserir `print_stats.info` sintético e observar sua omissão prova somente o limite local, não a existência desse objeto no firmware fixado. |
| Tempo decorrido de impressão e total | `mismatched`, disponibilidade | K-state e XM3 sustentam as duas durações; o adaptador as conserva, o coletor as omite. O tempo local `observedAt` não substitui duração de impressão. Essa lacuna não autoriza adicionar campos ao escopo atual. |
| Tempo restante | `unproven` | K-state não fornece ETA. XM3 contém cálculo de tempo no cliente, não um campo restante coletado. O runtime não calcula ou publica `estimatedRemainingSeconds` para Qidi. Nenhuma fórmula foi promovida a contrato. |

## Probes sintéticos executados

Node 24.22.2 executou diretamente exports TypeScript reais, sem runner de testes, servidor, socket, simulador ou hardware. Um hook local de resolução usou dependências já existentes, sem instalação; os módulos da aplicação vieram desta worktree. `fetch` foi substituído por uma função que só devolveu `Response.json`, verificou a origem literal fictícia e `redirect: error`, e foi restaurado no `finally`. O binding usou `trusted-lan`, versão fictícia exata e `simulated: false` para verificar `qidi-unqualified`, sem credenciais reais.

O script importou `createQidiAdapter`, `createQidiCollection`, `createFarmSnapshotSource` e `projectReadonlyStatusForSession`. Cada coleta foi abortada no primeiro callback e aguardou `done`. A fonte de snapshot também foi fechada. A admissão mínima usada em `source.open` foi sintética; não houve negociação, autenticação ou transporte WebRTC. O resultado não valida esses componentes.

| Entrada literal | Asserção que passou |
| --- | --- |
| Os seis estados K-state, SD `0.25` | Mapeamento exato da tabela; identidade somente `Qidi`; motivo `qidi-unqualified`. |
| `print_stats.message = 'literal error'`, durações `180` e `120`; extrusor `{temperature: 201.5, target: 210}` e mesa `{temperature: 59.5, target: 60}` | Objetos brutos preservados pelo adaptador; mensagem, durações e leituras ausentes na observação coletada. |
| Câmara Q1 `{temperature: 42.5, target: 50}`, fan `speed: 0.5` | Observação e snapshot projetado contêm câmara `42.5`, alvo `50`, fan `50`, progresso `0.25` e `controls: []`. Não contêm temperatura de ferramenta. Sem modelo, câmara ausente. |
| SD `0`, `1`, `25`, ausente; estado `unknown` | `0` e `1` observados; os demais casos retiram o epoch `1`. |
| SD `0.25`, display `0.8`; camadas sintéticas `4` e `20` | Progresso continua `0.25`; camadas não aparecem. |

A execução final concluiu sem falha e fez 29 chamadas exclusivamente ao `fetch` falso. A contagem descreve o probe, não desempenho nem cobertura de hardware. Os probes anteriores cobriram o coletor antes da inclusão da projeção compartilhada. Não foram executados testes existentes ou suites amplas. Lint, typecheck e build não foram repetidos nesta tarefa documental, que não publica mudanças. Integração, banco, segurança, browser, e2e e aceitação final permanecem pendentes conforme `AGENTS.md`.

## Correção candidata, sem implementação

1. Preservar o texto de erro em `createQidiCollection`, usando o campo existente `statusMessage` com validação e timestamp compatíveis com o provedor. Caso literal: `print_stats = {state: 'error', message: 'literal error'}` e SD `0.25` deve conservar a mensagem no snapshot. K-state e XM3 sustentam esse caso. Não mapear `webhooks.state_message` ou códigos proprietários por suposição.
Essa correção pertence ao coletor Qidi. Nenhuma correção foi aplicada. A lacuna de temperaturas permanece registrada sem propor conversão ou projeção em Celsius antes da evidência explícita de unidade. Camadas, ETA e recuperação histórica não geraram tarefas especulativas.

## Identidade da implementação inspecionada

Os blobs abaixo pertencem à base indicada. Não houve alteração de implementação neste relatório.

| Caminho | Blob Git |
| --- | --- |
| `packages/connector/src/qidi/config.ts` | `9f2b279311de24699b104bd13d122f9e84990f1e` |
| `packages/connector/src/qidi/index.ts` | `60152337086798e924728c9796a24bfe450ad7c6` |
| `packages/connector/src/qidi/profiles.ts` | `6ac0f335e0ee8859bb943deb936e4c5c158502c2` |
| `packages/connector/src/qidi/readings.ts` | `eb17183f8264e02507f5ca978b51241135b8e509` |
| `packages/connector/src/runtime/qidi-collection.ts` | `7197a0009ef322998da867d46aeaf547f051e6f3` |
| `packages/connector/src/runtime/collect.ts` | `cc39aa16db3dd46d10e491543b3d1a726f5269e9` |
| `packages/connector/src/runtime/agent.ts` | `4737615935e373dbaee0908a8a8e1000896659ba` |
| `packages/connector/src/runtime/farm-snapshot-provider.ts` | `c19028f9b0dc95154860b2fd34ec95efd6eef477` |
| `packages/connector/src/runtime/api-query.ts` | `d334ea16255ba06a6f23379c680f5635d8ed5aa3` |
| `packages/connector/src/runtime/printer-detail-session.ts` | `b3a65539ec717b876a99be4e019647cf0da7a496` |
| `packages/connector/src/webrtc/farm-status-sender.ts` | `616dc2a5e87939636fa743d0cda0cd6d7240ceb9` |
| `packages/connector/src/webrtc/readonly-session.ts` | `253d02a62bf27c0c6403fe2feeac0ead2ec0ff7f` |
| `packages/farm-protocol/src/state.ts` | `e4ca9351be76a11e30b04972e1c1ac92aec80276` |

Gortex não resolveu a view desta worktree. A navegação usou buscas textuais delimitadas, sem reconciliação, indexação ou mudança de hooks. Nenhuma economia de tokens foi medida ou alegada. O relatório é original; nenhum código de fabricante foi incorporado ao repositório.
