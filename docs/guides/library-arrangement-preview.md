# Consultar a prévia de organização da biblioteca

A prévia organiza os retângulos ocupados pelos objetos de uma placa de um arquivo 3MF da biblioteca. É somente leitura: o arquivo original permanece original, nenhuma versão é criada e nenhum comando de impressão é enviado. Ela não verifica malhas, colisões reais nem a viabilidade da impressão.

## Usar a tela

1. Entre na aplicação e abra a biblioteca da farm à qual sua conta pertence.
2. No item 3MF listado, selecione **Prévia de organização**. A tela usa a versão mais recente exibida nesse item.
3. Escolha **Placa**, informe **Espaçamento entre objetos (mm)** entre 0 e 20 e, se desejar, marque **Permitir girar objetos em 90°**. O espaçamento aceita vírgula ou ponto e até duas casas decimais na tela.
4. Selecione **Gerar prévia**. Durante **Gerando prévia…**, os campos ficam desabilitados.
5. Compare o contorno tracejado da posição atual com o preenchimento da posição proposta. A tabela **Posições na prévia simplificada** apresenta **Objeto**, **Posição atual**, **Posição proposta** e **Giro**. Use **Fechar prévia** para encerrar.

O resumo informa placa, área de impressão, espaçamento usado e quantidade de objetos. Alterar escolhas, farm, versão ou SHA limpa a proposta e cancela a solicitação anterior; respostas antigas são ignoradas. Se a versão mudar ou sair da lista, a prévia fecha. Não há repetição automática; após corrigir uma recusa, gere outra prévia explicitamente.

A tela recusa G-code, arquivos guardados no Connector, versões excluídas ou em purga e versões sem SHA ou quantidade válida de placas. Ter um botão para um 3MF não garante que seu conteúdo seja suportado.

## Chamar a API atual

`POST /api/farms/{farmId}/library/versions/{versionId}/organize-preview`

Os dois identificadores são UUIDs. A rota exige sessão válida no cookie selado e restrito ao host, além de associação ativa à farm; não exige papel de proprietário para esta leitura. Chaves de API e tokens Bearer não substituem a sessão nesta rota. A seleção revalida sessão e associação e limita item e versão à mesma farm.

Envie `Origin` HTTPS exatamente igual à origem configurada da aplicação, `Content-Type: application/json` e nenhum cabeçalho `Content-Encoding`. Origem ausente ou diferente é recusada, mesmo sendo uma operação de leitura.

O corpo aceita **somente** estes campos obrigatórios, sem propriedades extras:

| Campo                  | Tipo e significado                                                          |
| ---------------------- | --------------------------------------------------------------------------- |
| `sha256`               | String de 64 caracteres hexadecimais minúsculos; SHA da versão selecionada. |
| `choices.plate`        | Inteiro de 1 a 256; a placa precisa existir no arquivo.                     |
| `choices.spacingMm`    | Número finito de 0 a 20, em milímetros.                                     |
| `choices.quarterTurns` | Booleano: permite ou impede giros em múltiplos de 90°.                      |

Exemplo sintético de requisição, feito na sessão da aplicação:

```http
POST /api/farms/11111111-1111-4111-8111-111111111111/library/versions/22222222-2222-4222-8222-222222222222/organize-preview
Content-Type: application/json

{"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","choices":{"plate":1,"spacingMm":4,"quarterTurns":true}}
```

Use o `sha256` retornado pela biblioteca para aquela versão, não o digest de uma proposta. O servidor seleciona uma versão viva 3MF armazenada no servidor, compara o SHA esperado ao registrado e verifica tamanho e SHA dos bytes antes de planejar. Uma proposta anterior não torna outra versão atual nem concede acesso pelo conhecimento de um SHA.

## Interpretar o sucesso

HTTP 200 retorna `{ "ok": true, "proposal": { ... } }`. Os campos de `proposal` são:

