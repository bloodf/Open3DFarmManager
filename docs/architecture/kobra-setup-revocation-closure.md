# Verificação da revogação durante a conexão Kobra

## Resultado e revisões exatas

O contraexemplo de leitura descrito em [kobra-file-read-review.md](kobra-file-read-review.md) está fechado nas fronteiras de envio verificadas. A conexão real do adaptador foi executada com HTTP, MQTT e TLS substituídos por transportes em memória. Nenhuma impressora foi contatada.

- Revisão examinada: `4adb365dc45640855bc5e8da3e78db1310fcd5bf`.
- Correção examinada: `83dfd7fc48d3b1c7150474045aed9273631ceaa1`.
- Alteração original: `6662a193ba688a87a212bb6115912af3ecb2edaf`.
- Base da revisão original: `4d0d1ea1825bb8c853962ea094878413dd5ba7a9`.
- Documento original: `ddfcddf13a5f1956b4e29339c32b1582de764b03`.

O achado original era uma prova pelo código. Sua tentativa dinâmica falhou ao carregar `zod`. Esta verificação executou o código corrigido, sem executar a versão antiga. Portanto, comprova dinamicamente o bloqueio atual, sem alegar reprodução dinâmica da falha antiga.

## Autoridade e fronteiras de envio

[`createFileTargets`](../../packages/connector/src/runtime/file-targets.ts) obtém o vínculo por `bindingFor(assignmentId)` e exige a mesma chave controlada e atribuição. O destino Kobra oferece somente listagem. [`readKobraXPrinterBinding`](../../packages/connector/src/control/printer-binding.ts) depende do vínculo ativo. Um objeto de configuração retido não concede autoridade independente.

[`listKobraXFiles`](../../packages/connector/src/kobra-x/file-list.ts) exige o mesmo objeto local por referência, autorização atual e sinal do chamador ativo. Verifica antes e depois da leitura do certificado e passa endereço, pin e identidade esperada do vínculo local. A identidade retornada também precisa coincidir. Não houve ampliação de capacidade.

A função passa `beforeSetupSend` e um sinal composto com um controlador próprio. Quando a verificação encontra revogação, aborta esse controlador. [`discovery.ts`](../../packages/connector/src/kobra-x/discovery.ts) consulta sinal e guarda imediatamente antes de cada `fetch`, inclusive `GET /info` e `POST /ctrl`. Depois da resposta de `/info`, a recuperação de credenciais precisa passar novamente pela guarda.

[`connectKobraX`](../../packages/connector/src/kobra-x/index.ts) consulta a guarda antes de `client.connect`, na criação do socket TLS, antes da assinatura MQTT e em cada chamada de `query`. A sequência contém `info`, `status`, `print`, `tempature`, `multiColorBox` e `extfilbox`. Pinning, identidade esperada e `reconnectMs: 0` permanecem. A inspeção do socket TLS foi pelo código; o probe não abriu sockets.

O adaptador encerra o transporte adquirido em falhas de preparação, invalida callbacks tardios com `setupStopped`, liquida a promessa pendente e remove timer e listener de abort no `finally`. O encerramento é idempotente. A listagem aborta seu controlador próprio no `finally` e fecha a sessão retornada. Não existe assinatura de eventos de revogação para descartar: a correção usa consultas síncronas nas fronteiras, não uma notificação contínua.

## Prova dinâmica independente

Um probe temporário derivou somente os transportes sintéticos do teste da correção e criou casos próprios. Importou `listKobraXFiles` e o adaptador real, sem substituir a conexão por uma função pronta. Executou apenas seu arquivo explícito, com Vitest 5.1.2 e um worker. Resultado final: **1 arquivo, 20 casos aprovados**.

- Dois casos pausaram a resposta de `/info`, revogaram separadamente vínculo e capacidade, mantiveram o sinal do chamador ativo e retomaram a resposta. Restou apenas o GET inicial, sem POST, cliente MQTT ou transporte adquirido para encerrar.
- Dois casos revogaram antes da assinatura MQTT. Doze casos revogaram antes de cada uma das seis consultas, para ambas as formas de revogação. Nenhuma assinatura ou publicação posterior à fronteira revogada ocorreu; cada cliente adquirido recebeu exatamente um `endAsync(true)`. Callbacks tardios também não enviaram operações.
- Dois casos revogaram ao retornar a resposta de credenciais. Não houve conexão MQTT, assinatura ou publicação posterior; o cliente criado foi encerrado uma vez.
- Um caso autorizado preservou GET, POST, assinatura, as seis consultas, `listLocal`, resultado vazio confirmado e um encerramento. Um caso abortou a preparação pendente e verificou bloqueio de callbacks tardios.

Para cada listener de abort da preparação adquirido nesses casos, o probe verificou remoção exatamente uma vez no mesmo sinal com a mesma função, sinal próprio abortado e sinal distinto do chamador. No sucesso, verificou também a remoção separada do listener da requisição de arquivos. A primeira execução teve 19 aprovações e uma falha do probe: contava ambos os listeners como se fossem um. A correção identificou cada listener; nenhuma asserção sobre autorização ou transporte foi removida.

## Limites e verificações

Revogação isolada não aborta imediatamente uma resposta HTTP ou conexão MQTT já pendente. O bloqueio ocorre na próxima fronteira consultada; o timeout HTTP de 2,5 segundos e o timeout de preparação MQTT de 4 segundos limitam esperas normais. Uma leitura já enviada não pode ser desfeita. Falha real de `endAsync` continua sendo risco de encerramento; o transporte sintético confirma a chamada, não a liberação física de sockets.

O probe simulou vínculo indisponível pelo leitor real exportado, sem executar o fluxo externo de retirada; capacidade foi uma função mutável. A seleção do destino, a retirada real do vínculo, pinning e remoção do timer foram inspecionados no código, sem prova dinâmica adicional. O mock MQTT não executa sua fábrica de socket TLS. Estes resultados não qualificam firmware, rede ou hardware.

Gortex recusou navegação porque a worktree não tinha uma view vinculada. Foram usadas buscas `rg` e leituras limitadas, sem indexação ou alteração do daemon. Dependências existentes foram reutilizadas sem instalação. Não foram repetidos testes existentes. Formatação do documento e `git diff --check` foram executados. Lint, typecheck e build pertencem ao gate nativo. Integração, banco, segurança de integração, navegador, e2e e aceitação final permanecem pendentes conforme a política do projeto. Não houve serviço, simulador, comando físico, retry, alteração de implementação ou operação no GitHub.
