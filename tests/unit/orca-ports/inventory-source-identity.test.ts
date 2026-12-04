// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  inventorySourceIdentity,
  parseSource,
} from '../../../packages/shared/src/orca-spooler/inventory-source-identity'

describe('inventory source identity', () => {
  it('defaults absent and malformed selections to Spoolman', () => {
    expect([
      parseSource(undefined),
      parseSource(null),
      parseSource('Bambu'),
      parseSource('spoolman'),
      parseSource('bambu'),
    ]).toEqual(['spoolman', 'spoolman', 'spoolman', 'spoolman', 'bambu'])
  })
  it('preserves provider and source for the same spool number', () => {
    expect(
      inventorySourceIdentity({ source: 'bambu', spoolNumber: 42 }),
    ).toEqual({
      ok: true,
      source: 'bambu',
      sourceName: 'Bambu Cloud',
      sourceKey: 'bambu',
      spoolKey: '["bambu","bambu",42]',
    })
    expect(
      inventorySourceIdentity({ spoolmanUrl: 'bambu', spoolNumber: 42 }),
    ).toEqual({
      ok: true,
      source: 'spoolman',
      sourceName: 'Spoolman',
      sourceKey: 'bambu',
      spoolKey: '["spoolman","bambu",42]',
    })
    expect(
      inventorySourceIdentity({ spoolmanUrl: 'http://other', spoolNumber: 42 }),
    ).toEqual({
      ok: true,
      source: 'spoolman',
      sourceName: 'Spoolman',
      sourceKey: 'http://other',
      spoolKey: '["spoolman","http://other",42]',
    })
  })
  it('refuses absent keys and invalid spool numbers', () => {
    expect(inventorySourceIdentity({ spoolNumber: 1 })).toEqual({
      ok: false,
      reason: 'invalid-source-key',
    })
    expect(
      inventorySourceIdentity({ spoolmanUrl: '', spoolNumber: 1 }),
    ).toEqual({ ok: false, reason: 'invalid-source-key' })
    expect(
      inventorySourceIdentity({ source: 'bambu', spoolNumber: 0 }),
    ).toEqual({ ok: false, reason: 'invalid-spool-number' })
    expect(
      inventorySourceIdentity({ source: 'bambu', spoolNumber: '1' }),
    ).toEqual({ ok: false, reason: 'invalid-spool-number' })
    expect(
      inventorySourceIdentity({
        source: 'bambu',
        spoolNumber: 9007199254740992,
      }),
    ).toEqual({ ok: false, reason: 'invalid-spool-number' })
  })
  it('bounds input strings', () => {
    expect(
      inventorySourceIdentity({ source: 'x'.repeat(2049), spoolNumber: 1 }),
    ).toEqual({ ok: false, reason: 'source-too-long' })
    expect(
      inventorySourceIdentity({
        spoolmanUrl: 'x'.repeat(2049),
        spoolNumber: 1,
      }),
    ).toEqual({ ok: false, reason: 'source-key-too-long' })
  })
})
