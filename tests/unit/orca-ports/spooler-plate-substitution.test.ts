// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  loadedSpoolIds,
  subTypePick,
  swapSpool,
} from '../../../packages/shared/src/orca-spooler/spooler-plate-substitution'

describe('plate substitution snapshots', () => {
  const spools = [
    {
      id: 1,
      filament: { id: 9, name: 'PLA Red' },
      remaining_weight: 200,
      first_used: '2024-01-01',
    },
    { id: 2, filament: { id: 9, name: 'PLA Blue' }, remaining_weight: 100 },
    { id: 3, filament: { id: 10, name: 'PLA Red' }, remaining_weight: 500 },
  ] as const
  it('selects matching subtype or preserves all when unknown', () => {
    expect(subTypePick(spools, 'pla_red')).toEqual([spools[0], spools[2]])
    expect(subTypePick(spools, 'unknown')).toEqual(spools)
    expect(subTypePick(spools, null)).toEqual(spools)
  })
  it('includes live zero but skips empty saved slots', () => {
    expect([
      ...loadedSpoolIds({
        source: 'a',
        saved: [0, '', 1, null],
        live: [0, '', 2, null],
      }),
    ]).toEqual(['1', '0', '', '2'])
  })
  it('prefers use-first, then smallest sufficient unloaded spool', () => {
    const input = {
      source: 'a',
      matches: [spools[0]],
      spools,
      padded: 100,
      loaded: { source: 'a', saved: [], live: [] },
    }
    expect(swapSpool(input)).toEqual({ kind: 'selected', spool: spools[0] })
    expect(
      swapSpool({ ...input, loaded: { source: 'a', saved: [1], live: [] } }),
    ).toEqual({ kind: 'selected', spool: spools[1] })
    expect(swapSpool({ ...input, padded: 201 })).toEqual({
      kind: 'refused',
      reason: 'no_candidate',
    })
    expect(
      swapSpool({ ...input, loaded: { source: 'b', saved: [], live: [] } }),
    ).toEqual({ kind: 'refused', reason: 'source_mismatch' })
  })
})
