// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  noteFilamentSelected,
  savedCopyChanges,
  sendSavedCopy,
} from '../../../packages/shared/src/orca-spooler/spooler-saved-copy'

const origin = '_local/spooler/PLA'
const base = {
  inherits: 'base',
  filament_vendor: 'vendor',
  default_filament_colour: '#fff',
  filament_flow_ratio: '1',
  nozzle_temperature: null,
}
const presets = [
  { name: origin, values: base },
  {
    name: 'copy',
    values: {
      ...base,
      inherits: origin,
      filament_flow_ratio: '1.05',
      nozzle_temperature: '220',
      unknown: 'ignored',
    },
  },
]
const recent = [origin, 'copy']

describe('saved Spooler copies', () => {
  it('tracks at most five distinct selected names', () => {
    expect(noteFilamentSelected(['a', 'b', 'c', 'd', 'e'], 'b')).toEqual([
      'a',
      'c',
      'd',
      'e',
      'b',
    ])
    expect(noteFilamentSelected(['a', 'b', 'c', 'd', 'e'], 'f')).toEqual([
      'b',
      'c',
      'd',
      'e',
      'f',
    ])
    expect(noteFilamentSelected(['a'], '')).toEqual(['a'])
  })
  it('compares all known settings in sorted order, preserving text and empty baselines', () => {
    expect(savedCopyChanges('copy', recent, presets)).toEqual({
      name: 'PLA',
      changes: {
        filament_flow_ratio: ['1.05', '1'],
        nozzle_temperature: ['220', ''],
      },
    })
    expect(savedCopyChanges('', recent, presets)).toBeNull()
    expect(savedCopyChanges(origin, recent, presets)).toBeNull()
    expect(savedCopyChanges('copy', ['other', 'copy'], presets)).toBeNull()
    expect(savedCopyChanges('missing', recent, presets)).toBeNull()
    expect(savedCopyChanges('copy', recent, [presets[1]!])).toBeNull()
    expect(
      savedCopyChanges('copy', recent, [
        presets[0]!,
        { name: 'copy', values: { ...base, filament_vendor: 'other' } },
      ]),
    ).toBeNull()
    expect(
      savedCopyChanges('copy', recent, [
        presets[0]!,
        { name: 'copy', values: { ...base, filament_flow_ratio: null } },
      ]),
    ).toBeNull()
  })
  it('plans ask by default, auto send, and no action for never or other sources', () => {
    expect(
      sendSavedCopy('copy', recent, presets, 'spoolman', {
        save_calibration: 'auto',
      }),
    ).toEqual({
      kind: 'send',
      name: 'PLA',
      changes: {
        filament_flow_ratio: ['1.05', '1'],
        nozzle_temperature: ['220', ''],
      },
    })
    expect(sendSavedCopy('copy', recent, presets, 'spoolman', {}).kind).toBe(
      'offer',
    )
    expect(
      sendSavedCopy('copy', recent, presets, 'spoolman', {
        save_calibration: 'invalid',
      }).kind,
    ).toBe('offer')
    expect(
      sendSavedCopy('copy', recent, presets, 'spoolman', {
        save_calibration: 'never',
      }),
    ).toEqual({ kind: 'none' })
    expect(sendSavedCopy('copy', recent, presets, 'other', {})).toEqual({
      kind: 'none',
    })
    expect(
      sendSavedCopy('copy', recent, presets, 'spoolman', {
        calibration_skipped: {
          PLA: { filament_flow_ratio: '1.05', nozzle_temperature: '220' },
        },
      }),
    ).toEqual({ kind: 'offer', offer: { status: 'unchanged' } })
  })
})
