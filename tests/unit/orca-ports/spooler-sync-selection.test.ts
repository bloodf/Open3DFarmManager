// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  chosenChanges,
  editedChanges,
  mergeSettings,
  sendable,
  unsavedChanges,
  type SelectionContext,
} from '../../../packages/shared/src/orca-spooler/spooler-sync-selection'

describe('Spooler sync selection', () => {
  const presets = {
    edited: {
      name: '_local/spooler/PLA',
      values: { flow: '1.1', notes: 'same' },
    },
    selected: {
      name: '_local/spooler/PLA',
      values: { flow: '1', notes: 'same' },
    },
    saved: [
      { name: 'My PLA', values: { flow: '1.1', filament_notes: '"a;b"' } },
    ],
  }
  const context: SelectionContext = {
    presets,
    picks: [
      { name: '_local/spooler/PLA', linked: false, where: [5, 'printer'] },
      { name: 'My PLA', linked: true, where: [5, 'printer'] },
    ],
    settingsKeys: ['flow', 'filament_notes'],
    base: { flow: '1', filament_notes: ['a;b'] },
  }
  it('selects unsaved changes only for the selected edited preset', () => {
    expect(editedChanges(presets)).toEqual({
      name: 'PLA',
      changes: { flow: ['1.1', '1'] },
    })
    expect(unsavedChanges(presets, 'other')).toEqual({})
    expect(() => editedChanges({ ...presets, selected: null })).toThrow(
      'Open a Spooler preset',
    )
  })
  it('compares saved linked presets and retains refusals as sendable', () => {
    expect(chosenChanges(context, 'My PLA')).toEqual({
      name: 'My PLA',
      changes: { flow: ['1.1', '1'] },
      where: [5, 'printer'],
    })
    expect([...sendable(context)!]).toEqual(['_local/spooler/PLA', 'My PLA'])
    expect(sendable(null)).toBeNull()
    expect(() => chosenChanges(context, 'missing')).toThrow('no longer')
    expect([
      ...sendable({
        ...context,
        picks: [
          { name: 'My PLA', linked: true, own: true, where: [5, 'printer'] },
        ],
      })!,
    ]).toEqual(['My PLA'])
  })
  it('compares nozzle variants numerically and rejects missing printer or comparison', () => {
    const linked = {
      ...context,
      presets: {
        ...presets,
        saved: [
          {
            name: 'My PLA',
            values: {
              flow: '99.5%,99.50000',
              filament_notes: '"first\\nline"',
            },
          },
        ],
      },
      base: { flow: '99.5', filament_notes: ['first\nline'] },
    }
    expect(chosenChanges(linked, 'My PLA')).toEqual({
      name: 'My PLA',
      changes: {},
      where: [5, 'printer'],
    })
    expect(() =>
      chosenChanges(
        {
          ...linked,
          picks: [{ name: 'My PLA', linked: true, where: [5, ''] }],
        },
        'My PLA',
      ),
    ).toThrow('Select a printer')
    expect(() => chosenChanges({ ...linked, base: null }, 'My PLA')).toThrow(
      "can't be compared",
    )
  })
  it('merges concurrent changes, deletions and target ordering', () => {
    const result = mergeSettings(
      { printer: { flow: '1', temp: '200', gone: 'x' }, other: { a: 1 } },
      { printer: { flow: '2', temp: '210' }, other: { a: 1 } },
      {
        printer: { flow: '3', temp: '200', gone: 'x', extra: true },
        other: { a: 2 },
      },
      'printer',
    )
    expect(result.merged).toEqual({
      other: { a: 2 },
      printer: { flow: '3', temp: '210', extra: true },
    })
    expect(Object.keys(result.merged)).toEqual(['other', 'printer'])
    expect([...result.conflicts]).toEqual(['flow'])
  })
})
