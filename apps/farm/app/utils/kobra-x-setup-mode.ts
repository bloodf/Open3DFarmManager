// This gate applies only to new setup. Stored assignments and pending legacy
// operations retain their existing protocol types and reconciliation paths.
export type KobraXSetupChoice = 'native'

export const DEFAULT_KOBRA_X_SETUP_MODE: KobraXSetupChoice = 'native'

export const KOBRA_X_NATIVE_CHOICE_LABEL = 'Conexão nativa Kobra X (padrão)'
export const KOBRA_X_NATIVE_CHOICE_HELP =
  'O Connector fala direto com a impressora pela LAN (HTTP 18910 e MQTT com certificado de cliente), sem Docker e sem ponte. Descobrir a impressora ou validar o certificado não comprova conexão: a atribuição só vale depois que o Connector confirmar o login na impressora.'
export const KOBRA_X_BRIDGE_UNAVAILABLE_MESSAGE =
  'A ponte KobraLink não está disponível para novas configurações da Kobra X. Use a conexão direta com certificado de cliente MQTT.'
export const KOBRA_X_MODE_INVALID_MESSAGE =
  'Escolha a conexão direta com certificado de cliente MQTT para preparar a Kobra X.'

export type KobraXSetupGate =
  | { readonly ok: true; readonly mode: KobraXSetupChoice }
  | { readonly ok: false; readonly error: string }

// Anything but a known choice fails closed before any validation or dispatch.
export function gateKobraXSetup(request: unknown): KobraXSetupGate {
  return request === 'native'
    ? { ok: true, mode: request }
    : {
        ok: false,
        error:
          request === 'kobralink-bridge'
            ? KOBRA_X_BRIDGE_UNAVAILABLE_MESSAGE
            : KOBRA_X_MODE_INVALID_MESSAGE,
      }
}
