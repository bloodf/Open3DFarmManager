// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type {
  KobraBootstrapState,
  KobraKeyState,
} from '../printer-setup-state.ts'

/** Labels describe prerequisite evidence, not printer connectivity or command authorization. */
export function connectorContextStatus(input: {
  connectorId: string
  keyId: string
  keyState: KobraKeyState['kind']
  bootstrap: KobraBootstrapState['kind']
  busy: boolean
  farmId: string
  canManage: boolean
}) {
  const checking = input.keyState === 'loading' || input.bootstrap === 'loading'
  return {
    selection: input.connectorId
      ? 'Connector selecionado'
      : 'Nenhum Connector selecionado',
    device:
      input.keyState === 'available' && input.keyId
        ? 'Dispositivo selecionado'
        : 'Dispositivo não selecionado',
    capability:
      input.bootstrap === 'ready'
        ? 'Capacidade de configuração consultada'
        : input.bootstrap === 'loading'
          ? 'Consultando capacidade de configuração'
          : input.bootstrap === 'unavailable'
            ? 'Capacidade de configuração indisponível'
            : 'Capacidade de configuração não verificada',
    disabled: input.busy || checking || !input.farmId || !input.canManage,
  }
}
