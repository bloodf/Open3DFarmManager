// SPDX-License-Identifier: AGPL-3.0-or-later
// Boundary coverage for the Connector's Spoolman inventory projection:
// service-scoped identity, stale mirrors, unavailable sources and the
// projection clamps that keep one odd spool from failing the whole mirror.
import { describe, expect, test } from 'vitest'
import {
  MAX_INVENTORY_SPOOLS,
  SPOOL_INVENTORY_STALE_MS,
} from '@open3dfarmmanager/farm-protocol'
import { parseSpoolmanSpoolInventory } from '../../packages/connector/src/spoolman/read.ts'
import {
  inventoryAt,
  summarizeSpoolman,
} from '../../packages/connector/src/runtime/spool-inventory.ts'
import type { SpoolmanSnapshot } from '../../packages/connector/src/runtime/spoolman-provider.ts'

const farmId = '00000000-0000-4000-8000-000000000001'
const serviceA = '00000000-0000-4000-8000-000000000002'
const serviceB = '00000000-0000-4000-8000-000000000003'

type SpoolWire = {
  id: number
  filament: {
    id: number
    name?: string
    material?: string
    color_hex?: string
  }
  archived: boolean
  remaining_weight?: number | null
  initial_weight?: number | null
  location?: string
}

function spool(over: Partial<SpoolWire> = {}): SpoolWire {
  return {
    id: 1,
    filament: { id: 1, name: 'PLA', material: 'PLA' },
    archived: false,
    ...over,
  }
}

/** A mirror the Connector could have read from the given Spoolman service. */
function mirror(
  spools: SpoolWire[],
  options: {
    serviceId?: string
    kind?: SpoolmanSnapshot['kind']
    ageMs?: number | null
  } = {},
): SpoolmanSnapshot {
  const serviceId = options.serviceId ?? serviceA
  const inventory = parseSpoolmanSpoolInventory(
    [{ wire: JSON.stringify(spools), offset: 0, observedAt: 1_000 }],
    { farmId, serviceId, limit: 200 },
  )
  const ageMs = 'ageMs' in options ? options.ageMs : 0
  return {
    kind: options.kind ?? 'observed',
    inventory,
    ageMs: ageMs ?? null,
  }
}

/** The projection a caller must never receive as null. */
function projected(snapshot: SpoolmanSnapshot) {
  const summary = summarizeSpoolman(snapshot)
  if (!summary) throw new Error('Expected the mirror to project')
  return summary
}

describe('inventory identity', () => {
  test('scopes the projected inventory to the service that observed it', () => {
    const first = projected(mirror([spool({ id: 7 })], { serviceId: serviceA }))
    const second = projected(
      mirror([spool({ id: 7 })], { serviceId: serviceB }),
    )
    expect(first.serviceId).toBe(serviceA)
    expect(second.serviceId).toBe(serviceB)
    const projectedFirst = inventoryAt(first, 0, 10_000)
    const projectedSecond = inventoryAt(second, 0, 10_000)
    expect(projectedFirst.serviceId).toBe(serviceA)
    expect(projectedSecond.serviceId).toBe(serviceB)
    // The same numeric spool id belongs to two different services.
    expect(projectedFirst.spools[0]?.spoolId).toBe(7)
    expect(projectedSecond.spools[0]?.spoolId).toBe(7)
  })

  test('keeps the service identity across an elapsed refresh', () => {
    const summary = projected(mirror([spool()], { serviceId: serviceB }))
    const refreshed = inventoryAt(summary, 1_500, 10_000)
    expect(refreshed.serviceId).toBe(serviceB)
    expect(refreshed.spools[0]?.spoolId).toBe(1)
  })

  test('never reorders the mirror it was given', () => {
    const snapshot = mirror([
      spool({ id: 3 }),
      spool({ id: 1, archived: true }),
      spool({ id: 2 }),
    ])
    const given = snapshot.inventory?.items.map((item) => item.id)
    const summary = projected(snapshot)
    expect(snapshot.inventory?.items.map((item) => item.id)).toEqual(given)
    expect(summary.spools.map((entry) => entry.spoolId)).toEqual([2, 3, 1])
  })
})

describe('unavailable source', () => {
  test('an unavailable source projects nothing at all', () => {
    const unavailable: SpoolmanSnapshot = {
      kind: 'unavailable',
      inventory: null,
      ageMs: null,
    }
    expect(summarizeSpoolman(unavailable)).toBeNull()
  })

  test('evidence the source cannot date is not projected', () => {
    expect(summarizeSpoolman(mirror([spool()], { ageMs: null }))).toBeNull()
  })

  test('distinguishes an unavailable source from a stale mirror', () => {
    const unavailable: SpoolmanSnapshot = {
      kind: 'unavailable',
      inventory: null,
      ageMs: null,
    }
    const stale = projected(mirror([spool()], { kind: 'stale', ageMs: 45_000 }))
    // Unavailable means no mirror to send; stale means the last good one, marked.
    expect(summarizeSpoolman(unavailable)).toBeNull()
    const sent = inventoryAt(stale, 0, 100_000)
    expect(sent.stale).toBe(true)
    expect(sent.spools).toHaveLength(1)
    expect(sent.serviceId).toBe(serviceA)
  })
})

