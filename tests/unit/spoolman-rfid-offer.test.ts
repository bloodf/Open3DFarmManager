// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { SpoolmanSpool } from '../../packages/connector/src/spoolman/read.ts'
import {
  offerRfidSpool,
  prepareRfidInventory,
  type OfferInput,
} from '../../packages/connector/src/spoolman/rfid-offer.ts'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const spool = (id: number, tag = '"04AA1122334455"', archived = false) =>
  SpoolmanSpool.parse({
    id,
    archived,
    extra: { tag },
    filament: { id: 1, name: 'PLA', extra: {} },
  })
const input = (changes: Partial<OfferInput> = {}): OfferInput => ({
  scope: { farmId: A, printerKey: 'printer', assignmentId: A, agentId: A },
  viewGeneration: 1,
  serviceId: A,
  slot: 'ams:0:1',
  observedAt: 1,
  inventoryObservedAt: 1,
  live: true,
  inventoryState: 'observed-exhaustive',
  moonrakerManaged: false,
  slots: ['ams:0:1'],
  identities: [{ field: 'tag_uid', literal: '04:aa:11:22:33:44:55' }],
  explicitSpoolId: null,
  inventory: [spool(17)],
  ...changes,
})
const refusal = (changes: Partial<OfferInput>, reason: string) => {
  expect(offerRfidSpool(input(changes))).toEqual({ kind: 'unresolved', reason })
  const source = input(changes)
  expect(prepareRfidInventory(source.inventory).offer(source)).toEqual({
    kind: 'unresolved',
    reason,
  })
}

describe('RFID offer', () => {
  it('preserves literal evidence and service-qualified scope', () => {
    const source = input()
    const before = structuredClone(source)
    const result = offerRfidSpool(source)
    expect(result).toEqual({
      kind: 'offer',
      scope: source.scope,
      viewGeneration: 1,
      serviceId: A,
      slot: 'ams:0:1',
      spoolId: 17,
      observedAt: 1,
      inventoryObservedAt: 1,
      evidence: [
        {
          field: 'tag_uid',
          literal: '04:aa:11:22:33:44:55',
          canonical: ['04AA1122334455'],
        },
      ],
    })
    expect(source).toEqual(before)
    expect(offerRfidSpool(input({ serviceId: B }))).toMatchObject({
      kind: 'offer',
      serviceId: B,
      spoolId: 17,
    })
    expect(result.kind === 'offer' && result.scope).not.toBe(source.scope)
  })
  it('does not require atomic proof or accept the old state as authority', () => {
    expect(offerRfidSpool(input())).toMatchObject({
      kind: 'offer',
      spoolId: 17,
    })
    // @ts-expect-error Legacy input must also be refused at runtime.
    refusal({ inventoryState: 'complete-current' }, 'inventory')
  })
  it('converts U1 bytes and preserves them on the exact reported slot', () => {
    const bytes = [4, 170, 17, 34, 51, 68, 85]
    const result = offerRfidSpool(
      input({
        slot: 'extruder2',
        slots: ['extruder2'],
        identities: [{ field: 'CARD_UID', literal: bytes }],
      }),
    )
    expect(result).toMatchObject({
      kind: 'offer',
      slot: 'extruder2',
      spoolId: 17,
      evidence: [{ literal: bytes, canonical: ['04AA1122334455'] }],
    })
    if (result.kind === 'offer')
      expect(result.evidence[0]?.literal).not.toBe(bytes)
    refusal(
      { identities: [{ field: 'CARD_UID', literal: [0, 0, 0, 0] }] },
      'unknown',
    )
  })
  it('never treats numeric selections, empty or zero tags as identity', () => {
    for (const literal of ['17', '', '00000000', 'invalid', '123'])
      refusal(
        { identities: [{ field: 'tag_uid', literal }], explicitSpoolId: 17 },
        'unknown',
      )
    refusal({ identities: [], explicitSpoolId: 17 }, 'unknown')
  })
  it('handles ambiguity, archive and duplicate ids', () => {
    refusal({ inventory: [spool(17), spool(18)] }, 'ambiguous')
    refusal({ inventory: [spool(17, '04AA1122334455', true)] }, 'archived')
    expect(
      offerRfidSpool(
        input({ inventory: [spool(17, '04AA1122334455', true), spool(18)] }),
      ),
    ).toMatchObject({ kind: 'offer', spoolId: 18 })
    refusal({ inventory: [spool(17), spool(17)] }, 'inventory')
  })
  it('requires every usable identity to match the same row', () => {
    const identities = [
      { field: 'tray_uuid' as const, literal: 'AABBCCDDEEFF0011' },
      { field: 'tag_uid' as const, literal: '04BB1122334455' },
    ]
    const inventory = [
      spool(17, 'AABBCCDDEEFF0011'),
      spool(18, '04BB1122334455'),
    ]
    refusal({ identities, inventory }, 'conflicting-identity')
    refusal({ identities, inventory: [inventory[0]!] }, 'conflicting-identity')
    refusal(
      { identities: [identities[0]!], inventory, explicitSpoolId: 18 },
      'conflicting-identity',
    )
    const same = [
      { field: 'tray_uuid' as const, literal: '04AA1122334455' },
      { field: 'tag_uid' as const, literal: '04:aa:11:22:33:44:55' },
    ]
    expect(
      offerRfidSpool(
        input({
          identities: same,
          inventory: [
            spool(17),
            ...Array.from({ length: 8 }, (_, i) => spool(18 + i, '12345678')),
          ],
        }),
      ),
    ).toMatchObject({ kind: 'offer', spoolId: 17 })
    refusal(
      { identities: [{ field: 'tag_uid', literal: 'ABCDEF123456' }] },
      'unknown',
    )
  })
  it('uses primary tag before fallback spool and filament extras, never vendor', () => {
    const base = spool(17, 'AABBCCDDEEFF0011')
    const fallback = { ...base, extra: { tag: '', other: '04AA1122334455' } }
    expect(offerRfidSpool(input({ inventory: [fallback] }))).toMatchObject({
      kind: 'offer',
      spoolId: 17,
    })
    expect(
      offerRfidSpool(
        input({
          inventory: [
            {
              ...base,
              extra: {},
              filament: { ...base.filament, extra: { x: '04AA1122334455' } },
            },
          ],
        }),
      ),
    ).toMatchObject({ kind: 'offer', spoolId: 17 })
    refusal(
      {
        inventory: [
          {
            ...fallback,
            extra: { tag: 'AABBCCDDEEFF0011', x: '04AA1122334455' },
          },
        ],
      },
      'unknown',
    )
    refusal(
      {
        inventory: [
          {
            ...base,
            extra: {},
            filament: {
              ...base.filament,
              extra: {},
              vendor: {
                id: 1,
                name: 'vendor',
                extra: { tag: '04AA1122334455' },
              },
            },
          },
        ],
      },
      'unknown',
    )
    refusal({ identities: [] }, 'unknown')
  })
  it('rejects stale scope, slots, inventory and invalid bounds', () => {
    for (const state of ['stale', 'incomplete', 'unavailable'] as const)
      refusal({ inventoryState: state }, 'inventory')
    refusal({ live: false }, 'observation')
    refusal({ serviceId: 'bad' }, 'inventory')
    refusal(
      { scope: { farmId: A, printerKey: '', assignmentId: A, agentId: A } },
      'observation',
    )
    refusal(
      {
        scope: {
          farmId: A,
          printerKey: 'printer',
          assignmentId: 'bad',
          agentId: A,
        },
      },
      'observation',
    )
    refusal(
      {
        scope: {
          farmId: A,
          printerKey: 'printer',
          assignmentId: A,
          agentId: 'bad',
        },
      },
      'observation',
    )
    refusal({ inventoryObservedAt: -1 }, 'inventory')
    refusal({ slot: '1' }, 'slot')
    refusal({ slots: ['ams:0:1', 'ams:0:1'] }, 'slot')
    refusal({ moonrakerManaged: true }, 'moonraker')
    for (const changes of [
      { viewGeneration: -1 },
      { observedAt: NaN },
      { explicitSpoolId: 0 },
      {
        scope: { farmId: 'bad', printerKey: 'p', assignmentId: A, agentId: A },
      },
      { identities: [{ field: 'tag_uid' as const, literal: 'a'.repeat(65) }] },
      {
        identities: [
          { field: 'CARD_UID' as const, literal: Array(65).fill(1) },
        ],
      },
    ])
      refusal(changes, 'observation')
  })
})

