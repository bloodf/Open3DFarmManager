// SPDX-License-Identifier: AGPL-3.0-or-later
// Compared with bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { describe, expect, it } from 'vitest'
import {
  macroActions,
  macroArgs,
  filamentTrays,
} from '../../../apps/farm/app/utils/farm-macros.ts'
import { extendedControlStatusText } from '../../../apps/farm/app/utils/farm-control.ts'
import type { PrinterState } from '../../../packages/farm-protocol/src/state.ts'

// Synthetic observation, not a hardware capture.
const state: PrinterState = {
  printerKey: 'printer',
  state: 'idle',
  progress: 0,
  observedAt: 1,
  controls: ['run_macro', 'load_filament'],
  macros: ['PARK', 'PURGE'],
  materials: [{ slot: 'ams:2:3', materialType: 'PLA' }, { slot: 'external' }],
}

describe('farm macro controls', () => {
  it('keeps the selected advertised macro and rejects removed or invalid names', () => {
    expect(macroActions(state)).toEqual({
      macros: ['PARK', 'PURGE'],
      load: true,
      unload: false,
    })
    expect(macroArgs(state, 'PURGE')).toEqual({ name: 'PURGE' })
    expect(macroArgs({ ...state, macros: ['PARK'] }, 'PURGE')).toBeUndefined()
    expect(macroArgs({ ...state, controls: [] }, 'PURGE')).toBeUndefined()
    expect(
      macroArgs({ ...state, macros: ['PARK\nM112'] }, 'PARK\nM112'),
    ).toBeUndefined()
  })

  it('offers only addressable tray targets', () => {
    expect(filamentTrays(state)).toEqual([
      {
        id: 11,
        label: 'ams:2:3 — PLA',
        material: { slot: 'ams:2:3', materialType: 'PLA' },
      },
    ])
    expect(filamentTrays(undefined)).toEqual([])
  })

  it('distinguishes pending, refusal and uncertain outcomes', () => {
    expect(
      extendedControlStatusText({ kind: 'ready', expiresAt: 100 }, 7),
    ).toBe('Autorização pronta. Confirme em até 7 s.')
    expect(extendedControlStatusText({ kind: 'sending' }, 0)).toBe(
      'Enviando o comando…',
    )
    expect(
      extendedControlStatusText({ kind: 'settled', outcome: 'rejected' }, 0),
    ).toBe('Comando recusado.')
    expect(
      extendedControlStatusText(
        { kind: 'settled', outcome: 'outcome-unknown' },
        0,
      ),
    ).toBe(
      'Resultado desconhecido. Verifique a impressora antes de tentar novamente.',
    )
  })
})