| Campo                                 | Significado                                                                                                                                                       |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planDigest`                          | SHA-256 hexadecimal minúsculo do plano canônico privado; identificador opaco para revisão.                                                                        |
| `plate`, `plateCount`                 | Número da placa selecionada, começando em 1, e total de placas.                                                                                                   |
| `bedMm`                               | Retângulo imprimível no referencial da placa.                                                                                                                     |
| `effectiveSpacingMm`                  | Espaçamento efetivo em milímetros; pode superar o solicitado pela folga exigida no arquivo.                                                                       |
| `items`                               | Todos os objetos da placa, na ordem de `<build>`.                                                                                                                 |
| `items[].key`                         | `{ buildIndex, objectId, occurrence, name }`: índice em `<build>` começando em 0, ID do objeto, ocorrência desse ID começando em 0 na ordem de construção e nome. |
| `items[].quarterTurns`                | Inteiro `0`, `1`, `2` ou `3`: respectivamente 0°, 90°, 180° ou 270° no sentido anti-horário, visto de +Z. Não é o booleano da entrada.                            |
| `items[].beforeMm`, `items[].afterMm` | Limites XY atuais e propostos no mesmo referencial de `bedMm`.                                                                                                    |

Cada retângulo contém exatamente `minX`, `minY`, `maxX` e `maxY`, todos números em milímetros. X cresce para a direita e Y para cima na placa; a tela inverte Y apenas para desenhar. A API não retorna matriz de transformação, XML, bytes ou caminhos internos.

O `planDigest` não autoriza salvar, aplicar ou imprimir. A escrita do resultado, o inspetor de malha e a análise de face selecionada não são entregues por este fluxo. Não há operação de salvar descrita neste guia.

## Limites e recusas

O fluxo usa o perfil limitado `organizer-apply-v1`, o leitor `plate-model-v1` e o posicionamento `bbox-quarter-v1`: uma placa por chamada, modelos em milímetros, área imprimível retangular, até 64 objetos na placa e giros discretos. Não cria cópias, não preenche a placa e não retorna sucesso parcial. Recursos 3MF fora do perfil são recusados.

O original deve ter tamanho positivo de até 512 MiB. O corpo JSON tem limite de 1 KiB e a resposta de sucesso, 64 KiB. Há uma prévia por processo de servidor, além do limite por sessão. A busca também tem orçamento finito; cancelamento não promete interrupção imediata do posicionamento síncrono. O cliente usa timeout de 60 segundos, sem repetição automática.

As recusas HTTP trazem uma mensagem em pt-BR; o envelope interno `{ ok: false, code, reason }` não é retornado diretamente por esta rota.

| HTTP                  | Como agir                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 / 405 / 413 / 415 | Confira campos, método POST, limite do corpo, JSON e ausência de compressão.                                                                                                                             |
| 401                   | Entre novamente para renovar a sessão.                                                                                                                                                                   |
| 403                   | Confira a origem da solicitação.                                                                                                                                                                         |
| 404                   | Atualize a biblioteca: farm inacessível ou versão ausente/excluída não ficam disponíveis por esta leitura.                                                                                               |
| 408                   | A operação foi cancelada ou o envio expirou; gere outra prévia quando desejar.                                                                                                                           |
| 409                   | O original mudou ou não confere com a versão revisada; atualize a versão e seu SHA.                                                                                                                      |
| 422                   | Leia a mensagem: perfil não suportado, placa inválida/vazia, folga desconhecida, objetos que não cabem, nenhuma mudança ou limite de busca atingido. Ajuste as escolhas apenas quando o motivo permitir. |
| 429                   | Aguarde a prévia em andamento ou o limite de tentativas antes de tentar novamente.                                                                                                                       |
| 503                   | Biblioteca, autenticação ou armazenamento indisponível; tente mais tarde.                                                                                                                                |

## Referências e atribuição

O [contrato de domínio](../../packages/shared/src/print-file/3mf-arrange.ts) define a proposta; a [rota integrada](../../apps/farm/server/utils/library/organizer-preview-route.ts) define o corpo HTTP atual. Desenhos de APIs futuras não ampliam este contrato.

Os componentes de organização reutilizados preservam os avisos públicos de origem e licença em [third_party/orca-ports](../../third_party/orca-ports/), incluindo a atribuição a Heitor Ramon, `bloodf/orca_organizer`, e GPL-3.0-or-later. O projeto mantém sua licença AGPL-3.0-or-later e o aviso MIT anterior.
