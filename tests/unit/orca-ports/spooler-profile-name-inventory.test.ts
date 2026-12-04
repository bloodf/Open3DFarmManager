// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { profileNameInventory } from '../../../packages/shared/src/orca-spooler/spooler-profile-name-inventory'

describe('source profile name inventories', () => {
  it('orders filament and spool identities and resolves case-insensitive name collisions', () => {
    expect(
      profileNameInventory({
        printers: [
          { target: 'p1', label: 'MK4' },
          { target: 'p2', label: 'Mini' },
        ],
        loaded: { '20': ['p2'] },
        spools: [
          {
            id: 20,
            filament: {
              id: 2,
              name: 'PLA',
              material: 'PLA',
              vendor: { name: 'Acme' },
            },
          },
          {
            id: 3,
            filament: {
              id: 1,
              name: 'pla',
              material: 'PLA',
              vendor: { name: 'Acme' },
            },
            extra: { use_with: '"MK4"' },
          },
          { id: 4, archived: true, filament: { id: 9, name: 'Ignored' } },
        ],
      }),
    ).toEqual({
      kind: 'ok',
      profiles: [
        { filamentId: 1, target: 'p1', name: 'Acme pla @MK4' },
        { filamentId: 2, target: 'p1', name: 'Acme PLA #2 @MK4' },
        { filamentId: 1, target: 'p2', name: 'Acme pla @Mini' },
        { filamentId: 2, target: 'p2', name: 'Acme PLA #2 @Mini' },
      ],
      spoolProfiles: [
        { filamentId: 1, target: 'p1', spoolId: 3, name: 'Acme pla #3 @MK4' },
        {
          filamentId: 2,
          target: 'p2',
          spoolId: 20,
          name: 'Acme PLA #20 @Mini',
        },
      ],
    })
  })
  it('sanitizes names and falls back to all printers for unreadable use-with data', () => {
    expect(
      profileNameInventory({
        printers: [{ target: 'p', label: 'CON' }],
        loaded: {},
        spools: [
          {
            id: 1,
            filament: { id: 5, name: 'Secret/PLA' },
            extra: { use_with: '[bad' },
          },
        ],
      }),
    ).toEqual({
      kind: 'ok',
      profiles: [
        { filamentId: 5, target: 'p', name: 'S\u200becret PLA @_CON' },
      ],
      spoolProfiles: [
        {
          filamentId: 5,
          target: 'p',
          spoolId: 1,
          name: 'S\u200becret PLA #1 @_CON',
        },
      ],
    })
  })
  it('distinguishes unavailable, empty, invalid and bounded inventories', () => {
    expect(
      profileNameInventory({ spools: null, printers: [], loaded: {} }),
    ).toEqual({ kind: 'refused', reason: 'unavailable' })
    expect(
      profileNameInventory({ spools: [], printers: [], loaded: {} }),
    ).toEqual({ kind: 'ok', profiles: [], spoolProfiles: [] })
    expect(
      profileNameInventory({
        spools: [{ id: 0, filament: null }],
        printers: [],
        loaded: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(
      profileNameInventory({
        spools: [],
        printers: Array.from({ length: 10001 }, () => ({
          target: 'p',
          label: 'P',
        })),
        loaded: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'limit' })
  })
  it('refuses Unicode comparisons instead of returning a different casefold result', () => {
    expect(
      profileNameInventory({
        spools: [{ id: 1, filament: { id: 1, name: 'Straße' } }],
        printers: [{ target: 'p', label: 'P' }],
        loaded: {},
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported' })
  })
  it('keeps first filament identity and overwrites duplicate spool identity', () => {
    expect(
      profileNameInventory({
        spools: [
          { id: 1, filament: { id: 7, name: 'First' } },
          { id: 1, filament: { id: 7, name: 'Second' } },
        ],
        printers: [{ target: 'p', label: 'P' }],
        loaded: {},
      }),
    ).toEqual({
      kind: 'ok',
      profiles: [{ filamentId: 7, target: 'p', name: 'First @P' }],
      spoolProfiles: [
        { filamentId: 7, target: 'p', spoolId: 1, name: 'Second #1 @P' },
      ],
    })
  })

  it('refuses aggregate use-with data before building inventories', () => {
    expect(
      profileNameInventory({
        printers: [{ target: 'p', label: 'P' }],
        loaded: {},
        spools: [
          {
            id: 1,
            filament: { id: 1, name: 'PLA' },
            extra: { use_with: Array(3000).fill('p') },
          },
          {
            id: 2,
            filament: { id: 2, name: 'PETG' },
            extra: { use_with: Array(3000).fill('p') },
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'limit' })
  })
  it('refuses absent snapshots and oversized loaded keys', () => {
    expect(profileNameInventory(undefined)).toEqual({
      kind: 'refused',
      reason: 'unavailable',
    })
    expect(profileNameInventory(null)).toEqual({
      kind: 'refused',
      reason: 'unavailable',
    })
    expect(
      profileNameInventory({
        spools: [],
        printers: [],
        loaded: { ['1'.repeat(4097)]: [] },
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(
      profileNameInventory({ spools: [], printers: [], loaded: { ['é']: [] } }),
    ).toEqual({ kind: 'refused', reason: 'unsupported' })
  })
})
