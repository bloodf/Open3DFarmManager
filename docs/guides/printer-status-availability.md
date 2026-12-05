# Disponibilidade dos dados da impressora

Na página **Impressoras**, abra uma impressora atribuída para ver seus dados. O título identifica a impressora selecionada. Cada leitura pertence a esse contexto. Confira o nome antes de comparar valores entre equipamentos.

## Como ler os valores

Na seção **Status da impressão**, **Tempo de impressão** mostra o tempo decorrido informado. As linhas **Pelo progresso do arquivo**, **Pelo fatiador** e **Pelo filamento usado** mostram estimativas do tempo restante quando cada fonte tem dados suficientes. Por exemplo, `Tempo de impressão: 00:18:00` e `Pelo fatiador: 00:12:00 restantes` são medidas diferentes. Uma estimativa não substitui o tempo decorrido. Se não houver estimativa aplicável, a interface mostra **Estimativa indisponível**.

Na seção **Aquecedores**, **Atual**, **Alvo** e **Potência** mostram as leituras comunicadas para cada aquecedor. O alvo é a temperatura solicitada ao aquecedor; potência é a fração de saída exibida em porcentagem. Esses valores podem não estar disponíveis para todas as impressoras ou em todos os momentos. A ausência de leitura aparece como **Indisponível**, sem transformar ausência em zero.

Zero é um valor medido quando a fonte informa zero. Por exemplo, potência `0%` quer dizer que a leitura disponível reportou saída zero. **Indisponível** quer dizer que não há valor utilizável para mostrar. O mesmo vale para temperatura, alvo, progresso e duração: zero e ausência não significam a mesma coisa.

## Dados atuais e desatualizados

Quando há conexão direta atual, a página mostra o estado recebido. Se a conexão direta estiver indisponível, a página identifica o estado como desatualizado e informa que exibe o último valor conhecido. Esse dado não representa uma nova medição. Confira o estado e o aviso junto ao nome da impressora antes de interpretá-lo como atual.

Por exemplo, uma temperatura conhecida de `205 °C` pode continuar visível após a perda da conexão. Ela é o último valor conhecido, não uma confirmação da temperatura presente. Um campo **Indisponível** não afirma que o equipamento esteja em zero.

## Diferenças entre fontes

O Connector Bambu pode informar o tempo restante estimado pelo trabalho. O Connector Moonraker informa o tempo decorrido e pode fornecer dados para a estimativa pelo fatiador. O tempo restante também pode ser calculado a partir do progresso do arquivo ou do filamento usado. Por isso, algumas linhas aparecem para uma fonte e não para outra. A interface mostra a disponibilidade efetiva de cada valor, sem preencher campos ausentes com zeros.
