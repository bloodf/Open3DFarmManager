# Revisão do diretório relativo no upload Moonraker

Revisão de fonte e transporte simulado em 2026-12-05. Nenhum defeito bloqueante foi identificado na correção do diretório relativo.

## Revisões e fontes

- HEAD examinado: `f65dbd82c6e8126557e773f09e48963f6605cc07`.
- Correção: `91cde7441ac7e636d382c596e309370a415c96bf`; pai: `00f74788407a4e4532d1f1f9bae823aa397540ea`.
- Blob de produção, `packages/connector/src/moonraker/upload.ts`: `528bce0745dd90b02ead7658e5bcbc9ac4d18d71`.
- Blob de teste, `tests/node/moonraker-upload.test.ts`: `f900e93a867f17333ae1416ae01e86c04f3a6810`.
- Contrato primário aprovado no diagnóstico anterior: [Moonraker, upload HTTP, revisão 73e8d797660c157ba5740820bef4238c5537e731](https://github.com/Arksine/moonraker/blob/73e8d797660c157ba5740820bef4238c5537e731/docs/external_api/file_manager.md#L1051-L1142).
- Conferência adicional: [contrato na revisão 6a4006717457dd2162eace93324608e6878d5dbb](https://github.com/Arksine/moonraker/blob/6a4006717457dd2162eace93324608e6878d5dbb/docs/external_api/file_manager.md#L1051-L1142) e [FileUploadHandler na mesma revisão](https://github.com/Arksine/moonraker/blob/6a4006717457dd2162eace93324608e6878d5dbb/moonraker/components/application.py#L965-L1055). As fontes foram lidas diretamente, sem consultar impressoras.

## Caminho e corpo multipart

O contrato permite diretório no nome somente quando ele já existe. O campo opcional `path`, relativo a `root`, permite criar o diretório ausente. A correção usa esse campo.

O helper substitui CR, LF, aspas e barra invertida por sublinhado antes da validação. Não resolve segmentos com uma normalização de sistema de arquivos. Recusa nome vazio, barra inicial, segmentos vazios, `.`, `..`, controles ASCII e substitutos Unicode isolados antes de abrir o transporte. Portanto, o caminho efetivo aceito não contém travessia nem caminho absoluto POSIX. A separação preserva exatamente os segmentos aceitos.

Para `jobs/part.gcode`, envia um único POST para `/server/files/upload`, com campos `root=gcodes`, `path=jobs`, arquivo com `filename="part.gcode"` e `checksum`. Para `part.gcode`, omite `path`. Não envia `print`, pedido de criação de diretório separado, consulta de estado ou repetição. Redirecionamentos são recusados.

O SHA-256 é calculado sobre os bytes transmitidos, na mesma passagem pelo arquivo. O handler primário registra os mesmos campos e responde 422 quando o checksum diverge.

## Recibo e incerteza

O helper mantém o nome relativo completo para validar `item.path`, sem reduzi-lo ao basename. Só resolve com corpo totalmente transmitido, HTTP 201, JSON UTF-8 limitado a 64 KiB, `root=gcodes`, tamanho exato, `action=create_file` e indicadores de impressão ausentes ou falsos. Exige também Location da mesma origem, sem consulta ou fragmento, com componentes decodificados uma vez e iguais ao caminho completo.

401 e 403 viram `unauthorized`; 413 vira `too-large`; 422 e demais estados recusados viram `offline`. Aborto e prazo de 30 segundos mantêm os motivos existentes. O helper destrói os streams ao terminar e cancela a leitura do recibo. Não repete o pedido.

Aborto anterior ao envio e caminho inválido não enviam pedidos. Falha após envio, recibo truncado e aborto durante o recibo deixam o armazenamento incerto. Uma rejeição não prova ausência do arquivo e não autoriza repetição automática. O retorno continua `Promise<void>`; os motivos não representam certeza de entrega. O chamador Moonraker em `runtime/file-upload.ts` aguarda o helper uma vez. O adaptador Qidi também o chama uma vez, mas admite apenas basename; esta revisão não amplia esse contrato.

## Evidência executada

Com Node `v24.22.2`, `node --test tests/node/moonraker-upload.test.ts` executou somente o arquivo alterado pela correção: 12 testes, 12 aprovados, zero falhas, cancelamentos ou exclusões. Nenhuma asserção foi alterada.

O transporte local captura e interpreta o multipart real do helper. O caso novo verifica ordem e conjunto exatos dos campos, basename, pai relativo, ausência de `print`, bytes `G28\n`, checksum literal, recibo com tamanho 4, caminho completo e Location correspondente. Parte de diretórios vazios e registra `jobs`; o envio seguinte à raiz omite `path`. São dois pedidos explícitos, um por tentativa. O caso Unicode e porcentagem verifica também o nome bruto do multipart.

Os demais casos do mesmo arquivo verificam caminhos malformados sem pedidos, recibos divergentes e malformados, estados de erro, queda após receber bytes, resposta truncada, aborto e prazo. Os contadores confirmam ausência de repetição. O teste de prazo sem consumo usa fetch simulado; os demais usam apenas loopback.

## Limites e pendências

O conjunto de diretórios do mock modela o contrato; não executa Moonraker nem comprova criação real de diretórios, persistência, firmware ou hardware. A evidência de compatibilidade é de fonte e payload. O documento `moonraker-upload-outcomes.md` descreve o corpo anterior sem `path`; este relatório registra o comportamento atual, sem alterar aquele arquivo.

Lint, typecheck e build pertencem ao gate nativo e não foram executados nesta revisão. Integração, banco, segurança final, simuladores, navegador, RTC, e2e e hardware continuam pendentes conforme as restrições do projeto. Não houve alteração de implementação, dependências ou GitHub.

Gortex não forneceu resultado: a primeira consulta encerrou com falha e a consulta limitada seguinte atingiu o limite de cinco segundos sem saída. A navegação usou buscas de texto delimitadas e leitura dos arquivos identificados. Nenhuma indexação foi iniciada.
