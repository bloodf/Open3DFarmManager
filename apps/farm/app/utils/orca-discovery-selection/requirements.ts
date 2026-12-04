// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type {
  KobraBootstrapState,
  KobraKeyState,
} from '../printer-setup-state.ts'

export function discoveryRequirements(
  keyState: KobraKeyState['kind'],
  hasSelectedKey: boolean,
  bootstrap: KobraBootstrapState['kind'],
): string[] {
  const unmet: string[] = []
  if (keyState !== 'available' || !hasSelectedKey) {
    unmet.push('Selecione um dispositivo aprovado deste navegador.')
  }
  if (bootstrap !== 'ready') {
    unmet.push('Selecione um Connector aprovado e verifique sua capacidade.')
  }
  return unmet
}
