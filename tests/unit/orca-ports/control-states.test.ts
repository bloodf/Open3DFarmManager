// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { describe, expect, test } from 'vitest'
import {
  actionButtonConfirmationLabel,
  actionDialogTitle,
  actionOutcomeText,
  getPrinterActionButtons,
} from '../../../apps/farm/app/utils/farm-control.ts'
import type {
  FarmKeyState,
  FarmRow,
} from '../../../apps/farm/app/utils/farm-view.ts'

const now = { wall: 100000, mono: 50000 }
const keys: FarmKeyState = {
  kind: 'available',
  choices: [{ keyId: 'key', thumbprint: 'thumb' }],
  selected: 'key',
}
const row: FarmRow = {
  assignment: {
    assignmentId: 'assignment',
    agentId: 'agent',
    printerKey: 'synthetic',
    status: 'active',
    connectorStatus: 'approved',
  },
  connection: 'authenticated',
  localOrigin: null,
  observation: {
    state: {
      printerKey: 'synthetic',
      state: 'printing',
      progress: 0.5,
      observedAt: 99000,
      controls: ['pause', 'resume', 'cancel'],
    },
    received: { wall: 99000, mono: 49000 },
    sourceClockComparable: true,
    historical: false,
  },
}

describe('control row and protected decision parity', () => {
  test('names each supported decision and disables incompatible or busy actions', () => {
    expect(
      getPrinterActionButtons(row, keys, true, false, now).map(
        ({ label, disabled }) => [label, disabled],
      ),
    ).toEqual([
      ['Pausar', false],
      ['Retomar', true],
      ['Cancelar', false],
    ])
    expect(
      getPrinterActionButtons(row, keys, true, true, now).every(
        ({ disabled }) => disabled,
      ),
    ).toBe(true)
    expect(actionDialogTitle('cancel', 'synthetic')).toBe(
      'Cancelar impressão de synthetic',
    )
    expect(actionButtonConfirmationLabel('cancel')).toBe(
      'Confirmar cancelamento',
    )
  })
  test('disconnected, historical and stale observations cannot enable commands', () => {
    const observation = row.observation!
    for (const candidate of [
      { ...row, connection: 'closed' as const },
      { ...row, observation: { ...observation, historical: true } },
      {
        ...row,
        observation: { ...observation, received: { wall: 60000, mono: 10000 } },
      },
    ])
      expect(
        getPrinterActionButtons(candidate, keys, true, false, now).every(
          ({ disabled }) => disabled,
        ),
      ).toBe(true)
    expect(
      getPrinterActionButtons(
        {
          ...row,
          observation: {
            ...observation,
            state: { ...observation.state, controls: [] },
          },
        },
        keys,
        true,
        false,
        now,
      ),
    ).toEqual([])
  })
  test('unknown outcome asks for verification rather than claiming success', () => {
    expect(actionOutcomeText('pause', 'outcome-unknown')).toBe(
      'Não foi possível confirmar se a impressora pausou. Verifique a impressora antes de tentar novamente.',
    )
  })
})
