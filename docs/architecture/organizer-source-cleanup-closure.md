# Verificação da recuperação da limpeza da origem

## Resultado e revisões

O P2 de [organizer-source-authority-review.md](organizer-source-authority-review.md) está resolvido para a falha transitória de remoção verificada. A limpeza mantém os caminhos sob responsabilidade do módulo até a recuperação. A autoridade de leitura permanece encerrada.

A verificação executou o módulo real de `organizer-source.ts` no HEAD `4adb365dc45640855bc5e8da3e78db1310fcd5bf`, que contém a correção `437929d3cc0355f0ae0a182674177d849aaae001`. O relatório original foi consultado na revisão `a4d51e983ea14011018663f749a0762bc649734c`. A implementação anterior está em `0aed0820525e84861ef2cda99c07672d87099155`.

## Evidência dinâmica

Um programa externo executado com Node 24.22.2 importou diretamente o módulo TypeScript. Usou pequenos fluxos de bytes e arquivos privados temporários reais. Não substituiu o token nem os handles de arquivo. Envolveu somente `open` para registrar os handles reais e `unlink` para provocar `EBUSY` nos snapshots criados pelo próprio programa.

- A construção validou os bytes e emitiu um token real, mesmo com a remoção inicial do nome bloqueada. A leitura retornou os bytes esperados.
- A primeira chamada de `disposeVerifiedSource` encerrou a autoridade imediatamente, rejeitou com `storage-unavailable` e fechou todos os handles. A recuperação durante a falha informou `pending: 1`.
- Após retirar a falha transitória, a remoção apagou o snapshot. Um arquivo adicional, sem propriedade do módulo, impediu a remoção do diretório e permaneceu intacto. A limpeza continuou observável com `pending: 1`. O programa removeu seu próprio arquivo adicional; nova disposição removeu o diretório.
- Chamadas repetidas de disposição e recuperação terminaram sem resíduos e com `pending: 0`. Leitura e rehash continuaram recusados com `cancelled` após a recuperação.
- Um segundo construtor gravou três bytes antes de uma falha do fluxo. Recusou a origem com `storage-unavailable`, fechou o writer e manteve o snapshot parcial observável pela recuperação. Com `unlink` restabelecido, a recuperação explícita removeu arquivo e diretório; sua repetição informou zero pendências.

O `finally` do programa confirmou que todos os handles tinham `fd === -1`, que todos os diretórios de snapshots registrados estavam ausentes e que as funções originais do sistema de arquivos foram restauradas. As asserções passaram.

## Contrato do chamador da prévia

A leitura estática do commit local separado `e1aa8e777c0ae1583c0e6c141f9466a519952321`, em `organizer-preview-route.ts:194–199`, confirmou que o chamador aguarda `disposeVerifiedSource` em `finally` após o planejamento. Uma rejeição de limpeza alcança o `catch` externo, que registra apenas `organizer preview failed` e lança o erro de indisponibilidade. O `finally` externo libera `previewInFlight`. Não há diagnóstico específico com caminhos privados nem chamada automática de recuperação nesse chamador. Esse arquivo não existe no HEAD executado e não foi alterado ou executado nesta verificação.

## Limites e recursos

A prova cobre falha transitória de `unlink`, recusa após cópia parcial, fechamento de handles, repetição e preservação de um arquivo adicional. Não demonstra recuperação de falha de `close`, troca de identidade, reinício do processo ou todas as plataformas. A recuperação mantém registros em memória e exige uma chamada explícita do servidor. Não concede leitura, liberação de resultado, gravação da origem ou autorização de publicação.

A navegação Gortex não forneceu resultados utilizáveis; foram usadas buscas textuais limitadas, sem iniciar daemon ou indexação. O programa e seu log, a linha de base de disco/Git/worktrees e a auditoria de limpeza ficam fora do repositório como evidência reproduzível. Todos os snapshots e o arquivo adicional pertenciam exclusivamente a esta verificação e foram removidos. Nenhum serviço, simulador, contêiner, banco, hardware ou worktree foi criado ou alterado.

Somente este documento mudou. Não houve execução de suítes existentes ou alteração de implementação. A formatação do arquivo e `git diff --check` são verificações documentais. Lint, typecheck e build pertencem ao gate nativo; integração, segurança final, navegador e aceitação permanecem pendentes conforme as regras do projeto.
