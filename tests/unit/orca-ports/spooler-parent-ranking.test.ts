// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { rankParents } from '../../../packages/shared/src/orca-spooler/spooler-parent-ranking'

describe('Spooler parent ranking', () => {
  const filament = {
    name: 'Silk PLA',
    material: 'PLA+',
    vendor: { name: 'Acme' },
  }
  it('scores source reasons and excludes incompatible printer and material', () => {
    expect(
      rankParents({
        filament,
        target: 'P1',
        parents: [
          { name: 'Generic PLA', vendor: 'Generic', type: 'PLA', printers: [] },
          {
            name: 'Acme Silk PLA @P1',
            vendor: 'Acme',
            type: 'PLA',
            printers: ['P1'],
          },
          { name: 'Acme PETG', vendor: 'Acme', type: 'PETG', printers: [] },
          { name: 'Acme PLA', vendor: 'Acme', type: 'PLA', printers: ['P2'] },
        ],
      }),
    ).toEqual({
      kind: 'ranked',
      parents: [
        {
          index: 1,
          name: 'Acme Silk PLA @P1',
          score: 16,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'Acme'],
            ['word', 'silk'],
            ['printer', ''],
          ],
        },
        {
          index: 0,
          name: 'Generic PLA',
          score: 7,
          reasons: [
            ['material', 'PLA'],
            ['generic', ''],
          ],
        },
      ],
      best: {
        index: 1,
        name: 'Acme Silk PLA @P1',
        score: 16,
        reasons: [
          ['material', 'PLA'],
          ['vendor', 'Acme'],
          ['word', 'silk'],
          ['printer', ''],
        ],
      },
      confident: true,
      ambiguity: 'none',
    })
  })
  it('keeps stable ordering and assesses confidence before truncation', () => {
    expect(
      rankParents({
        filament,
        target: 'P1',
        limit: 1,
        parents: [
          { name: 'X PLA', vendor: 'X', type: 'PLA', printers: [] },
          { name: 'Y PLA', vendor: 'Y', type: 'PLA', printers: [] },
        ],
      }),
    ).toEqual({
      kind: 'ranked',
      parents: [
        {
          index: 0,
          name: 'X PLA',
          score: 4,
          reasons: [
            ['material', 'PLA'],
            ['other_vendor', 'X'],
          ],
        },
      ],
      best: {
        index: 0,
        name: 'X PLA',
        score: 4,
        reasons: [
          ['material', 'PLA'],
          ['other_vendor', 'X'],
        ],
      },
      confident: false,
      ambiguity: 'margin',
    })
  })
  it('uses variants, extra words and the exact confidence margin', () => {
    expect(
      rankParents({
        filament: { name: 'PLA', material: 'PLA', vendor: null },
        target: 'P1',
        parents: [
          { name: 'Generic PLA', vendor: 'Generic', type: 'PLA', printers: [] },
          {
            name: 'Generic PLA Mystery',
            vendor: 'Generic',
            type: 'PLA',
            printers: [],
          },
          {
            name: 'Generic PLA-CF',
            vendor: 'Generic',
            type: 'PLA-CF',
            printers: [],
          },
        ],
      }),
    ).toEqual({
      kind: 'ranked',
      parents: [
        {
          index: 0,
          name: 'Generic PLA',
          score: 7,
          reasons: [
            ['material', 'PLA'],
            ['generic', ''],
          ],
        },
        {
          index: 1,
          name: 'Generic PLA Mystery',
          score: 4,
          reasons: [
            ['material', 'PLA'],
            ['generic', ''],
            ['extra_word', 'mystery'],
          ],
        },
        {
          index: 2,
          name: 'Generic PLA-CF',
          score: 2,
          reasons: [
            ['variant', 'PLA-CF'],
            ['generic', ''],
          ],
        },
      ],
      best: {
        index: 0,
        name: 'Generic PLA',
        score: 7,
        reasons: [
          ['material', 'PLA'],
          ['generic', ''],
        ],
      },
      confident: true,
      ambiguity: 'none',
    })
  })
  it('refuses unsupported material even when an identical candidate scores in the source', () => {
    expect(
      rankParents({
        filament: { name: 'Mystery', material: 'Unobtanium', vendor: null },
        target: 'P1',
        parents: [
          {
            name: 'Generic Unobtanium',
            vendor: 'Generic',
            type: 'Unobtanium',
            printers: [],
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-material' })
  })
  it('preserves duplicate identity ambiguity', () => {
    const p = {
      name: 'Generic PLA',
      vendor: 'Generic',
      type: 'PLA',
      printers: [],
    }
    expect(
      rankParents({ filament, target: 'P1', parents: [p, p] }),
    ).toMatchObject({
      kind: 'ranked',
      confident: false,
      ambiguity: 'identity-collision',
    })
  })
  it('refuses missing facts, malformed inputs and excessive candidates', () => {
    expect(
      rankParents({
        filament: { ...filament, material: '' },
        target: 'P1',
        parents: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'unknown-material' })
    expect(rankParents({ filament, target: '', parents: [] })).toEqual({
      kind: 'refused',
      reason: 'unknown-printer',
    })
    expect(
      rankParents({ filament, target: 'P1', parents: [{ name: 'bad' }] }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(
      rankParents({ filament, target: 'P1', parents: Array(1001).fill(null) }),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
    expect(rankParents({ filament, target: 'P1', parents: [] })).toEqual({
      kind: 'ranked',
      parents: [],
      best: null,
      confident: false,
      ambiguity: 'no-match',
    })
  })
})
