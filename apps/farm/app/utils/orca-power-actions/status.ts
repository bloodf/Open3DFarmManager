// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

export type PowerStatus = 'on' | 'off' | 'unknown'

export function powerPresentation(status: PowerStatus) {
  switch (status) {
    case 'on':
      return { label: 'Ligado', state: 'ok', action: 'Desligar' } as const
    case 'off':
      return { label: 'Desligado', state: 'idle', action: 'Ligar' } as const
    case 'unknown':
      return {
        label: 'Estado desconhecido',
        state: 'warn',
        action: null,
      } as const
  }
}

export function powerAvailabilityPresentation(
  canCommand: boolean,
  reason?: string,
) {
  if (canCommand || !reason) return null
  return {
    label: reason,
    state: reason === 'Um comando já está em andamento.' ? 'pending' : 'warn',
  } as const
}
