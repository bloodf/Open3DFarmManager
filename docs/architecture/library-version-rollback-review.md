# Revisão do rollback ao gravar versões da biblioteca

A correção dos recibos ausentes está correta no escopo revisado. Nenhum defeito introduzido foi encontrado. Uma falha de confirmação do COMMIT continua permitindo resultado incerto, como antes da correção.

## Revisões e escopo

- Head revisado: `f65dbd82c6e8126557e773f09e48963f6605cc07`.
- Correção: `a90266f242bbf385e6dafc886bd3385a735ecc92`. O arquivo `store.ts` nesse commit é idêntico ao do head revisado.
- Controle anterior: `4d0d1ea1825bb8c853962ea094878413dd5ba7a9`, pai da correção. A execução de controle substituiu somente o conteúdo carregado de `store.ts` por essa revisão, mantendo as demais dependências.
- Escopo: `PostgresLibrary.scoped`, `addVersion`, `discardUnused`, propriedade dos arquivos em `blob-store.ts` e limpeza de upload em `routes.ts`. O executor instalado é `postgres` 4.2.0, conforme o lockfile.

## Executor e caminhos de retorno

O executor real de `postgres/src/index.js` aguarda o callback em `scope`. Um retorno normal segue para COMMIT, mesmo quando contém `{ ok: false }`. Uma exceção no callback segue para ROLLBACK e propaga o erro. A conexão é liberada no `finally` de `transaction`.

Em `store.ts`, os três recibos ausentes agora lançam `VersionWriteFailed`: item após INSERT, número da próxima versão e leitura da versão após INSERT. `scoped` converte esse sinal em `storage-unavailable` somente depois que `begin` rejeita. No controle anterior, os três casos executam COMMIT. No caso do recibo final, o executor confirma uma versão e o método devolve falha. No head corrigido, os três executam ROLLBACK e confirmam zero versões.

As recusas por função, modo, Conector não autorizado, item ausente, tamanho divergente e cota ocorrem antes das gravações da biblioteca. Podem encerrar com COMMIT sem criar versão. A mensagem completa de cota em português permanece igual. Erros de confirmação do arquivo, leitura posterior ao INSERT e atualização da sessão provocam ROLLBACK. A expiração entre as duas verificações devolve `unauthorized`. O sinal exato `23514` com `library_version_in_use` preserva `in-use`; outra restrição permanece `storage-unavailable`.

## Arquivos compartilhados e deduplicação

O arquivo do servidor usa o hash como endereço e pode pertencer a várias fazendas. `put` sequencial com os mesmos bytes devolve primeiro `created: true`, depois `created: false`, sem duplicar o arquivo. Esse indicador sozinho não comprova propriedade exclusiva.

`addVersion` não remove arquivos. A limpeza do upload chama `discardUnused` somente quando criou bytes que não serão mantidos. Esse método adquire o bloqueio da fazenda e o bloqueio global do hash antes de procurar referências. Para servidor, consulta qualquer fazenda; para Conector, limita fazenda, hash e agente. Uma referência ativa impede o descarte. Sem referência, o callback pode remover o arquivo. Um erro de bloqueio impede o callback; a rota captura a falha e deixa o arquivo para retenção.

A execução confirmou deduplicação no servidor sem INSERT de blob, restauração com `deduplicated: false`, uso de cópia em Conector aprovado com `orphanedServerCopy: true` e recusa de usar cópia de Conector revogado. A leitura da rota confirma que a cópia redundante passa pela mesma limpeza protegida. O comportamento completo da rota não foi executado.

## Evidência executável

Foi criado um único arquivo externo de reprodução, sem alterar implementação ou asserções existentes. Ele importa o store e o BlobStore reais. Um hook substitui apenas o pool do driver por um executor determinístico de consultas; o construtor SQL e o executor de transações continuam reais. O executor registra SQL e conta versões pendentes e confirmadas. O BlobStore usa arquivos locais pertencentes à reprodução.

Cada execução de `node --test "$ORQ_TMP/review.mjs"` carregou exatamente esse arquivo, com 24 cenários e resultado de um arquivo aprovado. O controle usou `REVIEW_PRIOR="$ORQ_TMP/prior-store.ts"` com o mesmo comando. Os registros preservam SQL, resultados e contagens. O harness tem SHA-256 `141cd34df583fdcdc5867e099f6be6aafa2fcb4b504b347e5435f430bf54e132`.

Os cenários incluem os três recibos ausentes, sucesso, confirmação do arquivo, leitura após INSERT, atualização da sessão, expiração, recusas de domínio, mensagem de cota, classificação de restrições, deduplicação, restauração, Conector aprovado ou revogado, preservação de referência global, descarte sem referência, bloqueio indisponível e confirmação de COMMIT perdida. O sucesso confirma uma versão e preserva o recibo e os indicadores esperados.

## Limitação preexistente e verificações pendentes

O cenário de confirmação perdida aplica o COMMIT no executor simulado e rejeita sua resposta. Nas duas revisões, `addVersion` devolve `storage-unavailable` com uma versão confirmada. Portanto, a garantia é rollback dos erros anteriores ao COMMIT, não ausência absoluta de versão diante de qualquer falha. A correção não introduz esse comportamento e não implementa reconciliação ou idempotência após resultado incerto.

A reprodução não comprova isolamento do PostgreSQL, eficácia real dos advisory locks, restrições do esquema, falhas de rede ou concorrência entre processos. A duplicação física simultânea e a limpeza completa da rota foram avaliadas somente por leitura. Nenhuma garantia nova sobre esses casos é atribuída a esta revisão.

Gortex não forneceu navegação utilizável nesta execução; a consulta inicial expirou. A revisão usou buscas `rg` e leituras limitadas, sem criar índice. Nenhum teste existente foi repetido. Não houve PostgreSQL, serviços, simuladores, hardware, navegador ou alterações no GitHub. Formatação do documento e `git diff --check` são as verificações locais; lint, typecheck e build pertencem ao gate nativo. Integração, segurança integrada e aceitação final permanecem pendentes conforme a política do projeto.
