# Contrato primário de preço da calculadora

## Resultado e escopo

A referência primária foi inspecionada no commit exato
`bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc`.
Esta qualificação resolve a ausência de fonte registrada em
[next-estimate-integration.md](../roadmap/next-estimate-integration.md), seção
“Evidence pins and navigation”. As decisões de produto daquela página continuam
pendentes: **não há uma fatia de projeção pronta para implementação**.

A matemática da referência exige preço total e massa líquida correspondentes.
Isso não prova que os preços já registrados por uma fazenda tenham essa unidade
ou a moeda necessária. Nenhum valor financeiro, permissão ou política comercial
é definido por este documento.

## Fontes e licença

Todos os links externos abaixo apontam para o mesmo commit imutável:

- [LICENSE](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/LICENSE): MIT, Copyright (c) 2026 bloodf. A licença e o aviso devem acompanhar cópias ou porções substanciais. A qualificação não muda a licença AGPL-3.0-or-later do produto nem remove o aviso MIT existente.
- [engine/match.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/engine/match.ts): `perKg`, `spoolPrice`, `pricePerKg`, `pinnedPrice`, `MIN_WEIGHT_G` e `Slot.costPerKg`.
- [engine/cost.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/engine/cost.ts): modelo legado `calculate` e exemplo `DEFAULT_INPUT`.
- [engine/costs.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/engine/costs.ts): motor com inteiros, `runFractions` e arredondamento por linha.
- [state/store.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/state/store.ts), [state/defaults.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/state/defaults.ts) e [state/derive.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/state/derive.ts): moeda efetiva, configuração inicial e origem do preço.
- [core.py](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/src/orca_print_calculator/core.py): leitura de preço, peso e configuração de moeda do Spoolman; [mock/fixtures.ts](https://github.com/bloodf/orca_print_calculator/blob/6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc/ui/src/mock/fixtures.ts): dados de demonstração.

O produto foi lido na revisão `1e8c496f8c3d8f1c439c8b84e7cdc3bb10e635d4`.
O acesso remoto foi limitado à árvore e aos arquivos de texto selecionados,
fora do repositório do produto, sem instalação, compilação ou execução da referência.
O Gortex não tinha uma view vinculada a este worktree; a navegação local usou
buscas `rg` limitadas, sem reconciliação ou indexação.

## Preço total, massa e custo

Na referência, `perKg(P, W)` calcula `P / W * 1000`. A interpretação dimensional
necessária é `P` em unidades monetárias pelo material de massa líquida `W`, em
gramas. O resultado tem unidade monetária/kg. `W` não é o peso do carretel vazio,
o peso bruto nem a massa restante depois do uso.

O matcher exige preço finito e positivo e peso finito de pelo menos 50 g.
`spoolPrice` usa o preço do carretel com `initialWeight`, ou o peso do filamento
se aquele peso não for utilizável. Sem preço utilizável do carretel,
`pinnedPrice` usa o par preço/peso do próprio filamento. A seleção automática
considera carretéis não arquivados, prioriza o último uso e desempata pelo maior
ID; depois tenta o filamento. O preset Orca já fornece `costPerKg`, sem divisão
por peso. Essas regras da referência não autorizam selecionar carretéis no produto.

Para consumo `g`, o modelo legado calcula `(preçoPorKg / 1000) * g` e divide
pelo número de peças da impressão para obter custo material por peça.
O motor inteiro usa preço por kg em unidades monetárias mínimas e massa em mg:
`preçoPorKgMinor * massaMg / 1000000`, com arredondamento por linha por peça.
Os nomes `Cents` do motor não estabelecem USD; a moeda e seus dígitos vêm da
camada de estado. Custo material não é preço de venda: este também depende dos
demais custos, taxas e regra de formação de preço.

Exemplos dimensionais, sem atribuir moeda a qualquer registro real:

| Dados explícitos                                                                           | Resultado                                                                                |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Preço total 80 U, massa líquida 500 g, consumo 20 g                                        | 160 U/kg; custo material 3,20 U por impressão                                            |
| Mesmos dados, duas peças por impressão                                                     | 1,60 U de material por peça                                                              |
| Restam 100 g daquele carretel                                                              | Continua 160 U/kg; dividir 80 por 100 produziria incorretamente 800 U/kg                 |
| Filamento custa 120 U por 1000 g; carretel sem preço tem massa inicial 500 g; consumo 20 g | Fallback do par do filamento na referência: 120 U/kg e 2,40 U                            |
| Preço zero ou massa 49 g                                                                   | Matcher da referência não produz preço por kg desse par; não significa material gratuito |

## Moeda e exemplos não são dados da fazenda

O `DEFAULT_INPUT` legado contém `130` por kg e 20 g de PLA, com comentário de
um rolo de 1 kg por R$ 130. Só o material resulta em R$ 2,60. Com todos os demais
valores daquele exemplo, custo unitário é aproximadamente R$ 12,9373684211 e
preço de venda R$ 25,8747368421. Esses números são exemplos, não orçamento de
uma fazenda nem valores a preencher automaticamente.

No estado vivo da referência, a moeda segue: orçamento aberto, moeda retornada
pelo Spoolman, configuração salva e, por último, palpite de idioma.
`pt-BR` sugere BRL; alemão EUR; chinês CNY; polonês PLN; demais casos USD.
`defaultSettings` começa com moeda nula quando chamada sem moeda definida.
`core.py` lê `/api/v1/setting/currency`, decodifica o valor JSON e aceita código
de três letras; ausente ou inválido resulta em nulo. Isso não é conversão cambial.
As fixtures usam BRL e pesos de 1000 g; não são contratos de dados da fazenda.

## Rastreio no produto

- O [helper portado](../../apps/farm/app/utils/print-calculator/cost.ts) declara MIT e o mesmo SHA. Preserva a fórmula material do modelo legado. Não contém consulta ao Spoolman nem metadados de moeda por material. O [teste de paridade](../../tests/unit/orca-ports/print-calculator.test.ts) cobre dois casos; não qualifica todo o matcher ou o motor inteiro da referência.
- A [página da calculadora](../../apps/farm/app/pages/tools/print-calculator.vue) inicia `pricePerKg` em `130` e apresenta BRL. Esse campo é entrada manual por kg; não é preço total de um registro do estoque. A constatação não autoriza alterar ou propagar esse exemplo.
- Os formulários de [filamento](../../apps/farm/app/components/spool-library/FilamentFormDialog.vue) e [carretel](../../apps/farm/app/components/spool-library/SpoolFormDialog.vue) têm campo “Preço”, inicialmente vazio. O filamento identifica “Peso líquido padrão (g)” separadamente do peso do carretel vazio; o carretel conserva massa inicial e uso. O rótulo “Preço” não declara total, preço/kg ou moeda.
- O [armazenamento](../../apps/farm/server/storage/postgres-spool-library.ts) conserva `price`, `weight` e `initial_weight` como campos numéricos separados; aceita preço zero. Isso não registra a unidade monetária de cada preço.
- O [cálculo de consumo](../../apps/farm/server/storage/postgres-spool-usage.ts) usa `COALESCE(spool.price, filament.price) / NULLIF(COALESCE(spool.initial_weight, filament.weight), 0) * grams`. As duas escolhas são independentes. No exemplo de fallback acima, o servidor combina 120 U com 500 g e retorna 4,80 U, diferente dos 2,40 U da referência. Não se pode declarar paridade de fallback. Preço ausente ou denominador nulo/zero gera custo desconhecido; preço zero pode gerar custo zero, diferente do matcher.
- O mesmo servidor calcula custos nas leituras e agrega custos conhecidos, contando registros sem preço. A linha de consumo guarda gramas, sem snapshot monetário no tipo [SpoolUsageRecordRow](../../apps/farm/server/storage/spool-features-types.ts). Relatórios recebem a moeda da configuração da fazenda; sem linha de configuração, `readSettings` retorna `USD`. Esse fallback de relatório não prova que os preços foram cadastrados em USD e não autoriza renomeá-los BRL.

## Decisão ainda necessária

O responsável pela fazenda precisa confirmar a unidade e a moeda dos preços
existentes, incluindo se cada preço total corresponde à massa líquida do mesmo
registro. Também precisa definir o tratamento dos registros ambíguos, moeda
ausente ou diferente de BRL, preço zero e fallback entre carretel e filamento.
Não há taxa de câmbio, migração ou correção histórica aprovada nesta qualificação.

Depois disso, o produto ainda precisa de decisão sobre autorização de leitura,
seleção da fazenda e apresentação do valor derivado junto à entrada manual ou
substituindo-a por ação explícita. Até lá, nenhuma projeção, busca de estoque,
escrita de preço ou preenchimento de `130` está autorizada por esta evidência.

Verificação desta entrega: documentação apenas; nenhum teste de código mudou.
Formatação do arquivo e diff são verificações locais. Lint, typecheck e build
pertencem ao gate nativo. Integração, banco de dados, segurança, jornadas,
Playwright e aceitação final continuam adiados pelas regras do projeto.
