# Revisão da leitura de malha 3MF

## Escopo e revisões

Revisão independente do checkout `914d26de568a6bca86f4e862418ef4173f54b1a6`, contra o contrato no commit `f65c738016b65672011429e02d37c842d44386b6`. O documento de contrato no checkout é idêntico ao dessa revisão, com SHA-256 `db0dff18f04423a738346fa76105324a3a42b1e3f938bc03cfae54a2f464cce2`.

O último commit que altera o leitor de malha é `634f1fe0579151f43568b3a2d45248b67d5805ba`; o da fachada é `0dd3dc5e02178518dd088d3ce818e57c10d4a5cd`. Foram inspecionados `3mf-mesh-read-model.ts`, `3mf-plate-model.ts`, `organizer-mesh.ts` e as operações de registro, leitura, rehash e descarte de `organizer-source.ts`. Nenhuma implementação foi alterada.

## Resultado

Não foi encontrado defeito reproduzível neste escopo. Não há achado com severidade atribuída. Isso não constitui aprovação de integração, publicação ou de funcionalidades posteriores.

## Parser e identidade

`readLibraryMeshModel` chama `readPlateMeshModel`, que usa `readCore` e o mesmo parser estrito do leitor de limites. O modo de malha retém os índices validados no evento `triangle`; não há segundo parser XML. A expansão conserva a identidade do alvo e o índice original do componente. A validação de referências inclui recursos não usados.

`placeItems` calcula `buildIndex` e a ocorrência do objeto na ordem completa, antes da seleção de placa. A chave de geometria usa parte canônica e objeto, separados por NUL; o discriminador direto não inventa um índice de componente. A inspeção confirma que IDs iguais em partes distintas não se confundem. O probe próprio exercitou repetições na mesma parte; a distinção entre partes foi verificada no código, sem executar novamente os testes existentes.

## Cálculos independentes e execução

As fixtures são XML e JSON originais, empacotados com a biblioteca padrão do Python. O probe chama as funções reais com Node 24 e `--experimental-transform-types`, sem mocks, instalação ou runner de suíte. A execução final terminou com código zero. As expectativas abaixo foram escritas como literais, sem usar funções de transformação da implementação.

O triângulo local tem vértices `(0,0,0), (2,0,0), (0,3,0)` e índices `[0,1,2]`. Todas as matrizes abaixo têm ordem por linhas. A placa selecionada tem origem `(0,0)`.

| Caso              | Cálculo e resultado observado                                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Direto            | Build, componente, mundo e placa são a identidade `[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]`. Posições locais e de placa coincidem.                                                                                                                                                |
| Componente        | `C=[1,0,0,4, 0,1,0,0, 0,0,1,0, 0,0,0,1]`; `B=[0,-1,0,20, 1,0,0,10, 0,0,1,0, 0,0,0,1]`. Logo `B·C=[0,-1,0,20, 1,0,0,14, 0,0,1,0, 0,0,0,1]`, com vértices `(20,14,0), (20,16,0), (17,14,0)`, confirmados por asserção.                                                           |
| Repetições        | Dois componentes iguais em cada um de dois builds produzem quatro instâncias e uma geometria. As tuplas `(buildIndex, occurrence, componentIndex, geometryIndex)` são `(0,0,0,0), (0,0,1,0), (1,1,0,0), (1,1,1,0)`. O segundo build desloca os três valores x para `40,40,37`. |
| Reflexão e escala | `B=[-1,0,0,10, 0,2,0,0, 0,0,1,0, 0,0,0,1]` produz `(10,0,0), (8,0,0), (10,6,0)`, com os mesmos índices. O produto vetorial literal é `(0,0,-12)`, normal unitária `(0,0,-1)`. O leitor não publica normais; a orientação decorre dos vértices publicados.                      |
| Colapso           | Anular a escala x produz triângulo sem área e recusa `degenerate-geometry`, sem malha parcial.                                                                                                                                                                                 |

No código, `plateMatrix` subtrai a origem apenas dos termos de translação x e y. A origem não nula e a seleção entre placas não foram executadas no probe próprio.

## Orçamentos e cancelamento

A inspeção confirmou cobrança antes de armazenar índices e vértices, cobrança de expansão antes dos pares de instância/matriz e planejamento do payload antes das cópias de saída. O teto de saída mede bytes lógicos, não o pico real do heap. Estruturas de planejamento e armazenamento do parser também são limitadas pelos tetos de entrada e expansão.

O probe confirmou `limit-exceeded` com três ocorrências permitidas para quatro instâncias, três triângulos expandidos permitidos para quatro, dois vértices analisados permitidos para três e um byte lógico de saída. Para o triângulo direto, 1926 bytes aceitam e 1925 recusam. A soma independente é `414 + 305 + 1207 = 1926`.

O cancelamento prévio e o aborto no segundo acesso ao ZIP retornaram `cancelled`, sem resultado parcial. A inspeção encontrou checkpoints a cada 4096 unidades no modo de malha, antes/depois das leituras e antes da publicação. Não foram medidos latência, heap ou cancelamento durante inflação síncrona; o intervalo é de trabalho cooperativo, não uma promessa de tempo real.

## Fronteira de autoridade e rehash

A fachada aceita somente token vivo reconhecido pelo registro privado de `organizer-source.ts`. O probe confirmou recusa de objeto fabricado e de token descartado. O leitor compartilhado publica `binding: 'unbound'`; a fachada anexa versão e digest registrados. As estruturas publicadas são congeladas e não expõem handle ou caminho da fonte.

O adaptador limita a alocação agregada por leitura e divide acessos pelo teto de `ORGANIZER_SOURCE_MAX_READ_BYTES`. Após a leitura estrita, verifica novamente os fatos e chama `rehashVerifiedSource`, que percorre o snapshot completo em blocos, verifica tamanho e compara SHA-256. Só depois chama `bind`. O descarte pertence ao chamador e foi executado em `finally` no probe.

O contraexemplo procurado foi uma alteração de um byte no comentário ZIP, preservando tamanho e geometria. O snapshot já estava sem pathname; o probe alterou somente seu próprio arquivo aberto pelo descritor Linux. O leitor compartilhado aceitou os bytes modificados, enquanto a fachada real retornou `source-changed`. Isso evidencia que a verificação cobre bytes fora das partes usadas pelo parser. Não demonstra proteção contra código privilegiado que altera a fonte durante o próprio rehash; esse ator está fora da garantia declarada pelo módulo.

## Limitações e recursos

Gortex não respondeu dentro da tentativa limitada de cinco segundos. A navegação usou buscas `rg` restritas e leituras dos arquivos indicados, sem indexação, embeddings ou serviços. As leituras iniciais tiveram saída comprimida; os trechos críticos foram relidos.

Não foram executados testes existentes inalterados, suítes amplas, navegador, integração ou aceitação. Lint, typecheck e build pertencem ao gate nativo. O gate nativo passou em typecheck e build, mas recusou a formatação deste documento. A correção usou o Prettier já instalado no checkout principal, sem instalação. A verificação restrita ao documento e `git diff --check` passaram após a correção. O lint completo depende da nova execução do gate nativo. Esta revisão não infere autoridade de embedding, gravação, recuperação, aplicação ou impressão.

O baseline de Git estava limpo. O ledger, as fixtures e o probe reproduzível com seus resultados ficam em diretório local de evidências fora do repositório. Todos os tokens foram descartados; nenhum serviço, simulador, container ou worktree foi criado. O snapshot temporário foi removido pela API real. Permanecem apenas evidências pequenas da revisão, sem dados de produto ou credenciais.
