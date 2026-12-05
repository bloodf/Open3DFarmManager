# Identidade dos campos de temperatura Creality por caminho de protocolo

Inspeção em 2026-12-05, base local `02a4e6b81fee5f1ecc8f3ff47a407aedd3822722`. Resultado: **não há perfil selecionável comprovado para corrigir os aliases de temperatura do Connector**. O código oficial comprova transformações em caminhos distintos. Não comprova que todos esses nomes pertençam ao mesmo protocolo, modelo ou firmware. Nenhuma mudança de decoder ou coletor é proposta neste relatório.

Este documento delimita as linhas de temperatura de [status-reference-creality.md](../compatibility/status-reference-creality.md). Uma diferença contra a forma interna da UI não demonstra, sozinha, divergência no transporte de uma impressora configurada. O nome `nozzleTemp2` não identifica universalmente um alvo nem uma segunda temperatura medida.

## Fontes e rastreabilidade

A fonte M é o [bundle oficial CrealityPrint](https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/resources/web/deviceMgr/assets/D-MKTaRJ.js), commit `6262848e302b8c0d593f2b341cd01310aa2f58a1`, caminho `resources/web/deviceMgr/assets/D-MKTaRJ.js`. A leitura pública retornou 7.638.579 bytes, blob Git `1f8397a2904b325a5899d8bd46dacd70e2347df2`. Os localizadores abaixo são strings literais pesquisáveis no arquivo compilado. Não dependem dos nomes ou rótulos de um enum da UI.