describe('stale mirrors', () => {
  test('an observed mirror turns stale exactly at the freshness boundary', () => {
    const fresh = projected(
      mirror([spool()], { ageMs: SPOOL_INVENTORY_STALE_MS - 1 }),
    )
    const expired = projected(
      mirror([spool()], { ageMs: SPOOL_INVENTORY_STALE_MS }),
    )
    expect(inventoryAt(fresh, 0, 1_000_000).stale).toBe(false)
    expect(inventoryAt(expired, 0, 1_000_000).stale).toBe(true)
  })

  test('counts the Connector elapsed time toward the mirror age', () => {
    const summary = projected(mirror([spool()], { ageMs: 1_000 }))
    const justFresh = inventoryAt(summary, 0, 100_000)
    const justStale = inventoryAt(
      summary,
      SPOOL_INVENTORY_STALE_MS - 1_000,
      100_000,
    )
    expect(justFresh.observedAt).toBe(99_000)
    expect(justFresh.stale).toBe(false)
    expect(justStale.stale).toBe(true)
    expect(justStale.observedAt).toBe(100_000 - SPOOL_INVENTORY_STALE_MS)
  })

  test('never rewinds the mirror age when the monotonic clock goes backwards', () => {
    const summary = projected(mirror([spool()], { ageMs: 5_000 }))
    const rewound = inventoryAt(summary, -10_000, 100_000)
    expect(rewound.observedAt).toBe(95_000)
    expect(rewound.stale).toBe(false)
  })

  test('never reports an observation from before the epoch', () => {
    const summary = projected(mirror([spool()], { ageMs: 5_000 }))
    expect(inventoryAt(summary, 0, 1_000).observedAt).toBe(0)
  })
})

describe('projection safety', () => {
  test('keeps active spools ahead of archived ones when the cap bites', () => {
    const spools = Array.from({ length: 12 }, (_, index) =>
      spool({
        id: index + 1,
        // The active spools carry the highest ids on purpose.
        archived: index < 10,
      }),
    )
    const summary = projected(mirror(spools))
    expect(summary.total).toBe(12)
    expect(summary.spools).toHaveLength(MAX_INVENTORY_SPOOLS)
    expect(summary.spools.map((entry) => entry.spoolId)).toEqual([
      11,
      12,
      ...Array.from(
        { length: MAX_INVENTORY_SPOOLS - 2 },
        (_, index) => index + 1,
      ),
    ])
  })

  test('shrinks the list for the frame cap without lying about the total', () => {
    const spools = Array.from({ length: MAX_INVENTORY_SPOOLS }, (_, index) =>
      spool({ id: index + 1 }),
    )
    const summary = projected(mirror(spools))
    const shrunk = inventoryAt(summary, 0, 100_000, 3)
    expect(shrunk.spools.map((entry) => entry.spoolId)).toEqual([1, 2, 3])
    expect(shrunk.total).toBe(MAX_INVENTORY_SPOOLS)
    const emptied = inventoryAt(summary, 0, 100_000, 0)
    expect(emptied.spools).toEqual([])
    expect(emptied.total).toBe(MAX_INVENTORY_SPOOLS)
  })

  test('clamps an out-of-range weight instead of failing the whole mirror', () => {
    const heavy = projected(
      mirror([spool({ remaining_weight: 5_000_000, initial_weight: 1_000 })]),
    )
    expect(heavy.spools[0]?.remainingGrams).toBe(1_000_000)
    const fractional = projected(
      mirror([spool({ remaining_weight: 1234.5, initial_weight: 1_000 })]),
    )
    expect(fractional.spools[0]?.remainingGrams).toBe(1235)
  })

  test('clips over-long text to the protocol limits', () => {
    const long = projected(
      mirror([
        spool({
          filament: { id: 1, name: 'N'.repeat(40), material: 'M'.repeat(20) },
          location: 'L'.repeat(40),
        }),
      ]),
    )
    expect(long.spools[0]?.name).toHaveLength(32)
    expect(long.spools[0]?.material).toHaveLength(16)
    expect(long.spools[0]?.location).toHaveLength(32)
  })

  test('never leaves half a surrogate pair at the cut', () => {
    const cut = projected(
      mirror([
        spool({
          filament: {
            id: 1,
            name: `${'Y'.repeat(31)}\u{1F600}`,
            material: 'PLA',
          },
        }),
      ]),
    )
    expect(cut.spools[0]?.name).toBe('Y'.repeat(31))
    const whole = projected(
      mirror([
        spool({
          filament: {
            id: 1,
            name: `${'Y'.repeat(30)}\u{1F600}`,
            material: 'PLA',
          },
        }),
      ]),
    )
    expect(whole.spools[0]?.name).toBe(`${'Y'.repeat(30)}\u{1F600}`)
  })

  test('keeps an unknown share unknown instead of fabricating an empty spool', () => {
    const unknown = projected(mirror([spool({ remaining_weight: 500 })]))
    expect(unknown.spools[0]?.remainingGrams).toBe(500)
    expect(unknown.spools[0]?.remainingPercent).toBeUndefined()
    const known = projected(
      mirror([spool({ remaining_weight: 500, initial_weight: 1_000 })]),
    )
    expect(known.spools[0]?.remainingPercent).toBe(50)
    const unweighed = projected(mirror([spool({ remaining_weight: null })]))
    expect(unweighed.spools[0]?.remainingGrams).toBeNull()
    expect(unweighed.spools[0]?.remainingPercent).toBeUndefined()
  })

  test('normalises the colour to lowercase six-digit hex', () => {
    const upper = projected(
      mirror([
        spool({ filament: { id: 1, name: 'PLA', color_hex: 'AABBCC' } }),
      ]),
    )
    expect(upper.spools[0]?.colorHex).toBe('aabbcc')
    const withAlpha = projected(
      mirror([
        spool({ filament: { id: 1, name: 'PLA', color_hex: 'AABBCCDD' } }),
      ]),
    )
    expect(withAlpha.spools[0]?.colorHex).toBe('aabbcc')
  })
})
