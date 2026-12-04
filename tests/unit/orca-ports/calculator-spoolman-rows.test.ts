// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc,
// src/orca_print_calculator/core.py (_extra_text, _filament_row, _spool_row, _rows, _currency).
import { describe, expect, it } from 'vitest'
import {
  normalizeSpoolmanInventory,
  spoolmanCurrency,
  spoolmanExtraText,
  type SpoolmanInventorySnapshot,
} from '../../../packages/shared/src/orca-calculator/calculator-spoolman-rows'

const farmA = { farmId: 'farm-a', serviceId: 'spoolman-1' }

function snapshot(
  overrides: Partial<SpoolmanInventorySnapshot> = {},
): SpoolmanInventorySnapshot {
  return {
    source: farmA,
    info: { version: '0.22.1' },
    currency: { kind: 'payload', payload: { is_set: true, value: '"BRL"' } },
    filaments: [],
    spools: [],
    ...overrides,
  }
}

describe('Spoolman rows for the print calculator', () => {
  it('normalizes a normal filament and spool with units and source keys', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({
        filaments: [
          {
            id: 7,
            name: 'PLA Basic',
            vendor: { id: 2, name: 'Bambu' },
            material: 'PLA',
            price: 120.5,
            weight: 1000,
            color_hex: 'ff8800',
            extra: { orca_filament_preset: '"Generic PLA"' },
          },
        ],
        spools: [
          {
            id: 31,
            filament: { id: 7 },
            price: 99,
            initial_weight: 1000,
            remaining_weight: 412.5,
            archived: false,
            last_used: '2026-11-30T10:00:00Z',
            extra: {},
          },
        ],
      }),
    )
    expect(result).toEqual({
      ok: true,
      source: { farmId: 'farm-a', serviceId: 'spoolman-1' },
      currency: 'BRL',
      version: '0.22.1',
      filaments: [
        {
          key: 'spoolman:farm-a:spoolman-1:filament:7',
          source: { farmId: 'farm-a', serviceId: 'spoolman-1' },
          id: 7,
          name: 'PLA Basic',
          vendor: 'Bambu',
          material: 'PLA',
          price: 120.5,
          weightGrams: 1000,
          colorHex: 'ff8800',
          orcaPreset: 'Generic PLA',
        },
      ],
      spools: [
        {
          key: 'spoolman:farm-a:spoolman-1:spool:31',
          filamentKey: 'spoolman:farm-a:spoolman-1:filament:7',
          source: { farmId: 'farm-a', serviceId: 'spoolman-1' },
          id: 31,
          filamentId: 7,
          price: 99,
          initialWeightGrams: 1000,
          remainingWeightGrams: 412.5,
          archived: false,
          lastUsed: '2026-11-30T10:00:00Z',
          orcaPreset: null,
        },
      ],
      skipped: 0,
    })
  })

  it('keeps missing or invalid price and weight unknown, never zero', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({
        filaments: [
          { id: 1 },
          { id: 2, price: -1, weight: true, color_hex: '#ff8800' },
          { id: 3, price: 0, weight: 0 },
        ],
        spools: [{ id: 4, filament_id: 1, price: '10', remaining_weight: -5 }],
      }),
    )
    if (!result.ok) throw new Error('expected success')
    expect(
      result.filaments.map((f) => [f.id, f.price, f.weightGrams, f.colorHex]),
    ).toEqual([
      [1, null, null, null],
      [2, null, null, null],
      [3, 0, 0, null],
    ])
    expect(result.spools[0]).toMatchObject({
      price: null,
      initialWeightGrams: null,
      remainingWeightGrams: null,
      archived: false,
      lastUsed: null,
    })
  })

  it('skips and counts malformed rows, keeping source order', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({
        filaments: [
          { id: 9 },
          null,
          'x',
          { id: true },
          { id: '4' },
          { name: 'no id' },
          { id: 2 },
        ],
        spools: [
          { id: 1, filament_id: 9 },
          { id: 2 },
          { id: 3, filament_id: '9' },
          { id: 4, filament_id: true },
          { id: 5, filament_id: null, filament: { id: 2 } },
          { id: 6, filament_id: 'bad', filament: { id: 2 } },
          [],
        ],
      }),
    )
    if (!result.ok) throw new Error('expected success')
    expect(result.filaments.map((f) => f.id)).toEqual([9, 2])
    expect(result.spools.map((s) => [s.id, s.filamentId])).toEqual([
      [1, 9],
      [5, 2],
    ])
    expect(result.skipped).toBe(10)
  })

  it('refuses a filament or spool payload that is not a list', () => {
    expect(
      normalizeSpoolmanInventory(snapshot({ filaments: { items: [] } })),
    ).toEqual({
      ok: false,
      code: 'bad_json',
      path: 'filament',
      message: 'A resposta de filamentos do Spoolman não é uma lista.',
    })
    expect(
      normalizeSpoolmanInventory(snapshot({ filaments: 'x', spools: null })),
    ).toMatchObject({ ok: false, path: 'filament' })
    expect(normalizeSpoolmanInventory(snapshot({ spools: null }))).toEqual({
      ok: false,
      code: 'bad_json',
      path: 'spool',
      message: 'A resposta de bobinas do Spoolman não é uma lista.',
    })
  })

  it('keeps equal Spoolman IDs from different farms and services distinct', () => {
    const rows = { filaments: [{ id: 7 }], spools: [{ id: 1, filament_id: 7 }] }
    const a = normalizeSpoolmanInventory(snapshot(rows))
    const b = normalizeSpoolmanInventory(
      snapshot({
        ...rows,
        source: { farmId: 'farm-b', serviceId: 'spoolman-1' },
      }),
    )
    const c = normalizeSpoolmanInventory(
      snapshot({
        ...rows,
        source: { farmId: 'farm-a', serviceId: 'spoolman-2' },
      }),
    )
    if (!a.ok || !b.ok || !c.ok) throw new Error('expected success')
    expect([a, b, c].map((r) => r.filaments[0]?.key)).toEqual([
      'spoolman:farm-a:spoolman-1:filament:7',
      'spoolman:farm-b:spoolman-1:filament:7',
      'spoolman:farm-a:spoolman-2:filament:7',
    ])
    expect([a, b, c].map((r) => r.spools[0]?.filamentKey)).toEqual([
      'spoolman:farm-a:spoolman-1:filament:7',
      'spoolman:farm-b:spoolman-1:filament:7',
      'spoolman:farm-a:spoolman-2:filament:7',
    ])
  })

  it('refuses a missing or ambiguous source identity', () => {
    const refusal = {
      ok: false,
      code: 'invalid-source',
      path: 'source',
      message: 'Identificação da fazenda ou do serviço Spoolman inválida.',
    }
    expect(
      normalizeSpoolmanInventory(
        snapshot({ source: { farmId: '', serviceId: 'spoolman-1' } }),
      ),
    ).toEqual(refusal)
    expect(
      normalizeSpoolmanInventory(
        snapshot({ source: { farmId: 'farm:a', serviceId: 'spoolman-1' } }),
      ),
    ).toEqual(refusal)
    expect(
      normalizeSpoolmanInventory(
        snapshot({ source: { farmId: 'a'.repeat(129), serviceId: 's' } }),
      ),
    ).toEqual(refusal)
  })

  it('cuts text at the source limits by code point', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({
        info: { version: 'v'.repeat(60) },
        filaments: [
          {
            id: 1,
            name: 'n'.repeat(250),
            vendor: { name: 'é'.repeat(201) },
            material: '🧵'.repeat(101),
          },
        ],
        spools: [{ id: 2, filament_id: 1, last_used: 't'.repeat(70) }],
      }),
    )
    if (!result.ok) throw new Error('expected success')
    expect(result.version).toBe('v'.repeat(50))
    expect(result.filaments[0]?.name).toBe('n'.repeat(200))
    expect(result.filaments[0]?.vendor).toBe('é'.repeat(200))
    expect(result.filaments[0]?.material).toBe('🧵'.repeat(100))
    expect(result.spools[0]?.lastUsed).toBe('t'.repeat(64))
  })

  it('reports no version for a non-object info payload and reads archived only when true', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({
        info: ['0.22.1'],
        filaments: [{ id: 1 }],
        spools: [
          { id: 1, filament_id: 1, archived: true },
          { id: 2, filament_id: 1, archived: 'true' },
        ],
      }),
    )
    if (!result.ok) throw new Error('expected success')
    expect(result.version).toBeNull()
    expect(result.spools.map((s) => s.archived)).toEqual([true, false])
  })
})

