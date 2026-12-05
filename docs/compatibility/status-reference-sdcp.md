# Qualificação de semântica de status SDCP

Inspeção em 2026-12-05 para [#992](https://github.com/bloodf/Open3DFarmManager/issues/992). Resultado: correspondência parcial de campos, sem qualificação global **reference-matched**. As 31 sondagens sintéticas executaram funções exportadas reais e a coleta genérica; não constituem captura de firmware nem evidência de hardware.

## Referências primárias imutáveis

Os pins já constavam em `docs/fullfarmmanager/evidence/elegoo.md`; somente estes dois arquivos públicos foram obtidos, sem consultar versões recentes:

- **SPEC**, fornecedor da placa: [CBD, `SDCP(Smart Device Control Protocol)_V3.0.0_EN.md`, commit `f977215761ee2e8c6d02ab06a68dc4d2b710a255`](https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/f977215761ee2e8c6d02ab06a68dc4d2b710a255/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md#L125-L221). Seções Status Information, Machine Status Description, PrintInfo e ErrorNumber. SHA-256 do conteúdo: `ac6d19f972434240d8f95d1fdf951ddf83e2405896a1980e5feb368f973930a1`.
- **LINK**, fabricante: [ELEGOO, `src/lan/adapters/elegoo_fdm_cc/elegoo_fdm_cc_message_adapter.cpp`, commit `ec2d2269b588608a1b9ccb4ff9627ddb758ea482`](https://github.com/ELEGOO-3D/elegoo-link/blob/ec2d2269b588608a1b9ccb4ff9627ddb758ea482/src/lan/adapters/elegoo_fdm_cc/elegoo_fdm_cc_message_adapter.cpp#L564-L825). Enumerações iniciais e `handlePrinterStatus`. SHA-256: `a5fbbf623d5de4f1d28f9895b6781ade8e0bbc82de34664bce9c69250324ee55`.

SPEC não fornece matriz de modelo/firmware. O caminho de resina aceita somente Saturn 4 Ultra, Saturn 4 Ultra 16K e Mars 5 Ultra, protocolo `V?3.0.0`; esta inspeção não amplia essa lista nem valida descoberta específica de firmware. A evidência anterior de Saturn 16K V1.5.6 continua limitada àquela observação. Centauri Carbon usa caminho próprio; a observação anterior V1.1.46 não se transforma em qualificação por esta comparação. Carbon 2/2 Combo e Saturn 3 Ultra permanecem fora do escopo implementado. LINK é implementação do fabricante, não especificação normativa de unidades nem matriz de firmware.

## Implementação e método

Base inspecionada: commit `a43a5d99cffd7811fbf3527884d7fd5b85170f81`. Blobs Git dos arquivos efetivamente lidos:

| Caminho | Blob |
| --- | --- |
| `packages/connector/src/sdcp/index.ts` | `9f7aafd80e841b4c413956b9b174b7a3e5bc7f00` |
| `packages/connector/src/sdcp/monitor.ts` | `05a784c2e3818cbeea32ad46f0663967f4a040d7` |
| `packages/connector/src/sdcp/report.ts` | `de755584d0be6ddf64b67c2f68bc04a47a67254f` |
| `packages/connector/src/sdcp/models.ts` | `c9b267c1874a121bbd94e0a6cd296cc4442a241f` |
| `packages/connector/src/sdcp/detail.ts` | `17bd76e34f4b0f43174778cf0cf8829691f27997` |
| `packages/connector/src/runtime/sdcp-collection.ts` | `b0215d54269d08d3e175f97d520f72f947e64ad9` |

A coleta seleciona `connectSdcp` para resina e `monitorSdcp` → `decodeSdcpStatus(..., 'fdm')` para Carbon. O decodificador usado no controle não determina o status genérico de resina. A coleta publica estado, progresso opcional e identidade; não publica camadas, temperaturas ou tempos.

Sondagens diretas em Node 24.22.2, sem runner de suíte: imports reais desses módulos, transporte WebSocket substituído por EventEmitter em memória e descoberta substituída por identidade sintética. Nenhum socket foi aberto; `send()` lançava erro caso chamado. A função real `boundPrinterString` foi resolvida diretamente ao arquivo existente porque os links de workspace não estavam instalados. Cada quadro passou pelo callback real de mensagem, por `snapshot()` e por `createSdcpCollection().onObservation`. O aborto encerrou cada coleta; nenhum comando de transporte foi enviado. Configuração, descoberta real, transporte, agregação posterior e renderização não foram qualificados.

Gortex não tinha view vinculada para este worktree; foram usadas leituras textuais delimitadas, sem reconciliação, indexação ou alteração de daemon/hooks.

## Comparação campo a campo

**Matched** significa apenas correspondência do campo e cenário descritos. **Mismatched** indica diferença observável. **Unproven** não autoriza inferir suporte, unidade ou ausência física.

| Campo/cenário | Fonte literal | Resultado real e classificação |
| --- | --- | --- |
| Resina, estado ativo | SPEC `CurrentStatus` contém `1` = tarefa de impressão; subestados 1–4 e 10 são fases da tarefa | **Matched** para redução a `printing`; sonda de exposição `[1]/3` publicou `printing`. Demais fases verificadas por leitura, não por execução individual. |
| Resina, pausa/transições | SPEC 5 = executando pausa, 6 = suspensa, 7 = executando parada | **Matched** na distinção de pausa concluída: `[1]/5 → printing`, `[1]/6 → paused`, `[1]/7 → printing`. O estado genérico perde a fase, sem afirmar confirmação de comando. |
| Resina, parada/conclusão | SPEC mantém o subestado mais recente; 8 = parado, 9 = concluído | **Matched** como estado atual ocioso para `[0]/8` e `[0]/9 → idle`; nenhum resultado de sucesso físico foi emitido. `[1]/9 → printing` confirma prioridade da tarefa ativa sobre subestado retido. Resultado final da tarefa permanece **unproven** no feed genérico. |
| Resina, outras atividades | SPEC 2 = transferência, 3 = teste de exposição, 4 = autoteste | **Mismatched**: `[2]/9`, `[3]/9`, `[4]/9`, erro 0, publicam `idle`. São atividades distintas de máquina ociosa, alcançáveis pelo mesmo parser. Não demonstram sucesso de impressão, mas perdem a indicação de ocupação. |
| Resina, erros | SPEC `ErrorNumber`: 0 normal; 1 MD5, 2 leitura, 3 resolução, 4 formato, 5 modelo | **Matched** para presença de falha: cada valor 1–5 publicou `error`, inclusive com máquina `[0]`. Código 999 também publicou `error`, conservadoramente; seu significado é **unproven**. Causas individuais não são publicadas. |
| Resina, campos ausentes/desconhecidos | SPEC mostra os campos, sem regra normativa para omissão | **Unproven** como contrato de ausência do fabricante. Sondas sem `ErrorNumber`, sem `Status` e com `CurrentStatus=[99]` não geraram observação inicial; não produziram zero ou sucesso. Por leitura, quadro inválido após válido conserva o anterior até expirar (30 s por padrão); não implica reconhecimento da nova fase. |
| Resina, camadas | SPEC `CurrentLayer` = camada atual, `TotalLayer` = total | **Matched** para valores fornecidos válidos: 25/100 preservado em snapshot. A coleta descarta os dois contadores, portanto sua exposição genérica é **unproven**. |
| Resina, progresso | SPEC não fornece `Progress`, percentual ou regra de progresso por duração | **Unproven** como progresso medido da máquina. A implementação deriva fração de camadas: 25/100 → 0,25; 0/100 → 0; 100/100 → 1. O intervalo implementado é [0,1], não percentual [0,100]. Não representa tempo decorrido nem conclusão física. |
| Camadas inválidas/ausentes | Sem semântica normativa de omissão nesses pins | **Matched** com preservação de desconhecido nas sondas: camada 101/100, −1/100, 1,5/100, total 0 ou camada ausente omitem progresso; não viram zero. Zero só aparece quando camada 0 foi fornecida com total válido. |
| Resina, temperaturas e alvo | SPEC `TempOfUVLED`, `TempOfBox`, `TempTargetBox`, todos °C | **Unproven** como recurso implementado: valores 31,5/28,25/30 foram ignorados, não publicados como zero. Não há conversão ou alvo inferido. SPEC não fornece alvo UVLED neste objeto. |
| Resina, tempos | SPEC `CurrentTicks` = tempo atual em ms; `TotalTicks` = total estimado em ms | **Unproven** como recurso implementado: 12345/50000 não chegam ao snapshot/coleta. Não há segundos, restante derivado ou duração medida publicados. Total estimado fornecido não deve ser tratado como duração final medida. |
| Carbon, estado | LINK enumera 6 pausado, 12 retomando, 13 imprimindo, 14 erro | **Matched** para sondas `[1]/13 → printing`, `[1]/6 → paused`, `[1]/14 → error` e `[0]/9 → idle`. `[1]/12` não produz observação inicial: transição omitida, sem sucesso inventado. Correspondência completa das fases é **unproven**. |
| Carbon, erro ausente | LINK não lê `PrintInfo.ErrorNumber`; usa fase de erro 14 | **Matched** nas sondas sem `ErrorNumber`: fase 13 imprime e fase 14 produz `error`. Internamente o decoder substitui erro ausente por 0; isso não é medição física de ausência de falha. Não extrapolar para resina. |
| Carbon, progresso e camadas | LINK lê `PrintInfo.Progress`, `CurrentLayer`, `TotalLayer` separadamente | **Mismatched** na escolha do dado: `Progress=80`, camadas 25/100, publica 0,25. `Progress` é ignorado; a fração é derivada, não o valor fornecido. Escala/faixa normativa de `Progress` é **unproven** neste arquivo (não assumir percentual apenas pelo nome). Camadas chegam ao snapshot, mas não à coleta. |
| Carbon, temperaturas e alvos | LINK lê `TempOfHotbed`, `TempTargetHotbed`, `TempOfNozzle`, `TempTargetNozzle` | **Unproven** como recurso implementado: 60/65/200/210 são ignorados. O trecho não declara unidade normativa; não transferir automaticamente a unidade dos sensores de resina. Defaults 0 do cliente do fabricante não justificam fabricar medição local. |
| Carbon, tempos | LINK lê `CurrentTicks` e `TotalTicks`; comenta restante estimado em segundos após subtração | **Unproven**: 123/500 não são publicados. O comentário sugere segundos no cliente Carbon, mas não estabelece contrato normativo de firmware para os dois campos. Não aplicar a regra ms de SPEC à família FDM sem evidência adicional. |

O detalhe SDCP também só recebe estado e progresso; não recupera essas temperaturas, camadas ou durações ausentes. Histórico não foi qualificado nesta unidade.

## Candidato de correção independente

Apenas um candidato acionável, sem implementação nesta unidade: impedir que os estados de resina 2, 3 e 4 sejam publicados como `idle` no caminho genérico. Responsabilidade limitada a `sdcp/index.ts` e sua projeção na coleta, sem editar outros adaptadores ou caminhos de escrita.

Aceitação literal: com `ErrorNumber=0`, `PrintInfo.Status=9`, camadas 25/100 e `CurrentStatus` igual a `[2]`, `[3]` ou `[4]`, nenhum callback de observação pode afirmar `state='idle'`; deve preservar ocupação/desconhecimento compatível com o contrato existente. `[0]/9` continua `idle`, `[1]/3` continua `printing`, `[1]/6` continua `paused`, e erro 1–5 continua `error`. Campo ausente não pode virar sucesso ou progresso zero. A correção não precisa criar um novo estado público para satisfazer esse critério.

A diferença de `Progress` do Carbon fica registrada, sem segundo candidato: falta prova primária da escala/faixa para especificar uma conversão literal correta. Não foram duplicadas correções de Moonraker ou Bambu.

## Verificação e limites

As 31 sondagens concluíram com assertions sobre estado do snapshot, estado/progresso na coleta e os limites de camadas descritos. Não são unit tests, lint, typecheck ou build. A primeira tentativa parou por ausência do link de workspace; a resolução direta ao código existente permitiu a execução, sem instalar dependências. Não houve alteração de implementação, dependência, política ou driver.

Somente este relatório integra o commit. Verificação documental por `git diff --check` e inspeção do diff/caminho antes do commit. Gates de publicação `npm run lint`, `npm run typecheck` e `npm run build` não executados nem declarados aprovados; publicação permanece pendente. Integração, banco, segurança final, Go, RTSP, journeys e e2e permanecem adiados conforme a regra do projeto. Nenhum serviço, simulador, impressora de rede ou hardware foi usado.

Recursos: baseline de disco/Git/worktrees registrado fora do repositório; nenhum processo persistente, container, imagem, volume, rede ou worktree criado. Evidência local delimitada retém os dois arquivos públicos, script e resultado das sondagens, além do ledger; não faz parte do commit. Nenhum recurso de outra tarefa foi removido.
