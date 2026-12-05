# Próximas correções de fidelidade do status Moonraker

## Corte e evidências

Inspeção de fonte em `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`, em 2026-12-05. Duas unidades independentes estão prontas. Este documento não implementa mudanças nem comprova execução dos casos propostos.

Foram lidos `moonraker/normalize.ts`, `moonraker/snapshot.ts`, `moonraker/subscription.ts`, `moonraker/parse.ts`, a seleção de objetos em `moonraker/client.ts`, a coleta, o provedor de snapshots e o consumidor da API genérica. Os caminhos Moonraker são relativos a `packages/connector/src/`.

As referências locais consultadas foram [o contrato fixado](../protocols/snapmaker-u1-moonraker.md) e [o levantamento da coleta](../compatibility/moonraker-baseline.md). O segundo descreve uma revisão antiga; suas lacunas não foram presumidas atuais. Para confirmar o contrato público genérico, foram consultadas estas fontes primárias oficiais, sem usar comportamento específico de U1 como regra genérica:

- [Moonraker, consulta e assinatura de objetos](https://github.com/Arksine/moonraker/blob/b559b9a81161f958a43c2f527b6ad96f73310d5d/docs/external_api/printer.md). A consulta retorna os atributos selecionados; a assinatura transmite atualizações parciais.
- [Klipper, referência de status](https://github.com/Klipper3d/klipper/blob/e6c3e65fd583f2759f60dbec20a559e45d08fbd3/docs/Status_Reference.md#print_stats). `print_stats` publica arquivo, durações e estado; `virtual_sdcard.progress` estima progresso por posição no arquivo.
- [Klipper, implementação de print_stats](https://github.com/Klipper3d/klipper/blob/e6c3e65fd583f2759f60dbec20a559e45d08fbd3/klippy/extras/print_stats.py) e [virtual_sdcard](https://github.com/Klipper3d/klipper/blob/e6c3e65fd583f2759f60dbec20a559e45d08fbd3/klippy/extras/virtual_sdcard.py). `set_current_file` redefine as estatísticas e registra o nome; uma falha pode manter posição parcial e duração após `note_error`. O SHA Klipper foi resolvido do ramo público durante a inspeção; não identifica firmware instalado.

## Caminho até o consumidor genérico

[`collectIntoQueue`](../../packages/connector/src/runtime/collect.ts) cria a assinatura com `jobFields: true`. O evento normalizado passa por `onEvent` e `queue.enqueue`. A API lê o estado persistido da impressora. A rota [`status.get.ts`](../../apps/farm/server/api/integrations/v1/printers/[id]/status.get.ts) chama [`getIntegrationPrinterStatus`](../../apps/farm/server/utils/integration-printers.ts), que copia `filename` e `estimatedRemainingSeconds` de `PrinterState` para a resposta autorizada por `printers:read`. Portanto, ambos os campos abaixo têm consumidor real; não dependem de acrescentar uma API.

## Unidade 1: publicar mudança isolada de arquivo

**Propriedade exclusiva:** `packages/connector/src/moonraker/subscription.ts` e `tests/unit/moonraker-client.test.ts`.

`publish` atualiza o baseline e produz `parsed.printer.filename`, mas `nextFingerprint` não inclui esse campo. Dois arquivos selecionados consecutivamente com estado `standby`, progresso zero e durações zero produzem o mesmo fingerprint. A observação bruta muda, mas nenhum novo evento durável é emitido por essa diferença. A API pode continuar mostrando o arquivo anterior até outra mudança ou a renovação completa periódica. A renovação de 60 segundos já existe e deve ser preservada.

A correção fica na deduplicação: incluir o nome normalizado na comparação que decide publicar. Não acrescentar leitura de metadados, polling ou descoberta.

Aceitação literal no simulador local já usado pelo arquivo de teste, com `jobFields: true`:

1. Snapshot em `eventtime: 10`, `webhooks.state: "ready"`, `print_stats: { state: "standby", filename: "a.gcode", print_duration: 0, total_duration: 0 }` e `virtual_sdcard.progress: 0` publica `filename: "a.gcode"`.
2. Delta em `eventtime: 11` contendo somente `print_stats.filename: "b.gcode"` publica um segundo snapshot com `filename: "b.gcode"`, antes de qualquer renovação completa.
3. Repetir `"b.gcode"` em `eventtime: 12` não publica um terceiro snapshot por mudança de arquivo. Um delta com nome vazio publica a remoção de `filename`, sem conservar `"b.gcode"`.

Executar somente `npx vitest run tests/unit/moonraker-client.test.ts` após alterar esse teste. Preservar as verificações existentes de ordenação, invalidação e encerramento de recursos.

## Unidade 2: omitir estimativa após falha ou perda de prontidão

**Propriedade exclusiva:** `packages/connector/src/moonraker/normalize.ts` e `tests/unit/moonraker-parser.test.ts`.

O cálculo atual usa apenas duração e progresso. Com `print_duration: 120` e `progress: 0.25`, produz `estimatedRemainingSeconds: 360` mesmo quando `print_stats.state` é `error`. Klipper pode conservar esses valores após falha. A API genérica então apresenta uma estimativa de conclusão para uma impressão que falhou.

A política proposta é local, não um campo prometido por Moonraker: calcular a estimativa derivada somente com `webhooks.state: "ready"` e estado de impressão `printing` ou `paused`. Preservar a estimativa pausada como tempo de impressão restante, sem prever quando o operador retomará. Não alterar estado, progresso, duração, mensagem de cancelamento ou resumo do último trabalho.

Aceitação literal pela função pública `parseMoonrakerSnapshot`, com duração 120 e progresso 0.25:

1. `ready/printing` e `ready/paused` retornam estimativa 360.
2. Cada estado `standby`, `complete`, `cancelled` e `error` omite a propriedade `estimatedRemainingSeconds`, mantendo o mapeamento de estado existente.
3. `webhooks.state` igual a `startup`, `shutdown` ou `error`, mesmo com `print_stats.state: "printing"`, omite a estimativa. Progresso zero ou um, duração ausente e duração inválida continuam sem estimativa.

Executar somente `npx vitest run tests/unit/moonraker-parser.test.ts` após alterar esse teste. Esta unidade não depende da unidade 1 e não modifica seus arquivos.

## Exclusões e verificação

As correções integradas de metadados por página, adaptação de `server.files.metadata`, diretório de upload e renovação completa não são novas unidades. Foram considerados os commits `e15944622134266dd15ba4a1cd0d91af25bae183`, `d8138a26f46d4b613c7e0c4bd0cbc2bdc8bbba3c` e `91cde7441ac7e636d382c596e309370a415c96bf`, além do código de renovação presente no corte. Nenhum trabalho de PR foi assumido.

`snapshot.ts` trata JPEG de câmera, não a projeção de status; nenhuma mudança foi identificada ali. A assinatura também descarta `total_duration` na reconstrução usada pelo normalizador, mas o consumidor genérico inspecionado não expõe duração total. Isso não foi promovido a uma terceira unidade. Não foram propostas convenções de nomes para sensores, inferências de capacidades ou novos comandos.

Gortex foi tentado primeiro e retornou `context deadline exceeded`. A inspeção usou leituras e buscas delimitadas, sem criar índice ou alterar o daemon. Nenhum teste, build, serviço ou simulador foi executado. A verificação deste documento é `git diff --check` e leitura do arquivo final. Lint, typecheck e build permanecem gates separados antes de publicação. Integração, banco, segurança, hardware e e2e continuam pendentes sob a regra de conclusão do projeto.

O baseline de disco, Git e worktrees e o inventário de recursos ficaram em registro local externo ao repositório. O checkout começou limpo. Não foram criados processos persistentes, worktrees, contêineres, volumes, redes ou imagens. Apenas o registro local de evidência permanece; nenhum recurso preexistente foi removido. A auditoria final registrou aproximadamente 196 GiB livres.
