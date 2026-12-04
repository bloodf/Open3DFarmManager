// SPDX-License-Identifier: AGPL-3.0-or-later
// Capture failures of the change observer (observe.ts). A storage read inside
// the farm's transaction can fail on its own (one savepoint per operation)
// while the mutation still commits, so what is queued then gets published.
// The repository is an in-memory double: no database, server or socket.
import { describe, expect, test } from 'vitest'
import type { SpoolFeedEvent } from '../../apps/farm/server/utils/spool-library/events.ts'
import { observeRepository } from '../../apps/farm/server/utils/spool-library/observe.ts'
import type {
  Result,
  Spool,
  SpoolExtraFieldDefinition,
  SpoolFilament,
  SpoolLibraryRepository,
  SpoolVendor,
} from '../../apps/farm/server/utils/spool-library/scope.ts'

const ok = <T>(value: T): Result<T> => ({ ok: true, value })
const unavailable = { ok: false, reason: 'storage-unavailable' } as const

const vendor: SpoolVendor = {
  id: 3,
  name: 'Maker',
  comment: null,
  emptySpoolWeight: null,
  externalId: null,
  extra: {},
  registeredAt: 1_000,
}
const filament: SpoolFilament = {
  id: 5,
  vendorId: vendor.id,
  name: 'Black',
  material: null,
  colorHex: null,
  multiColorHexes: null,
  multiColorDirection: null,
  articleNumber: null,
  settingsExtruderTemp: null,
  settingsBedTemp: null,
  density: 1.24,
  diameter: 1.75,
  weight: null,
  spoolWeight: null,
  price: null,
  comment: null,
  externalId: null,
  extra: {},
  registeredAt: 1_000,
}
const spool: Spool = {
  id: 7,
  filamentId: filament.id,
  initialWeight: null,
  spoolWeight: null,
  usedWeight: 0,
  price: null,
  location: null,
  lotNr: null,
  comment: null,
  archived: false,
  extra: {},
  registeredAt: 1_000,
  firstUsedAt: null,
  lastUsedAt: null,
}
const field = (key: string): SpoolExtraFieldDefinition => ({
  entityType: 'spool',
  key,
  name: key,
  fieldType: 'text',
  order: 0,
  unit: null,
  defaultValue: null,
  choices: null,
  multiChoice: false,
})

/** Only the repository members the exercised paths reach. */
function setup(filamentRow: SpoolFilament = filament) {
  const failing = { vendorRead: false, settingsRead: false }
  const stored = new Map<string, unknown>()
  const fields: SpoolExtraFieldDefinition[] = []
  // Storage clears a filament's reference when its vendor is deleted.
  let vendorDeleted = false
  const current = () =>
    vendorDeleted ? { ...filamentRow, vendorId: null } : filamentRow
  const repo = {
    farmId: 'farm',
    access: 'write',
    vendors: {
      get: async () => (failing.vendorRead ? unavailable : ok(vendor)),
      delete: async () => {
        vendorDeleted = true
        return ok(true)
      },
    },
    filaments: {
      list: async () => ok([current()]),
      get: async () => ok(current()),
      create: async () => ok(current()),
      update: async () => ok(current()),
    },
    spools: {
      get: async () => ok(spool),
      update: async () => ok(spool),
      delete: async () => ok(true),
    },
    extraFields: {
      list: async (entity: string) => ok(entity === 'spool' ? [...fields] : []),
      upsert: async (definition: SpoolExtraFieldDefinition) => {
        fields.push(definition)
        return ok(true)
      },
    },
    settings: {
      list: async () =>
        failing.settingsRead
          ? unavailable
          : ok([...stored].map(([key, value]) => ({ key, value }))),
      set: async (key: string, value: unknown) => {
        stored.set(key, value)
        return ok(true)
      },
      reset: async (key: string) => {
        stored.delete(key)
        return ok(true)
      },
    },
  }
  const events: SpoolFeedEvent[] = []
  const observed = observeRepository(
    repo as unknown as SpoolLibraryRepository,
    events,
    { now: () => 2_000 },
  )
  return { failing, events, observed }
}

const sent = (events: SpoolFeedEvent[]) =>
  events.map((event) => {
    const body = JSON.parse(event.text)
    return { type: body.type, pool: [...event.pool], payload: body.payload }
  })

describe('a vendor that cannot be read is unknown, not absent', () => {
  const mutations: [
    string,
    (repo: SpoolLibraryRepository) => Promise<Result<unknown>>,
  ][] = [
    [
      'filament create',
      (repo) => repo.filaments.create({ density: 1, diameter: 1 }),
    ],
    ['filament update', (repo) => repo.filaments.update(5, {})],
    ['spool update', (repo) => repo.spools.update(7, {})],
    ['spool delete', (repo) => repo.spools.delete(7)],
  ]
  test.each(mutations)(
    '%s keeps its result and announces no vendorless record',
    async (_name, run) => {
      const { failing, events, observed } = setup()
      failing.vendorRead = true
      expect((await run(observed)).ok).toBe(true)
      expect(events).toEqual([])
    },
  )

  test('a filament that really has no vendor is still announced', async () => {
    const { failing, events, observed } = setup({
      ...filament,
      vendorId: null,
    })
    failing.vendorRead = true
    await observed.spools.update(7, {})
    expect(sent(events)).toHaveLength(1)
    expect(sent(events)[0]!.payload.filament.id).toBe(filament.id)
    expect(sent(events)[0]!.payload.filament).not.toHaveProperty('vendor')
  })
})

test('an unreadable vendor does not hide that its filaments lost it', async () => {
  const { failing, events, observed } = setup()
  failing.vendorRead = true
  expect(await observed.vendors.delete(3)).toEqual(ok(true))
  // No snapshot of the vendor, so only its own event is skipped.
  expect(sent(events).map((e) => [e.type, e.pool])).toEqual([
    ['updated', ['filament', '5']],
  ])
})

describe('a superseded setting state is never left queued', () => {
  test('an uncapturable reset drops the earlier value of that setting only', async () => {
    const { failing, events, observed } = setup()
    await observed.settings.set('currency', 'USD')
    await observed.settings.set('round_prices', true)
    failing.settingsRead = true
    expect(await observed.settings.reset('currency')).toEqual(ok(true))
    expect(sent(events).map((e) => e.pool)).toEqual([
      ['setting', 'round_prices'],
    ])
  })

  test('an uncapturable registry step drops the partial registry', async () => {
    const { failing, events, observed } = setup()
    // A non-string stored value reads back as the live registry.
    await observed.settings.set('extra_fields_spool', [])
    await observed.extraFields.upsert(field('first'))
    expect(sent(events)[0]!.payload.setting.value).toContain('"first"')
    failing.settingsRead = true
    expect(await observed.extraFields.upsert(field('second'))).toEqual(ok(true))
    expect(events).toEqual([])
  })
})
