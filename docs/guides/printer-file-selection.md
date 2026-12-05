# Selecionar um arquivo já armazenado na impressora

Abra a impressora em `/impressoras`. No formulário de início de impressão,
use **Arquivos na impressora** ou preencha **Nome do arquivo na impressora**.
Listar e selecionar arquivos não envia um comando de impressão.

## Quando o seletor está disponível

O seletor integrado atende ao vínculo Kobra X e ao vínculo Klipper/Moonraker
anunciado pela conexão atual. O nome ou o modelo exibido não basta para habilitá-lo.
No Moonraker, os dados ao vivo precisam corresponder à impressora aberta e anunciar
arquivos. O Connector também precisa ter um vínculo local válido para essa
impressora e permitir a leitura na autorização atual.

O formulário depende do suporte anunciado para iniciar impressão. Para atualizar
a lista, a página exige conexão autenticada, chave disponível e disponibilidade
atual de início de impressão. Um comando em andamento também bloqueia a atualização.
Uma listagem bem-sucedida não comprova que a impressora aceita comandos de escrita.

Na versão atual, a Kobra X permanece somente em leitura. O bloqueio de comandos
também impede atualizar a lista por este formulário. A presença do seletor e do
campo manual não libera o início de impressão nesse dispositivo.

## Atualizar e escolher

1. Acione **Atualizar lista**. A página mostra **Carregando arquivos…** durante a leitura.
2. Abra **Arquivos na impressora** e escolha um nome. Nenhum arquivo é selecionado automaticamente.
3. Confira o nome copiado em **Nome do arquivo na impressora** e os dados da seleção.
4. Para iniciar, acione **Iniciar impressão** e confirme a ação no diálogo apresentado.

A prévia mostra **Arquivo**, **Tempo estimado** e **Camadas** apenas para a seleção
atual. Tempo ou camadas ausentes ou inválidos aparecem como **Não informado**.
Zero é um valor válido. O seletor não exibe tamanho. Não deduza tamanho, duração
ou quantidade de camadas a partir do nome ou da presença do arquivo na lista.

A lista pode ser limitada. Ela não garante que todos os arquivos armazenados
apareçam. Entradas de diretório, nomes duplicados e arquivos marcados como
incompatíveis não aparecem como opções selecionáveis.

## Informar o nome manualmente

Se a lista estiver vazia, a página mostra **Nenhum arquivo encontrado.**
Se a leitura falhar, mostra **Não foi possível listar os arquivos. Informe o nome manualmente.**
Quando o campo estiver disponível, informe o nome exato de um arquivo já
armazenado, por exemplo `peca.gcode`. O campo aceita até 255 caracteres e mantém
as validações de nome do início de impressão.

Ao editar o campo para um nome diferente do selecionado, a página remove a
seleção e sua prévia. Voltar à opção **Selecione um arquivo** limpa a prévia e
apaga o campo somente se ele ainda contiver o nome copiado daquela seleção.
Um texto manual diferente permanece.

O formulário Kobra X valida nomes `.3mf` ou `.gcode` e inclui **Quantidade de
filamentos do arquivo** e entradas para o mapeamento de filamentos. Esses campos
não removem o bloqueio atual de somente leitura.
A seleção do arquivo e seus metadados não preenchem nem validam esse mapeamento.

## Conferir a seleção depois de mudanças

Uma nova atualização remove a prévia anterior durante a leitura. Ao terminar,
preserva a seleção somente se o nome exato continuar na lista e usa os metadados
novos. Se o arquivo desaparecer, limpa também o nome ainda vinculado à seleção.
Um nome manual independente permanece. Uma falha de leitura remove a seleção e
a prévia, mas não apaga por si só o texto do campo.

Ao mudar de farm ou de impressora, a página limpa o nome e o mapeamento de
filamentos. Mudanças no vínculo, na chave ou na disponibilidade de autorização,
incluindo perda da conexão autenticada, invalidam a lista e a seleção.
Respostas de leituras anteriores não restauram dados invalidados. Após recuperar
a disponibilidade, acione **Atualizar lista** novamente e confira o campo antes
de iniciar.

## Confirmar o início com dados atuais

Em modo degradado, a página é somente leitura. Dados guardados e nomes preenchidos
não liberam comandos. Sem conexão direta atual e autorizada, não é possível
iniciar por este fluxo. Os comandos do navegador usam WebRTC, sem alternativa
por HTTP.

O início depende separadamente do nome válido, do estado atual da impressora,
do suporte anunciado, da autorização e da ausência de outro comando em andamento.
A validação do mapeamento Kobra X é independente do bloqueio de somente leitura.
A página verifica a disponibilidade ao abrir o diálogo e novamente ao confirmar.
O Connector mantém
suas próprias verificações de autorização e segurança para o comando assinado.

Se o resultado do comando for incerto, verifique a impressora antes de qualquer
nova tentativa. O sistema não reenvia automaticamente o comando.
