// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import { ensureU1Purifier } from '../../../packages/shared/src/orca-u1/u1-purifier-metadata'

const weak =
  'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.6 DELAY_OFF=0'
const strong =
  'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=42 ALARM_TEMP=48 FAN_SPEED=0.6 DELAY_OFF=0'

describe('ensureU1Purifier', () => {
  it('replaces the first start command and restores it for off or unknown mode', () => {
    const input = [
      'PRINT_START',
      '  SET_PURIFIER_MODE MODE=7  ',
      'SET_PURIFIER_MODE MODE=8',
      '; CHANGE_LAYER',
    ]
    const result = [
      'PRINT_START',
      '; u1control: purifier weak (was: SET_PURIFIER_MODE MODE=7)',
      weak,
      'SET_PURIFIER_MODE MODE=8',
      '; CHANGE_LAYER',
    ]
    expect(ensureU1Purifier(input, 'weak')).toEqual(result)
    expect(ensureU1Purifier(result, 'off')).toEqual([
      'PRINT_START',
      'SET_PURIFIER_MODE MODE=7',
      'SET_PURIFIER_MODE MODE=8',
      '; CHANGE_LAYER',
    ])
    expect(ensureU1Purifier(result, 'auto')).toEqual([
      'PRINT_START',
      'SET_PURIFIER_MODE MODE=7',
      'SET_PURIFIER_MODE MODE=8',
      '; CHANGE_LAYER',
    ])
    expect(input[1]).toBe('  SET_PURIFIER_MODE MODE=7  ')
  })
  it('inserts after PRINT_START and ignores commands after the first layer', () => {
    expect(
      ensureU1Purifier(
        ['PRINT_START', '; LAYER_CHANGE', 'SET_PURIFIER_MODE MODE=9'],
        'strong',
      ),
    ).toEqual([
      'PRINT_START',
      '; u1control: purifier strong',
      strong,
      '; LAYER_CHANGE',
      'SET_PURIFIER_MODE MODE=9',
    ])
    expect(ensureU1Purifier(['G1 X1'], 'strong')).toEqual(['G1 X1'])
    expect(
      ensureU1Purifier(
        ['; LAYER_CHANGE', '; u1control: purifier weak', weak],
        'off',
      ),
    ).toEqual(['; LAYER_CHANGE', '; u1control: purifier weak', weak])
  })
  it('uses the selected fan, clamps percentages, and retains the default', () => {
    expect(
      ensureU1Purifier(['PRINT_START'], 'keep-warm', {
        inner_fan: -1,
        exhaust_fan: 80,
      })[2],
    ).toBe(
      'SET_PURIFIER_MODE MODE=3 DESIRE_TEMP=45 FAN_SPEED=0.00 DELAY_OFF=600',
    )
    expect(
      ensureU1Purifier(['PRINT_START'], 'weak', { exhaust_fan: 101 })[2],
    ).toBe(
      'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=1.00 DELAY_OFF=0',
    )
    expect(
      ensureU1Purifier(['PRINT_START'], 'weak', { exhaust_fan: null })[2],
    ).toBe(weak)
    expect(
      ensureU1Purifier(['PRINT_START'], 'weak', { exhaust_fan: 12.5 })[2],
    ).toBe(
      'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.12 DELAY_OFF=0',
    )
  })
  it('preserves upstream empty restoration fallback and non-command marker successors', () => {
    const input = ['; u1control: purifier weak', weak]
    expect(ensureU1Purifier(input, 'off')).toEqual(input)
    expect(
      ensureU1Purifier(['; u1control: purifier weak', 'G1 X1'], 'off'),
    ).toEqual(['G1 X1'])
  })
})
