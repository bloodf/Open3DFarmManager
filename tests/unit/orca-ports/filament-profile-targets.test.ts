// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filament_profiles.py
import { describe, expect, it } from 'vitest'
import {
  loadedTargets,
  spoolTargets,
  stockedFilaments,
  useWith,
} from '../../../packages/shared/src/orca-spooler/filament-profile-targets'

describe('filament profile targets', () => {
  const printers = [
    { target: 'A', label: 'First', hosts: ['http://one.local:80'] },
    { target: 'B', label: 'Second', hosts: ['two.local'] },
  ]
  it('combines configured and live slots, preferring known slice mappings to hosts', () => {
    expect(
      loadedTargets(
        printers,
        { B: 'p1', stale: 'p2' },
        [
          { id: 'p1', ip: 'one.local', units: [{ slots: [1, '', null] }] },
          { id: 'p2', ip: 'two.local', units: [{ slots: [1, 2] }] },
        ],
        [
          { id: 'p1', units: [{ trays: [{ spool: 3 }] }], ext: { spool: 4 } },
          { id: 'orphan', ext: { spool: 5 } },
        ],
      ),
    ).toEqual(
      new Map([
        ['1', new Set(['B'])],
        ['3', new Set(['B'])],
        ['4', new Set(['B'])],
        ['2', new Set(['B'])],
      ]),
    )
  })
  it('uses the sole preset as a fallback and ignores unmatched printers', () => {
    expect(
      loadedTargets(
        [printers[0]!],
        {},
        [{ id: 1, ip: 'unknown', units: [{ slots: [0] }] }],
        [],
      ),
    ).toEqual(new Map([['0', new Set(['A'])]]))
    expect(
      loadedTargets(
        printers,
        {},
        [{ id: 1, ip: 'unknown', units: [{ slots: [1] }] }],
        [],
      ),
    ).toEqual(new Map())
  })
  it('selects use-with values in printer order and falls back on invalid or unknown values', () => {
    const loaded = new Map([['1', new Set(['B'])]])
    expect(
      useWith({ extra: { use_with: '[" second ", "A"]' } }, printers),
    ).toEqual(['A', 'B'])
    expect(
      spoolTargets(
        { id: 1, extra: { use_with: 'First; unknown' } },
        printers,
        loaded,
      ),
    ).toEqual(['A'])
    expect(
      spoolTargets(
        { id: 1, extra: { use_with: '[invalid' } },
        printers,
        loaded,
      ),
    ).toEqual(['B'])
    expect(
      spoolTargets({ id: 2, extra: { use_with: 'unknown' } }, printers, loaded),
    ).toEqual(['A', 'B'])
  })
  it('keeps the first unarchived filament per identity in padded id order', () => {
    expect(
      stockedFilaments([
        { archived: true, filament: { id: 1 } },
        { filament: { id: 10 } },
        { filament: { id: 2, name: 'first' } },
        { filament: { id: 2, name: 'later' } },
        { filament: {} },
        {},
      ]),
    ).toEqual([{ id: 2, name: 'first' }, { id: 10 }])
  })
})
