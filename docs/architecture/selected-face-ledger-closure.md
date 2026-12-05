# Verificação do orçamento de análise da face selecionada

A correção fecha o contraexemplo de contabilização incompleta, antes classificado como médio. Nenhum defeito residual desse tipo foi identificado no modelo imutável produzido pelo leitor atual. Isso não constitui uma medição de memória real nem uma demonstração de exploração em produção.

## Código verificado

A revisão usa o checkout `01daa872137f33dada8f442f4709d7378bf87e92`. A referência de correção disponível aponta para `3da432ef4755f4aaa426d225405be2e4a6e85f80`. A consulta nativa confirmou a tarefa concluída de correção e sua branch. Não apareceu uma tarefa com o nome literal `finalfix-selected-face-aggregate-ledger`; a conclusão se limita aos commits e blobs efetivamente resolvidos.

Os blobs do executor e de seu teste nesse checkout são idênticos aos da correção. O executor tem blob `e3ecbac3f105351a3247f4f6de1b9732ba3efa00`. Em comparação com `96380aeea76e5568260d9825d48ecd132d1d6f5c`, somente o executor muda entre os seis arquivos de execução inspecionados. Permanecem idênticos o adaptador de fonte, a fachada de malha, o leitor compartilhado, o protocolo e o worker.

## Contraexemplos e limites literais

Uma sonda independente usou ZIPs 3MF literais, armazenamento local de blobs, `openVerifiedLibrarySource`, `readVerifiedLibraryMesh`, o executor atual e um worker compilado de seu código real. Os dados ZIP vieram das fixtures existentes; nenhum teste existente foi executado. Nenhum token, modelo ou resultado foi forjado, e nenhum gancho de teste foi acrescentado.

O triângulo único contém posições locais distintas das posições da instância. O array local omitido anteriormente custa pelo menos `64 + 9 * 8 = 136` bytes. Portanto, o orçamento anterior de 3.189 bytes exigia pelo menos 3.325 bytes, mesmo sem contar as demais omissões. A sonda atual recusa 3.189 bytes com `limit-exceeded` e retorna normal `[0, 0, 1]`, centro `[1, 1, 0]` e inclinação `flat` com 8.192, 16.384 e 16.777.216 bytes.

Com uma chave de seleção separada, a soma independente foi 2.377 bytes retidos e 5.765 bytes planejados, totalizando 8.142. O limite 8.141 recusa; 8.142 aceita. A soma inclui strings UTF-8, números de oito bytes e cabeçalhos lógicos de 64 bytes. Ela não é uma estimativa de RSS.

A fixture com duas geometrias e três instâncias conserva uma geometria não selecionada e duas colocações distintas dela. Selecionar seu triângulo direto exige 5.250 bytes retidos e 5.777 planejados, totalizando 11.027. Os limites 3.189, 8.192 e 11.026 recusam; 11.027, 16.384 e 16.777.216 aceitam, com centro literal `[51, 51, 0]`. As diferenças dos tamanhos das strings de arestas explicam os 12 bytes adicionais planejados. Uma execução anterior com chave realmente compartilhada contabilizou essa alocação uma única vez; cópias iguais continuaram distintas.

## Cobertura da contabilização e preservação

`chargeRetainedModel` percorre a malha inteira e a seleção antes de reservar a mensagem. Isso inclui todas as geometrias, posições locais, índices, instâncias, chaves e seus registros internos, quatro matrizes por instância, posições transformadas, limites da mesa e origem da placa. O `WeakSet` elimina somente referências ao mesmo objeto. Arrays numéricos custam `64 + 8 * length`; arrays vazios e demais registros recebem seu cabeçalho. Strings iguais em campos diferentes continuam cobradas por campo.

O mesmo ledger do pai soma esse modelo aos envelopes copiados, buffers transferíveis, conversões em arrays comuns no worker, eco, respostas, resultado público, grafo da face, listas de incidência e vetores temporários. A transferência não cria outra cópia lógica dos buffers. O espaço das arestas é reservado antes da inserção; a reserva completa de geometria e trabalho ocorre antes de criar os arrays transferíveis. Pequenos registros já reservados podem existir antes de uma recusa posterior. O teto permanece em 16 MiB; não há aumento de limite nem dependência de coleta de lixo.

As sondas preservaram a serialização completa da malha e repetiram execuções bem-sucedidas no mesmo executor. `close()` concluiu e a limpeza das fontes retornou zero pendências. A inspeção confirma rehash integral antes de publicar sucesso, verificações de contexto e prazo, espera por `terminate()` e saída antes da liberação do slot, e retenção do slot quando a terminação não pode ser confirmada. Falhas hostis de terminação, mutação da fonte e atraso de temporizador não foram reinjetadas nesta revisão; essas conclusões são de leitura do código preservado.

## Limitações e limpeza

Gortex encerrou a consulta por prazo excedido. A navegação usou buscas textuais limitadas e comparação de blobs, sem alterar índices. Nenhum código de implementação ou teste foi editado. Não houve execução de testes inalterados, suites amplas, navegador, serviço, banco, simulador ou hardware. Lint, typecheck e build pertencem ao gate nativo; integração e aceitação continuam pendentes conforme a política do projeto.

A verificação local abrange somente a formatação deste documento e `git diff --check`. A sonda compilou os módulos para execução isolada, sem validar o empacotamento Nitro completo. Recursos temporários próprios de execução, snapshots e bundles foram removidos. Evidências limitadas, resultados e baseline permanecem fora do repositório; recursos preexistentes não foram alterados.
