# Revisão do ACK RFID e da duração do canal no navegador

Revisão do código no SHA `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`. Nenhuma alteração de implementação ou teste integra esta revisão. Não foi confirmado um defeito no caminho de produção inspecionado. A revisão é estática e não certifica interoperabilidade RTC nem todas as ordens possíveis de eventos.

## Caminho real e bytes negociados

`apps/farm/app/utils/webrtc/farm-status-feed.ts:287` constrói `AuthenticatedBrowserSignallingClient` com `genuineStatus`, referências de atribuição e callbacks. O cliente usa `ReadonlyBrowserPeer` como fábrica padrão em `authenticated-signalling-client.ts:175`. Na recepção de `rtc.ready`, cria o peer com os prazos do canal de sinalização. A recepção de `rtc.binding` valida o escopo e o digest das atribuições antes de resolver a admissão. Fábricas injetáveis e fixtures não substituem esse caminho nesta conclusão.

O anúncio vem do canal criado em `packages/connector/src/webrtc/readonly-peer.ts:320`. O caminho de status genuíno solicita `protocol: RFID_OFFERS_PROTOCOL`, mantém `readonly-fixture-status-v1` e `unordered: false`. O navegador consulta o `protocol` do objeto `RTCDataChannel` recebido, não uma capacidade declarada fora desse canal. A ponte de status do Connector está fora do escopo desta revisão.

Os literais de `packages/farm-protocol/src/rfid-read-negotiation.ts` são:

| Campo     | Conteúdo UTF-8 exato               | Bytes |
| --------- | ---------------------------------- | ----- |
| Protocolo | `open3dfarm.rfid-offers.v1`        | 25    |
| ACK       | `{"t":"rfid.offers.accept","v":1}` | 32    |

Comando de inspeção executado na raiz do repositório, sem carregar peers nem abrir rede:

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const s=readFileSync('packages/farm-protocol/src/rfid-read-negotiation.ts','utf8');
for (const name of ['RFID_OFFERS_PROTOCOL','RFID_OFFERS_ACCEPT_WIRE']) {
	const value=s.match(new RegExp(`export const ${name} = '([^']*)'`))[1];
	console.log(`${name} ${Buffer.byteLength(value)} bytes ${value}`);
}
JS
```

Saída observada:

```text
RFID_OFFERS_PROTOCOL 25 bytes open3dfarm.rfid-offers.v1
RFID_OFFERS_ACCEPT_WIRE 32 bytes {"t":"rfid.offers.accept","v":1}
```

Esse comando confirma os literais no código. Ele não demonstra transmissão DCEP ou entrega do ACK.

## Provas e tentativa única

`packages/connector/src/webrtc/readonly-session.ts:258` verifica a prova local e a envia antes de marcar `#localProof`. `inspectProof` verifica a prova do papel remoto contra o mesmo binding e revalida a vigência após a operação assíncrona. `finishVerification`, na linha 310, exige vigência, estado pendente, prova local enviada e prova remota verificada antes de mudar para `verified` e chamar `onVerified`.

No navegador, `readonly-peer.ts:371` exige `current()`, estado `verified`, canal aberto e protocolo exatamente igual antes de enviar. O callback `onVerified`, na linha 607, chama esse método. O evento `onopen` do canal também o chama, permitindo que o canal abra depois da verificação. Não há espera por uma resposta ao ACK, temporizador de negociação ou bloqueio de snapshots legados. A espera normal pela abertura do canal continua existindo.

O método marca `#rfidAcceptanceAttempted` antes de `send`. Uma exceção deixa a tentativa consumida e não autoriza ofertas. Eventos posteriores não repetem o envio. Após um retorno normal, o método registra o próprio objeto do canal somente se o peer ainda estiver vigente e o canal continuar aberto. O ACK não cria binding, sessão, atribuição ou permissão de comando.

## Encerramento e substituição

O navegador aceita apenas um canal de prova e um canal de aplicação. Um segundo canal com o mesmo rótulo cai em `unexpected-channel` e encerra o peer. Fechamento ou erro desses canais encerra o peer. Alteração de sinalização após a resposta, renegociação ou mudança nas descrições efetivas também encerra o peer. `current()` compara os tipos e o SDP completos com as descrições capturadas e verifica a vinculação admitida.

`close`, em `readonly-peer.ts:653`, define o estado terminal e limpa `#rfidAcceptedChannel`. Antes de entregar ofertas, o callback de status exige o mesmo objeto de canal aceito, ainda aberto, com protocolo exato e sessão verificada. Também filtra as ofertas pelas referências de atribuição. Sem essas condições, remove `rfidOffers` e preserva o inventário legado.

No chamador real, o encerramento da sinalização fecha o peer em `authenticated-signalling-client.ts:192`. O feed fecha o cliente ao encerrar ou abortar sua conexão e verifica prazo e escopo antes de entregar status. Uma nova instância do peer inicia com tentativa falsa e nenhum canal aceito. Reabrir uma conexão não transporta aceitação anterior nem concede autoridade nova por meio do ACK.

## Limites da conclusão

O ACK consulta `snapshot().state`, que apenas retorna o estado armazenado da sessão. Essa consulta não executa `ReadonlyRtcSession.current()`. A sessão possui temporizador de expiração e as verificações das provas consultam os relógios. O adaptador também verifica seu prazo monotônico e as descrições RTC. Portanto, o código prova que ambas as provas estavam vigentes na transição para `verified`; esta inspeção não prova uma nova consulta síncrona ao prazo de parede do binding imediatamente antes de todo ACK disparado por `onopen` tardio. Uma expiração entre eventos, especialmente com alteração do relógio de parede, exige reprodução no limite do chamador real antes de atribuir gravidade. Não há reprodução dinâmica desse cenário nesta revisão, e ele não é apresentado como defeito confirmado ou concessão de comando.

Os testes existentes em `tests/unit/rfid-read-negotiation-browser.test.ts` foram lidos, sem execução. Eles descrevem protocolo incompatível, ACK único, falha de envio, prova estrangeira, substituição de SDP e encerramento. Esses casos documentados não são evidência de execução nesta revisão.

A consulta limitada ao Gortex não produziu resultado utilizável. A navegação usou buscas `rg` limitadas e leituras de trechos dos arquivos. Nenhum índice ou serviço foi criado. O único comando de reprodução executado foi a inspeção dos literais acima. Não foram executados testes unitários, compilação, lint, typecheck, build, peers nativos, rede, navegador, integração, hardware, simuladores ou aceitação final. Os gates de publicação e a aceitação final permanecem pendentes conforme a política do repositório. Compilação, mesmo quando executada em outro contexto, não demonstra o comportamento descrito aqui.
