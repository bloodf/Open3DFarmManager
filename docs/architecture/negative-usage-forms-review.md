# Revisão da recusa de consumo negativo em 3MF

A revisão não encontrou falha bloqueante nos casos executados de `used_g` e `used_m`. A recusa estrita antecede a extração para a biblioteca, enquanto a leitura padrão mantém a gramática original. Esta conclusão cobre os exemplos abaixo, não todos os números ou documentos malformados.

## Versões e arquivos comparados

- Integração inspecionada: `01daa872137f33dada8f442f4709d7378bf87e92`.
- Implementação concluída: `c68d12dcb33f675cd8f4685872f074d54aa1c14c`.
- Fronteira estrita original: `7133217813e9937be67d486b5040f62db56cc77c`.
- `packages/shared/src/print-file/3mf-meta.ts`: blob original `57c9f7ff1f382092b7acd0d9f076debfb8b40092`; blob concluído e na integração `41cf16e1ac2afad1964b0a903946ee8165a8de08`.
- `tests/unit/library-ingest-boundaries.test.ts`: blob original `e70c25b64748c77e78ab9bcaa4c57a2d8c807c44`; blob concluído e na integração `800075d2f0df3d2610908ea27406f81cf10752d7`.

Os dois arquivos da implementação não mudaram entre o commit concluído e a integração. Ao remover somente o novo import e o bloco de testes acrescentado, o teste de ingestão atual reproduz o arquivo original byte a byte. Nenhuma asserção original foi removida ou enfraquecida. `tests/unit/print-3mf-metadata-boundaries.test.ts` mantém o blob `fb52eed732286abbd660c73dcd59c95adc73325f` da fronteira original. A ingestão mantém o blob `8047b1f6c53bf5eb828f6f6cf93d465157c73ee6`.

## Evidência executada

Uma sonda própria reutilizou o construtor de ZIP mínimo do teste original. Cada arquivo continha modelo, configuração de material PLA e uma placa. Os bytes passaram pela função real `ingest('3mf', source)`, sem substituir o leitor ZIP, o leitor de metadados ou a validação de esquema. A sonda também executou o leitor original com recusa estrita e comparou a leitura padrão original com a atual.

| Valores em cada um dos dois campos                                                   | Resultado atual                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `-.25`, `-2e2`, `  -3E+2  `, `-.25e-2`                                               | Recusa com a mensagem de metadados inválidos            |
| `-2e-9999`, `-0.0002e-9999`                                                          | Recusa antes de a conversão perder a magnitude negativa |
| `&#45;&#46;25`, `&#x2D;2e&#43;2`, `&#32;-2&#32;`                                     | Recusa após a decodificação de entidades existente      |
| `-2e9999`, `2e9999`                                                                  | Recusa de resultado numérico não finito                 |
| `0`, `-0`                                                                            | Aceitação; gramas preservam zero                        |
| `not a number`, `-PLA`, `NaN`, `Infinity`, `-Infinity`, `0x10`, `-0e-9999`, `-.0e+3` | Aceitação sem inventar consumo                          |
| `.25`, `+2`, `2e2`, `2.`                                                             | Aceitação sem ampliar a extração decimal original       |
| `2.5`, `2.5`, `&#50;&#46;5`                                                          | Extração decimal existente preservada                   |

Resultado: 22 recusas e 34 controles aceitos. Todas as 56 leituras padrão atuais coincidiram integralmente com as originais. A fronteira estrita original já recusava os dois casos de `&#32;-2&#32;`; aceitava os outros 20 casos agora recusados. Cada arquivo também continha nomes e dados negativos não relacionados, que não causaram recusa nos controles. A sonda verificou `filamentGrams` quando aplicável. `used_m` não ganha conversão para gramas nem significado de reserva de estoque.

## Mecanismo e limites

`validateLibraryUsage` examina o sinal e os dígitos da mantissa antes da conversão. Assim, valores negativos não nulos que virariam `-0` não passam como consumo desconhecido ou zero. A função só atua quando `rejectNegativeUsage` está ativo. O helper `number()` e o padrão decimal de extração permanecem idênticos ao original.

Há um detalhe de escopo: o commit também valida `weight` da placa e recusa overflow positivo reconhecido pela gramática numérica. Isso consta do diff e dos novos testes existentes. A sonda desta revisão cobriu somente `used_g` e `used_m`; não atribui evidência dinâmica própria a `weight`.

O diff não introduz parser ZIP ou XML, dependência, busca genérica por nomes de campos ou nova regra de autoridade. A expressão regular recebe atributos limitados pelo leitor existente a 16 KiB, dentro da configuração limitada a 8 MiB. Não houve medição de desempenho nem prova exaustiva de complexidade. A recusa continua limitada às estruturas e entidades reconhecidas pelo leitor existente. Campos fora dessas estruturas e formas numéricas não reconhecidas não recebem garantia de recusa.

Em `apps/farm/server/utils/library/routes.ts`, a chamada de ingestão precede `runtime.store.addVersion`. Um resultado `ok: false` lança erro 422 antes dessa chamada. A sonda provou o resultado da ingestão; a ausência de persistência foi verificada por leitura do fluxo, sem executar rota ou banco. O armazenamento temporário de bytes pode anteceder a ingestão.

## Verificação e pendências

A revisão executou somente a sonda própria, a comparação dos blobs e asserções originais, a formatação deste documento e `git diff --check`. Não repetiu o arquivo de testes existente. A execução usou o Node instalado e o Zod já instalado no projeto, por resolução temporária, sem instalação. Gortex retornou `context deadline exceeded`; a navegação usou Git e buscas textuais limitadas.

Lint, typecheck e build pertencem ao gate nativo e não foram executados aqui. Integração, banco, segurança, navegador, jornadas e aceitação continuam pendentes conforme a regra do projeto. Não houve serviço, simulador ou comando de hardware. Esta revisão não altera autorização de publicação, execução ou reserva de material.
