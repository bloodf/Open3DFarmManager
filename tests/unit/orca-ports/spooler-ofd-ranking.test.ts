// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { rankOfd } from '../../../packages/shared/src/orca-spooler/spooler-ofd-ranking.ts'

const basic = {
  id: '1',
  brand: 'eSUN 3D',
  material: 'PLA',
  filament: 'eSUN 3D PLA Silk Red',
  profile_name: 'eSUN Silk PLA',
  inherits: 'Generic PLA @System',
  path: 'profiles/1.json',
}
const other = {
  id: '2',
  brand: 'eSUN',
  material: 'PLA-CF',
  filament: 'eSUN PLA-CF',
  profile_name: 'eSUN CF',
  inherits: 'Generic PLA @System',
  path: 'profiles/2.json',
}

describe('offline OFD ranking', () => {
  it('uses material, normalized brand and sorted shared words from the source', () => {
    expect(
      rankOfd({
        profiles: [other, basic],
        vendor: 'e-sun',
        material: 'PLA+',
        name: 'Red Silk',
      }),
    ).toEqual({
      kind: 'success',
      profiles: [
        {
          name: 'eSUN Silk PLA',
          score: 58,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
            ['word', 'red'],
            ['word', 'silk'],
          ],
          source: 'ofd',
          id: '1',
          path: 'profiles/1.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
        {
          name: 'eSUN CF',
          score: 35,
          reasons: [
            ['variant', 'PLA-CF'],
            ['vendor', 'eSUN'],
          ],
          source: 'ofd',
          id: '2',
          path: 'profiles/2.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN',
          material: 'PLA-CF',
        },
      ],
    })
  })
  it('keeps identity collisions and stable ties after source name ordering', () => {
    const a = {
      ...basic,
      id: 'same',
      filament: 'PLA',
      profile_name: 'Z',
      path: 'z.json',
    }
    const b = { ...a, profile_name: 'A', path: 'first.json' }
    const c = { ...b, path: 'second.json' }
    expect(
      rankOfd({
        profiles: [a, b, c],
        vendor: 'eSUN',
        material: 'PLA',
        limit: 0,
      }),
    ).toEqual({
      kind: 'success',
      profiles: [
        {
          name: 'A',
          score: 50,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
          ],
          source: 'ofd',
          id: 'same',
          path: 'first.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
        {
          name: 'A',
          score: 50,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
          ],
          source: 'ofd',
          id: 'same',
          path: 'second.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
        {
          name: 'Z',
          score: 50,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
          ],
          source: 'ofd',
          id: 'same',
          path: 'z.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
      ],
    })
  })
  it('requires evidence for vendor and material, and filters unrelated candidates', () => {
    expect(
      rankOfd({ profiles: [basic], vendor: 'es', material: 'PLA' }),
    ).toEqual({ kind: 'success', profiles: [] })
    expect(rankOfd({ profiles: [basic], vendor: 'eSUN' })).toEqual({
      kind: 'success',
      profiles: [],
    })
    expect(
      rankOfd({ profiles: [basic], vendor: 'Other', material: 'PLA' }),
    ).toEqual({ kind: 'success', profiles: [] })
    expect(
      rankOfd({ profiles: [basic], vendor: 'eSUN', material: 'PETG' }),
    ).toEqual({ kind: 'success', profiles: [] })
    expect(
      rankOfd({ profiles: [basic], vendor: 'eSUN', material: 'PLA', limit: 1 }),
    ).toEqual({
      kind: 'success',
      profiles: [
        {
          name: 'eSUN Silk PLA',
          score: 50,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
          ],
          source: 'ofd',
          id: '1',
          path: 'profiles/1.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
      ],
    })
  })
  it('refuses malformed or oversized data and honors a bounded result limit', () => {
    expect(
      rankOfd({
        profiles: [{ ...basic, id: null }],
        vendor: 'eSUN',
        material: 'PLA',
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      rankOfd({
        profiles: [basic],
        vendor: 'eSUN',
        material: 'PLA',
        limit: -1,
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      rankOfd({ profiles: [basic], vendor: 'x'.repeat(513), material: 'PLA' }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      rankOfd({
        profiles: Array(10001).fill(basic),
        vendor: 'eSUN',
        material: 'PLA',
      }),
    ).toEqual({ kind: 'refused', reason: 'limit-exceeded' })
    expect(
      rankOfd({
        profiles: [basic, basic],
        vendor: 'eSUN',
        material: 'PLA',
        limit: 1,
      }),
    ).toEqual({
      kind: 'success',
      profiles: [
        {
          name: 'eSUN Silk PLA',
          score: 50,
          reasons: [
            ['material', 'PLA'],
            ['vendor', 'eSUN 3D'],
          ],
          source: 'ofd',
          id: '1',
          path: 'profiles/1.json',
          inherits: 'Generic PLA @System',
          brand: 'eSUN 3D',
          material: 'PLA',
        },
      ],
    })
  })
})
