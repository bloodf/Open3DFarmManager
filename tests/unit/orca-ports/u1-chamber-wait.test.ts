// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { prepareU1ChamberWait } from '../../../packages/shared/src/orca-u1/u1-chamber-wait.ts'

describe('U1 chamber wait preparation', () => {
  it('inserts after the first bed wait and preserves unrelated lines', () => {
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: ['; M190', '  m190 S60 ; heat', 'G1 X4', 'M190 S70', ''],
      }),
    ).toEqual({
      kind: 'prepared',
      outcome: 'inserted',
      lines: [
        '; M190',
        '  m190 S60 ; heat',
        '; u1control: chamber wait',
        'WAIT_CHAMBER_TEMP TIMEOUT=180',
        'G1 X4',
        'M190 S70',
        '',
      ],
    })
  })
  it('honors explicit existing waits anywhere and is idempotent', () => {
    const lines = ['M190 S60', 'G1 X2', ' wait_chamber_temp TIMEOUT=7']
    expect(prepareU1ChamberWait({ enabled: true, lines })).toEqual({
      kind: 'prepared',
      outcome: 'already-present',
      lines,
    })
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: [
          'M190',
          '; u1control: chamber wait',
          'WAIT_CHAMBER_TEMP TIMEOUT=180',
        ],
      }),
    ).toEqual({
      kind: 'prepared',
      outcome: 'already-present',
      lines: [
        'M190',
        '; u1control: chamber wait',
        'WAIT_CHAMBER_TEMP TIMEOUT=180',
      ],
    })
  })
  it('does not infer a wait from comments or longer command names', () => {
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: ['; WAIT_CHAMBER_TEMP', 'M1900', 'M190é', 'G1 X1'],
      }),
    ).toEqual({
      kind: 'prepared',
      outcome: 'no-bed-wait',
      lines: ['; WAIT_CHAMBER_TEMP', 'M1900', 'M190é', 'G1 X1'],
    })
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: ['WAIT_CHAMBER_TEMP_EXTRA', 'M190;bed'],
      }),
    ).toEqual({
      kind: 'prepared',
      outcome: 'inserted',
      lines: [
        'WAIT_CHAMBER_TEMP_EXTRA',
        'M190;bed',
        '; u1control: chamber wait',
        'WAIT_CHAMBER_TEMP TIMEOUT=180',
      ],
    })
  })
  it('leaves the file alone when the caller disables the policy', () => {
    expect(
      prepareU1ChamberWait({ enabled: false, lines: ['M190 S60', 'G1 X2'] }),
    ).toEqual({
      kind: 'prepared',
      outcome: 'disabled',
      lines: ['M190 S60', 'G1 X2'],
    })
  })
  it('refuses malformed and oversized inputs', () => {
    expect(
      prepareU1ChamberWait({ enabled: true, lines: ['M190', 1] } as unknown as {
        enabled: boolean
        lines: string[]
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: ['x'.repeat(16 * 1024 * 1024 + 1)],
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large' })
    expect(
      prepareU1ChamberWait({
        enabled: true,
        lines: ['x'.repeat(16 * 1024 * 1024)],
      }).kind,
    ).toBe('prepared')
  })
})
