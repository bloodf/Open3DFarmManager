# Revisão da autorização de leitura expandida de carretéis

## Resultado e escopo

Revisão do commit `bb3557127c06ac4e6650c7e4d2e01321dfad7135`, presente em
`13aa68405dcd6999e84aa44066c04f202be8112d`. Nenhum desvio concreto do teto
operator/admin/owner foi reproduzido no método atual. A conclusão cobre a
fundação inativa, não a ativação do transporte nem a execução real do PostgreSQL.
O caminho legado continua permitindo viewer.

O diff adiciona `authorizeExpandedSpoolRead`, seu resultado separado e a seleção
do conjunto de papéis na rotina compartilhada. Não altera os contratos RTC v1/v2.
Nenhuma implementação foi alterada nesta revisão.

## Origem da autoridade e alcance dos chamadores

- [O bootstrap](../../apps/farm/server/services/signalling-runtime-bootstrap.ts)
  constrói o leitor PostgreSQL e o entrega ao runtime.
  [A fronteira WebSocket](../../apps/farm/server/services/signalling-websocket-boundary.ts)
  extrai a referência interna da sessão do cookie selado. O
  [runtime](../../apps/farm/server/services/signalling-runtime.ts) usa essa referência,
  não uma sessão escolhida pelo frame, ao formar o escopo de `browser.begin`.
  Farm, agente e chave recebidos são seletores sujeitos à autorização.
- [O coordenador](../../apps/farm/server/services/signalling-coordinator.ts) chama
  `SignallingAuthoritySource.read`. O leitor usa `authorize`, que mantém viewer.
  A busca de referências ao método expandido encontrou somente sua definição,
  testes e documentação. Não há chamador de produção que conceda dados expandidos.
- [O método expandido](../../apps/farm/server/storage/postgres-signalling-authorization.ts)
  recebe um escopo estrito. Campos extras como `role`, `acknowledged` ou
  `permission` não constituem autoridade. O papel vem de `farm.memberships`,
  filtrado pela farm solicitada e pela conta da sessão validada.
- [O resultado separado](../../apps/farm/server/utils/spool-read-authorization.ts)
  contém escopo, autoridade e observação de tempo. É um resultado interno,
  sem assinatura de transporte. O método não autentica um cookie por conta própria
  e não pode receber referências de sessão arbitrárias de um futuro chamador HTTP.
  Os papéis RTC `browser` e `connector` identificam pares, não papéis de membros.

## Verificações da decisão atual

| Contexto               | Evidência e limite                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sessão e relógio       | `authorizeScope` executa em `sql.begin`. A função de [0017](../../infra/db/migrations/0017_signalling_authorization.up.sql) usa relógio do banco, bloqueia conta em SHARE e sessão em UPDATE e confere o vínculo entre ambas. `evaluateSession` recusa conta ausente/desabilitada, versão divergente, sessão revogada e prazos absoluto/ocioso. A segunda observação recusa regressão e expiração após espera.      |
| Papéis e revogação     | A linha de membro fica em SHARE. Somente as strings exatas owner/admin/operator passam no modo expandido. Viewer, papel desconhecido, caixa divergente, null e ausência não passam. Membro ausente ou revogado também não passa.                                                                                                                                                                                    |
| Chave e Connector      | A chave exige farm, conta e keyId correspondentes, aprovação, ausência de revogação e thumbprint válido. Enrollment aprovado deve pertencer à farm. Credencial exige farm, fingerprint, thumbprint, issuer, audience e validade temporal. Revogações de agente, raiz e credencial selecionada são verificadas.                                                                                                      |
| Atribuições            | A leitura considera o conjunto ativo completo, com limite de 17 para recusar mais de 16, e recusa conjunto vazio, linha inválida, farm/agente divergentes e câmera fora do conjunto. O digest vincula as referências. O bloqueio de enrollment corresponde ao UPDATE usado pelo [escritor de atribuições](../../apps/farm/server/storage/postgres-printer-ownership.ts), inclusive para inserção em conjunto vazio. |
| Resultado e divulgação | Sucesso só retorna após `begin` concluir. `validUntil` é o menor prazo entre sessão absoluta, sessão ociosa e credencial. Entrada inválida, recusa contextual e falha de armazenamento retornam exatamente `{ ok: false, reason: 'denied' }`, sem chave, conta, farm, digest ou motivo que diferencie existência estrangeira. Isso não demonstra indistinguibilidade de tempo.                                      |