it('prepared lookup preserves literal matching, archive and alias deduplication', () => {
  const source = input({
    inventory: [spool(17), spool(18, '04AA1122334455', true)],
  })
  const prepared = prepareRfidInventory(source.inventory)
  expect(prepared.offer(source)).toEqual(offerRfidSpool(source))
  expect(prepared.offer(source)).toMatchObject({
    kind: 'offer',
    spoolId: 17,
    evidence: [
      {
        field: 'tag_uid',
        literal: '04:aa:11:22:33:44:55',
        canonical: ['04AA1122334455'],
      },
    ],
  })
  expect(prepared.row(17)).toEqual(spool(17))
  expect(
    prepareRfidInventory([spool(1), spool(2), spool(3)]).offer(source),
  ).toEqual({ kind: 'unresolved', reason: 'ambiguous' })
})
it('rejects row and byte overbudget preparations in full, never a usable prefix', () => {
  const tooMany = Array.from({ length: 10_001 }, (_, i) =>
    spool(i + 1, i === 0 ? '04AA1122334455' : '12345678'),
  )
  const source = input({ inventory: tooMany })
  expect(prepareRfidInventory(tooMany).offer(source)).toEqual({
    kind: 'unresolved',
    reason: 'inventory',
  })
  expect(prepareRfidInventory(tooMany).row(1)).toBeUndefined()
  const large = Array.from({ length: 1100 }, (_, i) => ({
    ...spool(i + 1),
    extra: { tag: '04AA1122334455', text: 'x'.repeat(4096) },
  }))
  expect(prepareRfidInventory(large).offer(source)).toEqual({
    kind: 'unresolved',
    reason: 'inventory',
  })
  expect(prepareRfidInventory(large).row(1)).toBeUndefined()
})

it.each([-1, 260, 1.5, NaN, Infinity, -Infinity])(
  'refuses invalid CARD_UID byte %s before canonicalization',
  (byte) => {
    refusal(
      {
        identities: [
          { field: 'CARD_UID', literal: [byte, 170, 17, 34, 51, 68, 85] },
        ],
      },
      'observation',
    )
  },
)
it.each(['invalid', '123', 'GGGGGGGG', ':', '-'])(
  'retains unrecognized nonzero evidence %s as a conflict',
  (literal) => {
    refusal(
      { identities: [...input().identities, { field: 'tray_uuid', literal }] },
      'conflicting-identity',
    )
  },
)
it.each(['', '00000000', '00:00:00:00', '"00000000"'])(
  'allows known absent identity %s fallback',
  (literal) => {
    expect(
      offerRfidSpool(
        input({
          identities: [...input().identities, { field: 'tray_uuid', literal }],
        }),
      ),
    ).toMatchObject({ kind: 'offer', spoolId: 17 })
  },
)
