# Confirmar ou corrigir a bobina de uma bandeja

A confirmação registra uma preferência neste navegador para a bandeja da
impressora. Ela não comprova que a bobina está instalada fisicamente.

## Confirmar uma escolha

1. Na impressora, localize **Bobina ativa por ferramenta**. A confirmação exige
   conexão direta autenticada, dados atuais da impressora e uma bandeja informada
   por ela. Dados históricos ou desatualizados não permitem confirmar.
2. Em **Bobina para**, escolha uma bobina. Como alternativa, informe o identificador
   numérico da bobina no Spoolman no campo da bandeja e pressione **Selecionar**.
   Use um número inteiro positivo. Essa escolha ainda não está confirmada.
3. Confira a bandeja e a bobina. Pressione **Confirmar bobina nesta bandeja**.
4. Aguarde **Bobina confirmada nesta bandeja.** A confirmação só vale após o
   navegador salvar a escolha.

O inventário precisa vir do mesmo Connector da impressora, identificar o serviço
Spoolman atual e estar atualizado. Inventário marcado como desatualizado ou
recebido há 30 segundos ou mais não permite confirmar. Mais de um inventário
candidato para o Connector torna a origem ambígua e bloqueia a confirmação.

Ao confirmar, o aplicativo verifica novamente a farm, a visualização, a impressora,
sua atribuição ao Connector, a bandeja, o serviço e os dados atuais. Uma mudança
de contexto descarta a escolha ainda não confirmada. Se isso ocorrer, selecione
novamente no contexto atual.

Se a bobina ativa vier do Spoolman no Moonraker, a atribuição manual fica desligada
enquanto essa fonte estiver disponível.

## Entender os dados disponíveis

O seletor recebe um resumo de até oito bobinas, não todo o inventário Spoolman.
Ele omite bobinas arquivadas e entradas sem identificador. Digitar um identificador
não busca uma bobina fora desse resumo. A confirmação exige uma única entrada
correspondente no resumo atual. Este fluxo não oferece busca em todo o inventário
nem sugestões RFID no seletor.

**0 g** é uma quantidade conhecida igual a zero. **Quantidade desconhecida** indica
que o peso não foi informado, não que a bobina esteja vazia. Uma porcentagem não
transforma peso desconhecido em gramas conhecidos. A confirmação também não mede
o conteúdo da bobina nem garante material suficiente para imprimir.

Os identificadores do cadastro local da farm servem ao controle desse cadastro.
A identidade remota de uma bobina depende do serviço Spoolman e do identificador
da bobina nesse serviço. Números iguais nos dois cadastros não estabelecem vínculo.
Use neste seletor o identificador do Spoolman correspondente ao serviço atual.

## Resolver uma seleção indisponível

- Se aparecer **Inventário de bobinas indisponível.**, aguarde dados atuais do
  Connector. Sem origem única e serviço atual, a confirmação permanece bloqueada.
- Se a bobina estiver fora do inventário atual, arquivada ou duplicada no resumo,
  ela não pode ser confirmada. A ausência no resumo não prova ausência no Spoolman.
- Se a bobina já estiver atribuída a outra bandeja nesta seleção, resolva essa
  associação antes de confirmar. Não há transferência automática.
- Se o serviço mudar ou uma seleção antiga aparecer **sem confirmação**, use
  **Selecionar novamente para confirmar**, confira a escolha e confirme no serviço
  atual. A seleção antiga não recebe confirmação automática, mesmo com o mesmo ID.
- Se aparecer **Seleção salva indisponível**, a bandeja não está informada pela
  impressora agora. Essa associação pode ser removida, mas não confirmada ali.

Quando os dados salvos estiverem ilegíveis ou pertencerem a outra atribuição,
o aviso oferece **Corrigir seleção salva e confirmar**. Para corrigir:

1. Escolha novamente uma bobina válida para uma bandeja atual.
2. Confira o aviso: a correção substitui todas as associações antigas desse
   contexto de impressora neste navegador, mantendo apenas a nova confirmação.
3. Pressione **Corrigir seleção salva e confirmar**. O aplicativo revalida a escolha
   e relê o registro antes de substituí-lo. Se outra aba já corrigiu o registro,
   a operação é bloqueada e você precisa selecionar novamente.

Se o armazenamento não puder ser lido, a confirmação e o reparo ficam indisponíveis.
Se aparecer **Não foi possível salvar neste navegador. A bobina continua sem
confirmação.**, a nova escolha não foi confirmada. Não interprete a seleção visível
como sucesso de gravação.

Para apagar uma associação salva, use **Remover associação** e aguarde
**Associação removida.** Escolher **Nenhuma bobina** apenas descarta a escolha
ainda não confirmada; não remove a associação já salva.

## Limites da confirmação

Confirmar, corrigir ou remover atua apenas no armazenamento deste navegador.
Essas ações não alteram o inventário remoto, não atribuem automaticamente bobinas
e não enviam comandos à impressora. Seleções antigas continuam sem confirmação
até uma ação explícita válida.

A preferência local não é prova criptográfica nem autorização de operador.
Seu armazenamento não garante isolamento por conta no mesmo navegador.
A impressão mantém verificações próprias de autoridade atual; confirmar uma
bobina não concede permissão para iniciar um trabalho.
