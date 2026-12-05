# Bambu: qualificação da semântica de status

Inspeção em 2026-12-05 para [#992](https://github.com/bloodf/Open3DFarmManager/issues/992). Resultado: correspondência parcial de campos, com duas divergências reproduzidas no caminho genérico. Não qualifica a integração inteira como `reference-matched`, modelos, firmware ou hardware. Nenhum comando físico, serviço ou simulador foi executado.

## Referências e implementação fixadas

A fixture existente `tests/fixtures/bambu-reference-derived.ts` e os comentários de `bambu/ams.ts` fixam BambuStudio em `23a33758933e712c6041e1f8f135f7d6b50004aa`. Foram obtidos somente estes quatro arquivos públicos nesse commit:

- [src/slic3r/GUI/DeviceManager.cpp](https://github.com/bambulab/BambuStudio/blob/23a33758933e712c6041e1f8f135f7d6b50004aa/src/slic3r/GUI/DeviceManager.cpp): estados, progresso, tempo restante, erro e camadas.
- [src/slic3r/GUI/DeviceCore/DevExtruderSystem.cpp](https://github.com/bambulab/BambuStudio/blob/23a33758933e712c6041e1f8f135f7d6b50004aa/src/slic3r/GUI/DeviceCore/DevExtruderSystem.cpp): temperatura atual e alvo do bico, especialmente linhas 319–334.
- [src/slic3r/GUI/DeviceCore/DevBed.cpp](https://github.com/bambulab/BambuStudio/blob/23a33758933e712c6041e1f8f135f7d6b50004aa/src/slic3r/GUI/DeviceCore/DevBed.cpp): temperatura atual e alvo da mesa, linhas 6–22.
- [src/slic3r/GUI/DeviceCore/DevChamber.cpp](https://github.com/bambulab/BambuStudio/blob/23a33758933e712c6041e1f8f135f7d6b50004aa/src/slic3r/GUI/DeviceCore/DevChamber.cpp): `chamber_temper` e `ctt`, linhas 28–31.

Não foi identificado pin Orca específico de status Bambu nos documentos Bambu inspecionados. Os pins Orca de Kobra X não qualificam Bambu. Comparação com Orca permanece **unproven**; nenhuma versão recente foi presumida.

Implementação inspecionada em `bloodf/Open3DFarmManager@80ab96762690197c34ffba75b293e062d27b65e9`, sem alterações nesses arquivos durante as sondas:

| Caminho                                     | Blob Git inspecionado                      |
| ------------------------------------------- | ------------------------------------------ |
| `packages/connector/src/bambu/report.ts`    | `15e2d6f9be2b45dc6cd661ec066f61506da73e20` |
| `packages/connector/src/bambu/runtime.ts`   | `9b04b244e1d9809f16cd7c46854682c2d5823bee` |
| `packages/connector/src/runtime/collect.ts` | `cc39aa16db3dd46d10e491543b3d1a726f5269e9` |

`collect.ts`, linhas 861–900, registra `createBambuRuntimeSubscription` para configuração v3 e encaminha seus snapshots e observações com timestamps. As sondas executaram os exports reais `decodeBambuReport` e `createBambuRuntimeSubscription`, com transporte sintético injetado. O coletor completo, persistência, API e navegador não foram executados.

## Resultado por campo

`matched` significa correspondência apenas no domínio descrito. `unproven` registra limite de evidência ou campo sem saída genérica demonstrada. `mismatched` exige contraexemplo executado.

| Campo                                        | Referência literal e unidade                                                              | Resultado no caminho genérico                                                                                                                                                                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gcode_state`: `RUNNING`, `PREPARE`, `PAUSE` | `DeviceManager.cpp`, 2487–2515, trata os três como impressão ativa e distingue pausa.     | **matched**: `printing`, `printing`, `paused`. Pausa foi observada na sonda do runtime. Não implica conclusão física.                                                                                                                                                                                                    |
| `gcode_state`: `SLICING`                     | A mesma função `is_in_printing_status` inclui `SLICING`.                                  | **mismatched**: decoder omite estado; após `RUNNING`, runtime remove estado anterior e emite `unavailable/stale`. Não é um estado desconhecido na referência.                                                                                                                                                            |
| `FINISH`, `FAILED`                           | `is_printing_finished`, 2518–2526, inclui ambos, sem equiparar falha a sucesso.           | **matched** na distinção local: `FINISH` → `idle`; `FAILED` → `error`. Sonda ativa→falha gera `lastJob.outcome=failed`; ativa→fim gera `completed`. Isso é interpretação do relatório fornecido, não prova física. `IDLE`→cancelamento e `OFFLINE` não foram qualificados pela referência inspecionada: **unproven**.    |
| Estado ausente ou desconhecido               | O parser só chama `set_print_state` quando a chave existe, 3418–3419.                     | Ausência não cria sucesso. Estado explicitamente desconhecido é retirado pelo runtime. Retenção por TTL e retirada são políticas locais; equivalência temporal com BambuStudio: **unproven**.                                                                                                                            |
| `print_error`                                | Campo numérico separado de `gcode_state`, 3322–3324.                                      | **matched** para código positivo: `42` → `0000-002A`; não transforma sozinho o estado em falha. `FINISH` com erro não zero conserva ambos. Decoder aceita zero como limpeza, não como medição ou prova de sucesso. Faixa assinada completa de `int` e severidade: **unproven**.                                          |
| `mc_percent`                                 | String ou inteiro, 3295–3299; uso de `100` como término em 765–767.                       | **matched** para valores inteiros de 0 a 100: normalização para 0–1; `"50"` → `0.5`, `100` → `1`. `101` e nulo são omitidos. Limites negativos, decimais e coerção ampliada são regras locais, não domínio integral provado pela referência.                                                                             |
| `nozzle_temper`, `bed_temper`                | Parsers V1 leem números sem escala adicional. Bico V1 é condicionado a um único extrusor. | **matched** para preservação numérica: `25` e `60` chegam ao snapshot; zero explicitamente fornecido permanece zero. Ausente/nulo não cria zero. Nomes locais declaram Celsius; unidade física independente não é demonstrada pelos trechos de parser: **unproven**. Não estender a múltiplos extrusores ou formatos V2. |
| `nozzle_target_temper`, `bed_target_temper`  | Valores numéricos separados dos atuais nos parsers V1.                                    | **unproven** como status genérico: sonda fornece `210` e `65`, mas decoder não exporta alvos. Não confundir temperatura atual com alvo atingido ou zero.                                                                                                                                                                 |
| `chamber_temper`, `ctt`                      | Referência separa temperatura da câmara e alvo.                                           | **unproven** no genérico: `chamber_temper:28` não aparece na saída. `ctt` não é decodificado pelo mapper inspecionado. Não qualifica aquecimento da câmara.                                                                                                                                                              |
| `layer_num`, `total_layer_num`               | Inteiros, 3438–3449; total zero ou ausente desativa suporte a camadas na referência.      | **matched** na transferência de `2/100` como `currentLayer/totalLayer`, sem escala. Semântica de total zero e suporte indisponível: **unproven**; mapper aceita zero literal, sem flag equivalente. Não comprova índice inicial nem relação atual≤total.                                                                 |
| `mc_remaining_time` numérico                 | Inteiro em minutos convertido por `*60`, 3316–3320.                                       | **matched**: `12` → `estimatedRemainingSeconds:720`; zero fornecido → zero. É estimativa fornecida pelo dispositivo, com conversão de unidade, não tempo medido nem duração derivada de progresso.                                                                                                                       |
| `mc_remaining_time` string                   | A mesma referência aceita string e aplica `stoi(...)*60`.                                 | **mismatched**: `"12"` é omitido. No runtime, após `12` numérico, `"13"` mantém `720` segundos anteriores até expirar, em vez de atualizar para `780`.                                                                                                                                                                   |
| Tempo decorrido e total                      | Nenhum contrato equivalente foi estabelecido nos quatro arquivos para esta saída.         | **unproven**: mapper não os exporta nem deriva duração de progresso. Não transformar ausência em tempo medido zero. Detalhe é escopo de outro trabalho.                                                                                                                                                                  |

## Sondas sintéticas e limites

Execução direta com Node `v24.22.2`, sem runner de testes. O primeiro import falhou por ausência de dependências de workspace neste checkout. Um loader temporário resolveu o protocolo para o arquivo desta implementação e reutilizou dependências já instaladas, sem instalar ou modificar dependências. Não houve substituição das funções examinadas.

O transporte sintético chamou `onConnection("connected")` e `onReport` com JSONs inventados. Sequência observada: `RUNNING` com progresso 50 e tempo 12 → snapshot `printing/0.5/720`; tempo `"13"` → permanece `720`; `SLICING` → `unavailable/stale`; `PAUSE` → `paused`; `FAILED` com erro 42 → `error`, alarme e desfecho `failed`; novo `RUNNING` seguido de `FINISH` → `idle` e desfecho `completed`. Alarmes permanecem independentes e não são limpos por ausência da chave.

No decoder, `{print:{}}` produz observação sem valores. `mc_percent:101`, temperatura nula e tempo nulo não geram números. A retenção de valores anteriores até TTL foi inspecionada; expiração, reconexão e o coletor completo não foram exercitados. Não há alegação de teste de integração nem de estado observado em impressora real.

## Dois candidatos de correção, sem implementação

1. **Tempo restante textual em `report.ts`.** Aceitação literal: `decodeBambuReport({print:{mc_remaining_time:"12"}})` exporta `estimatedRemainingSeconds:720`; após `12` numérico e `"13"` textual, o runtime publica `780`. Ausente, nulo ou texto inválido não cria zero. Preservar a conversão numérica existente.
2. **Estado `SLICING` no mapper genérico.** Aceitação literal: relatório `SLICING` exporta `state:"printing"`; sequência `RUNNING`→`SLICING` mantém snapshot genérico ativo, sem `lastJob` e sem `unavailable/stale` causado pela classificação. Estado arbitrário desconhecido continua sem virar sucesso.

São candidatos independentes para atribuição posterior, não alterações autorizadas por este relatório. Não duplicam correções de detalhe Bambu nem de filename/estimativa inativa Moonraker.

## Verificação e recursos

Gortex não tinha view vinculada a este worktree. Foram usadas leituras textuais limitadas, sem alterar índice, daemon ou hooks. Baseline de Git, worktrees e disco registrado fora do repositório; checkout inicialmente limpo. Somente este relatório foi criado. Nenhum processo persistente, container, imagem, volume, rede ou worktree foi criado. Arquivos públicos obtidos, loader, sondas e credencial sintética foram removidos após a coleta; baseline e resultados limitados permanecem fora do repositório para revisão. Espaço disponível ao final: aproximadamente 180 GiB.

Lint, typecheck e build não executados: não houve publicação nem alteração de implementação. Suítes de integração, banco, segurança, RTSP, navegador/e2e e aceitação final permanecem adiadas conforme `AGENTS.md`.