describe('Spoolman extra text', () => {
  it('decodes JSON-encoded values and drops blank or bad ones', () => {
    expect(spoolmanExtraText({ extra: { k: '"  Generic PLA  "' } }, 'k')).toBe(
      'Generic PLA',
    )
    expect(spoolmanExtraText({ extra: { k: 'plain text' } }, 'k')).toBe(
      'plain text',
    )
    expect(spoolmanExtraText({ extra: { k: '"broken' } }, 'k')).toBeNull()
    expect(spoolmanExtraText({ extra: { k: '"   "' } }, 'k')).toBeNull()
    expect(spoolmanExtraText({ extra: { k: 12 } }, 'k')).toBeNull()
    expect(spoolmanExtraText({ extra: ['x'] }, '0')).toBeNull()
    expect(spoolmanExtraText({}, 'k')).toBeNull()
    expect(spoolmanExtraText({ extra: {} }, 'toString')).toBeNull()
    expect(
      spoolmanExtraText({ extra: { k: `"${'p'.repeat(210)}"` } }, 'k'),
    ).toBe('p'.repeat(200))
  })
})

describe('Spoolman currency', () => {
  it('reads a JSON-encoded three-letter code in upper case', () => {
    expect(
      spoolmanCurrency({ kind: 'payload', payload: { value: '"brl"' } }),
    ).toBe('BRL')
    expect(
      spoolmanCurrency({ kind: 'payload', payload: { value: ' usd ' } }),
    ).toBe('USD')
  })

  it('returns null when missing, unset or invalid', () => {
    expect(spoolmanCurrency({ kind: 'not-found' })).toBeNull()
    expect(
      spoolmanCurrency({
        kind: 'payload',
        payload: { is_set: false, value: '"BRL"' },
      }),
    ).toBeNull()
    expect(
      spoolmanCurrency({ kind: 'payload', payload: { value: '"R$"' } }),
    ).toBeNull()
    expect(
      spoolmanCurrency({ kind: 'payload', payload: { value: '"EURO"' } }),
    ).toBeNull()
    expect(
      spoolmanCurrency({ kind: 'payload', payload: { value: '"BRL' } }),
    ).toBeNull()
    expect(spoolmanCurrency({ kind: 'payload', payload: ['BRL'] })).toBeNull()
    expect(spoolmanCurrency({ kind: 'payload', payload: null })).toBeNull()
  })

  it('keeps an unknown currency in an otherwise valid snapshot', () => {
    const result = normalizeSpoolmanInventory(
      snapshot({ currency: { kind: 'not-found' } }),
    )
    expect(result).toMatchObject({ ok: true, currency: null })
  })
})
