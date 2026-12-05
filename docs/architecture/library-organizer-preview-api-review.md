# Revisão da autoridade HTTP da prévia da biblioteca

Cabeça examinada: `cbb321e4241f5a83dc9a1e7f43e2644e6da049e7`.
A referência `orq/tpjl65/integrate-library-organizer-preview-api-a1` apontava para essa cabeça durante a revisão. A leitura usou objetos Git dessa revisão, independentemente do gate nativo e do checkout do revisor.

## Resultado

**P1: a integração HTTP solicitada não existe nessa cabeça.** Em `apps/farm/server/utils/library/routes.ts:92`, `LibraryOperation` não inclui uma operação de prévia. O arquivo não importa `organizer.ts` nem `organizer-source.ts`. A árvore de `apps/farm/server/api` não contém uma rota de organização ou prévia. A busca por `openVerifiedLibrarySource` e `planArrangement` em `apps` e `packages` encontra apenas suas declarações e comentários, sem consumidor de produção.

A correção necessária é entregar a integração e submetê-la a uma revisão da nova cabeça. Esta revisão não aprova alterações futuras. A ausência é uma lacuna funcional e de evidência, sem demonstração de exploração de uma rota existente.

## Evidência independente do gate

- `libraryRoutes`, em `routes.ts:535`, verifica identificadores, método, sessão e limite por sessão. A verificação de origem, em `routes.ts:337`, depende da lista de mutações existente. Esses controles não demonstram uma política para uma operação ausente. As decisões de acesso das operações existentes passam pelo store.
- Não foi possível executar fixtures de autenticação/store pela rota de prévia real. Seleção de versão viva da mesma fazenda, papel permitido, SHA esperado antes do blob, rejeição de DTO, origem inválida, fazenda/versão estrangeira, admissão única e cancelamento HTTP permanecem **não comprovados**. Não foi criada uma rota substituta para simular aprovação.
- O produtor `organizer-source.ts:291` copia bytes para um arquivo privado, verifica tamanho e SHA e registra o token em um `WeakMap` privado. `finally` destrói o stream, fecha handles e tenta remover somente os caminhos registrados. Falhas de remoção permanecem registradas para recuperação explícita.
- Uma fixture original em memória executou o módulo exato extraído do Git com Node. Passou: versão excluída e SHA divergente recusados antes de `blobs.read`; leitura dos bytes copiados; token fechado recusado; descarte idempotente; aborto prévio; aborto durante stream bloqueado; ausência de diretórios de snapshot após o descarte. Duas aberturas simultâneas foram aceitas. Isso confirma que o produtor não fornece admissão única para a futura rota.
- A fixture usa bytes pequenos, sem alegar validade de arquivo 3MF. Ela testa a autoridade do snapshot, não uma proposta geométrica completa. Não foram repetidas suítes existentes.
- `organizer.ts:389` importa o leitor de placas e o planejador compartilhados; recebe `VerifiedSource`, valida escolhas e retorna uma proposta de domínio. O adaptador limita leituras. A projeção da proposta retorna chaves, rotações discretas e retângulos, sem caminhos ou texto de transformação. Não abre nem descarta a fonte. O consumidor HTTP ainda precisa possuir o token e descartá-lo em `finally`.
- O digest do plano é um identificador opaco para revisão, sem autorização de acesso, gravação ou impressão. O token privado comprova bytes, sem comprovar fazenda ou papel. Nenhum dos dois substitui a seleção autorizada no store.
- O blob de produção, em `blob-store.ts:182`, retorna tamanho e `createReadStream` do arquivo selecionado pelo SHA. O produtor exige chunks de até 64 KiB. A fixture respeitou esse limite; não executou o adaptador de disco de produção nem uma integração HTTP, que está ausente. O comportamento de chunks do ambiente de produção exige evidência própria.
- O produtor escreve somente o snapshot temporário; a fachada não escreve a origem nem salva resultados. Não há consumidor HTTP que permita verificar o ciclo completo ou os limites de resposta serializada.

## Limitações e recursos

Gortex informou que o worktree não estava associado a uma view. A navegação alternativa usou buscas limitadas e `git show`/`git grep` da cabeça exata. Não houve indexação.

A recuperação histórica RTC de leitura/liberação permaneceu indisponível; nenhuma política foi inferida. Lint, typecheck e build pertencem ao gate nativo. Banco, rede, navegador, integração, hardware e aceitação não foram executados.

O baseline local registrou disco, Git e worktrees. Havia cerca de 199 GiB livres. Nenhum serviço, simulador ou worktree foi criado. A execução removeu seus snapshots temporários. O diretório local de evidência retém somente baseline, cópias de fonte, fixture e log para reproduzir a lacuna; nenhum recurso de outra tarefa foi removido.