A expiração observada pode persistir mesmo quando a autorização é negada, pois
a recusa normal retorna da transação em vez de lançar uma exceção. Depois do
commit, revogação e substituição de contexto exigem nova autorização. Um objeto
já retornado não se invalida sozinho.

## Testes e contraprova barata

[O arquivo existente](../../tests/unit/spool-read-authorization.test.ts) foi lido,
sem reexecutar seus testes inalterados. Ele compara o sucesso completo, usa chaves
criptográficas reais e o cálculo real de digest e cobre os três papéis admitidos,
viewer/desconhecido/caixa divergente, revogações, conta desabilitada, sessão,
contextos incorretos, limites de expiração e falha de armazenamento.

Seu SQL é simulado. O indicador `committed` registra que o callback retornou;
não prova commit durável, persistência da expiração, isolamento ou contenção.
O mock de membro confere farm, mas não conta; o de chave confere keyId, mas não
farm/conta; credenciais e atribuições retornam linhas fixas. Assim, os casos de
contexto errado não detectariam a remoção de todos esses predicados SQL.
Os testes existentes também não exercitam null/ausência de papel, conjunto acima
do limite, sucessores ou falha no commit. Esses são limites de cobertura,
não contraprovas de falha na implementação.

Uma sonda temporária, executada por caminho exato com `node --test`, chamou o
método real usando o fixture SQL adaptado. Os seis testes passaram:

1. Papéis null, ausente, objeto, array, vazio e caixa divergente recusam sem contexto.
2. Escopos null, ausente, incompleto, chave null e permissão extra recusam sem consultas.
3. Uma linha de atribuição de outra farm, mesmo devolvida pelo mock, é recusada.
4. Exceção simulada na conclusão de `begin` não deixa escapar sucesso.
5. Revogar o membro depois de um sucesso faz a próxima chamada recusar.
6. Rebaixar operator para viewer preserva a autoridade legada e remove a permissão expandida na próxima chamada.

O último caso reproduz uma contraprova concreta à futura reutilização de pins
legados como prova de permissão expandida. Autorize como operator, guarde o
resultado, mude o papel atual para viewer e autorize novamente. `authorize`
retorna a mesma autoridade legada; `authorizeExpandedSpoolRead` retorna denied.
O objeto de sucesso anterior continua sendo um objeto de sucesso. Isso é
compatível com a fundação atual inativa, mas impede tratar seu prazo ou a
revalidação legada como garantia de papel continuamente atual.

## Limites para ativação

[Os bindings RTC](../../packages/farm-protocol/src/rtc-session-binding.ts) são
estritos. V1 e v2 não transportam `permission` nem papel de membro; v2 acrescenta
digest/contagem de atribuições e câmera opcional. O diff revisado não os modifica.
Acrescentar o resultado interno a esses objetos seria uma alteração incompatível.
A revalidação legada usa `read` e não detecta o rebaixamento operator para viewer
como perda de leitura legada, conforme a sonda acima.

[O contrato de leitura](../../packages/farm-protocol/src/spool-inventory-read.ts)
valida objetos e compara linhas para revisão. Parse bem-sucedido, igualdade de
linha e ACK do navegador não concedem permissão. A
[sessão de leitura do Connector](../../packages/connector/src/webrtc/readonly-session.ts)
continua aceitando status na direção prevista e recusando mensagens arbitrárias;
não existe dispatch expandido ativado.

A ativação exige prova verificável pelo Connector da permissão atual para a sessão
e contexto exatos, com farm, conta, chave, credencial, conjunto de atribuições,
origem, audiência e prazo correspondentes. Precisa tratar rebaixamento, revogação,
expiração e troca de contexto, além de vincular a atribuição e o serviço local de
cada leitura. O sucesso interno atual e a conexão RTC legada não substituem essa
prova. O contrato/protocolo dessa prova permanece pendente de revisão.

Nenhum teste de PostgreSQL, integração, navegador, e2e, aceitação ou hardware foi
executado. A sonda usa SQL simulado e não comprova concorrência real. Lint,
typecheck e build pertencem ao gate nativo. A formatação deste documento e
`git diff --check` foram verificados separadamente. O índice Gortex existente
estava desatualizado e a consulta limitada do símbolo expirou; a revisão usou
buscas textuais limitadas, sem indexação ou mudança de serviços.