A fonte O é [OrcaSlicer, CrealityPrint.cpp](https://github.com/OrcaSlicer/OrcaSlicer/blob/07f38df2a4fd3439cffbf991ee41ee99ec71fbee/src/slic3r/Utils/CrealityPrint.cpp), commit `07f38df2a4fd3439cffbf991ee41ee99ec71fbee`, caminho `src/slic3r/Utils/CrealityPrint.cpp`. As linhas 303–308 reconhecem `heart_beat` e respondem `ok`. Esse trecho documentado em [creality-detail.md](../protocols/creality-detail.md) e no cliente local sustenta o tratamento de transporte, não a identidade de temperaturas. As fontes comunitárias listadas nesse documento não estabelecem um contrato oficial por firmware.

## Transformações antes da apresentação

| Caminho em M | Origem e transformação efetivamente encontradas | Contexto comprovado e limite |
| --- | --- | --- |
| Dispositivo LAN por WebSocket | O cliente constrói `ws://<endereço>:9999` ou `wss://<endereço>:<wssPort>`, com 443 como default seguro. `messageHandler(n)` ignora o texto `ok`; para os demais frames chama `setDataFromDevice(i,JSON.parse(n.data))`. Este seleciona o registro por propriedade do socket e chama `applyDeviceData(n,i)`. O método copia as chaves de `i` para `n.data` sem renomear temperaturas. `formatTemperatureData(n,i)` usa `nozzleTemp` e `bedTemp0` como valores, e `targetNozzleTemp` e `targetBedTemp0` como alvos, com `parseFloat`. | A cadeia demonstra campos lidos diretamente de JSON desse caminho, antes dos rótulos de apresentação. Não demonstra quais modelos ou versões de firmware os emitem. A escolha ws/wss é de transporte, não uma versão de schema de temperatura. |
| Impressora antiga / WiFi box por HTTP | `getOldPrinterState(n)` monta `http://<endereço>:81/protocal.csp`, acessado pelo proxy local do aplicativo. Primeiro solicita `fname=net&opt=iot_conf&function=set&ReqPrinterPara=1`; depois lê `fname=Info&opt=main&function=get`. O corpo objeto de `le.data` entra em `setDataFromOldPrinter(n)`. Este associa `ssid.split("-")[1]` ao MAC e copia `nozzleTemp` para `H.data.nozzleTemp`, `bedTemp` para `H.data.bedTemp0`, `nozzleTemp2` para `H.data.targetNozzleTemp` e `bedTemp2` para `H.data.targetBedTemp0`. `formatTemperatureDataByOldPrinter` consome os valores e alvos já normalizados. | A transformação prova o papel de alvo de `nozzleTemp2` nesse caminho HTTP. Não o prova em WebSocket. `heartbeat()` escolhe este caminho quando `oldPrinter` é verdadeiro; o fluxo de adição após resposta HTTP constrói `oldPrinter:!0`. O relatório não executou a solicitação inicial de configuração nem qualquer outro acesso a equipamento. |
| Klipper separado | `heartbeat()` encaminha `type===4` para `getKlipperPrinterState`. `DeviceInterfaceKlipper.onGetKlipperInterfaceState` lê `le.data.result.status`. `setDataFromKlipperState(n,i)` constrói `bedTemp0` e `targetBedTemp0` de `heater_bed.temperature` e `.target`; constrói `nozzleTemp` e `targetNozzleTemp` de `extruder.temperature` e `.target`. | Aqui os nomes da UI são derivados de objetos de aquecedor, não chaves brutas equivalentes ao JSON stock LAN. Os defaults `??0` do aplicativo não comprovam medição zero. Esse caminho não qualifica o binding stock do Connector. |

Há ainda usos de `nozzleTemp2` em ajuste de temperatura e RPC cloud no bundle. Um parâmetro de escrita não estabelece a identidade de um campo recebido. Esses usos não qualificam telemetria, não habilitam comandos e não resolvem a possibilidade de outro perfil usar o sufixo para uma segunda medição.

A prova disponível é de caminho de software. M não fornece, nos trechos rastreados, uma matriz exaustiva de modelos/firmwares para essas identidades. Valores de `model`, `modelVersion` e presets de apresentação não substituem essa matriz nem uma captura de transporte com proveniência. Não se atribui nenhum desses perfis a K1, K2 ou outro modelo por nome.

## Configuração realmente disponível no Connector

O schema estrito `CrealityBinding`, em `packages/connector/src/config/creality.ts`, aceita somente `printerKey`, `host`, `port`, `transport`, `httpsPort`, `caFile`, `httpPort` e `cfsFeed`. `port` tem default 9999. Nenhum campo declara `oldPrinter`, perfil de telemetria, modelo ou firmware autoritativo. `httpPort` é porta de upload; não seleciona o protocolo HTTP antigo de status. `cfsFeed` é uma opção de controle existente e não identifica protocolo de temperatura.

Em `packages/connector/src/runtime/collect.ts`, configuração v4 passa o binding para `createCrealityCollection`. Em `packages/connector/src/creality/index.ts`, `createCrealityTelemetryClient` resolve o endpoint, lê mensagens WebSocket não binárias, faz parse de JSON e entrega o objeto a `decodeCrealityFields`. Não há transformação equivalente a `setDataFromOldPrinter` nem seleção de perfil antes desse decoder.

`resolveCrealityEndpoint`, em `packages/connector/src/discovery/creality.ts`, usa ws explícito/porta legada ou metadados HTTPS `/info` para escolher conexão segura e porta. O objeto retornado contém endpoint e informações TLS, sem perfil de temperaturas. O termo local `legacy` nessa função distingue a configuração de conexão e não prova o protocolo HTTP antigo de M. Modelo/MAC descobertos identificam o equipamento; não fornecem contrato de campos por firmware. `mapCrealityFirmware` e `reportedModelProfile`, usados pela coleção, geram observações descritivas depois da decodificação. Não selecionam identidades de temperatura.

Logo, a configuração existente não permite selecionar com autoridade o perfil HTTP comprovado em M. Também não discrimina versões do schema WebSocket. Acrescentar aliases globais ou escolher pelo modelo, porta, TLS ou presença de uma chave elevaria uma hipótese a contrato.

## Probes sintéticos do comportamento atual

Foram chamadas as funções reais `decodeCrealityStatus` e `CrealityBinding.safeParse` em Node 24.22.2, sem cliente de transporte. Um hook de resolução apontou os dois pacotes internos para os fontes deste checkout e dependências externas para dependências já existentes. Não substituiu funções nem abriu sockets. Não houve instalação. Duas tentativas anteriores falharam na resolução de dependências e na recursão do hook; os resultados abaixo vêm da execução posterior concluída.

Os exemplos usam JSON numérico literal. Zero significa apenas o número fornecido pelo frame sintético; não é uma medição física validada.

| Entrada literal do decoder | Saída literal observada |
| --- | --- |
| `{"nozzleTemp":0,"bedTemp":0,"nozzleTemp2":0,"bedTemp2":0}` | `{"nozzleTemp":0,"nozzleTarget":0,"bedTemp":0,"bedTarget":0}` |
| `{"nozzleTemp":0,"bedTemp0":0,"targetNozzleTemp":0,"targetBedTemp0":0}` | `{"nozzleTemp":0}` |
| `{}` | `{}` |
| `{"nozzleTemp":null,"bedTemp":null,"nozzleTemp2":null,"bedTemp2":null}` | `{}` |
| `{"nozzleTemp":"0","bedTemp":"0","nozzleTemp2":"0","bedTemp2":"0"}` | `{}` |
| `{"nozzleTemp":201,"bedTemp":59,"bedTemp0":61,"nozzleTemp2":210,"targetNozzleTemp":220,"bedTemp2":60,"targetBedTemp0":65}` | `{"nozzleTemp":201,"nozzleTarget":210,"bedTemp":59,"bedTarget":60}` |
| `{"nozzleTemp":201,"bedTemp0":61,"targetNozzleTemp":220,"targetBedTemp0":65}` | `{"nozzleTemp":201}` |
| `{"nozzleTemp":201,"nozzleTemp2":35}` | `{"nozzleTemp":201,"nozzleTarget":35}` |

O último caso comprova que o decoder atual chama 35 de alvo, sem evidência de perfil. Não comprova que 35 seja alvo ou segunda medição em um equipamento. O caso conflitante comprova preferência implícita pelos nomes antigos, sem detecção de conflito. Não é uma precedência qualificada pela fonte. Ausência e null não criam zero; strings numéricas são omitidas apesar de M usar `parseFloat`.

`CrealityBinding.safeParse({printerKey:"synthetic",host:"192.0.2.1",profile:"modern"}).success` retornou `false`. O schema rejeita a chave adicional; o endereço documental não foi acessado.

## Decisão e evidência faltante

`bedTemp0`, `targetBedTemp0` e `targetNozzleTemp` permanecem formas sem suporte no decoder, com alcance por modelo/firmware não comprovado. A interpretação existente de `nozzleTemp2`/`bedTemp2` permanece registrada como comportamento atual, não como contrato WebSocket qualificado. A prova do caminho HTTP não pode validar retroativamente esse comportamento.

Para um mapeamento futuro, faltam uma ligação verificável entre o perfil de transporte e o equipamento configurado, a proveniência dos campos por modelo/firmware e uma discriminação autoritativa disponível ao decoder. Também falta resolver como variantes simultâneas são interpretadas nesse perfil. Sem essa prova, o conflito semântico permanece desconhecido. A presença das duas variantes não autoriza escolher uma, somar dados de perfis diferentes ou atribuir zero a campos ausentes. Isso é um limite desta qualificação; o decoder atual não implementa detecção de conflito.

Não há candidato mínimo de correção aprovado por esta evidência. Uma eventual correção de identidade pertenceria a `packages/connector/src/creality/index.ts`, após resolver a seleção do perfil. A retenção e publicação de alvos pertencem separadamente a `packages/connector/src/runtime/creality-collection.ts`, já com outro responsável. Este relatório possui somente `docs/architecture/creality-temperature-field-profiles.md`. Não altera os trabalhos de estado, término ou fidelidade da coleção, não cria política e não habilita comandos ou opções.

## Verificação e limites

Gortex recusou a consulta porque o worktree não está vinculado a uma view. A inspeção usou buscas limitadas, sem reconciliar, indexar ou alterar hooks. A leitura web do bundle falhou ao decodificar a resposta; a leitura HTTPS direta do mesmo arquivo público fixado foi concluída e conferida pelo tamanho e blob acima.

A verificação executada consiste em leitura dos fontes, probes diretos sintéticos e revisão do diff do relatório. Não houve suíte unitária, gates duplicados de lint/typecheck/build, integração, banco, segurança, navegador, e2e ou aceitação. Integração e aceitação finais continuam pendentes pela condição do proprietário. Nenhum serviço, VM, simulador, hardware ou rede de impressora foi usado. O relatório não autoriza publicação nem mudança de configuração.
