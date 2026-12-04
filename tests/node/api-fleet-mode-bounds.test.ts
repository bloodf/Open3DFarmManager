import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  changeFleetMode,
  fleetModeRequest,
  readFleetMode,
  type FleetModeRecord,
  type FleetModeRequest,
  type FleetModeStore,
} from '../../apps/farm/server/utils/integration-fleet-mode.ts'

const printerA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const printerB = 'abababab-abab-4bab-8bab-abababababab'
const printerC = 'acacacac-acac-4cac-8cac-acacacacacac'
const printerD = 'adadadad-adad-4dad-8dad-adadadadadad'
const farmId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const otherFarmId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const appId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const otherAppId = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd'
const version = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const olderVersion = 'fefefefe-fefe-4efe-8efe-fefefefefefe'
const unknownPrinter = 'aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae'
const now = 1700000000000

type Grant = IntegrationPrincipal['grants'][number]

function grant(overrides: Partial<Grant> = {}): Grant {
  return {
    id: 'grant-a',
    appId,
    farmId,
    printerAssignmentId: printerA,
    scopes: ['control:extended'],
    requiresApproval: false,
    createdAt: now,
    disabledAt: null,
    disabledReason: null,
    ...overrides,
  }
}

function caller(grants: Grant[] = [grant()]): IntegrationPrincipal {
  return { appId, scopes: ['control:extended'], grants }
}

// Synthetic observation; nothing here was captured from hardware.
const observation = {
  printerKey: 'sample',
  state: 'idle',
  progress: 0,
  observedAt: now,
  identity: {
    vendor: 'Klipper',
    model: 'Moonraker Generic',
    firmware: 'Moonraker 2.0.0',
  },
  controls: ['pause', 'resume', 'cancel', 'start_print'],
}

function row(
  overrides: Partial<IntegrationPrinterRow> = {},
): IntegrationPrinterRow {
  return {
    id: printerA,
    farmId,
    printerKey: 'sample',
    sandbox: true,
    observedAt: now,
    state: observation,
    ...overrides,
  }
}

function record(overrides: Partial<FleetModeRecord> = {}): FleetModeRecord {
  return {
    mode: 'maintenance',
    version,
    previousMode: 'in-service',
    appId,
    ...overrides,
  }
}

function memory(initial: Record<string, FleetModeRecord> = {}) {
  const records = new Map(Object.entries(initial))
  const reads: string[] = []
  const writes: Parameters<FleetModeStore['compareAndSet']>[0][] = []
  const store: FleetModeStore = {
    read: async (id) => {
      reads.push(id)
      return records.get(id) ?? null
    },
    compareAndSet: async (input) => {
      writes.push(input)
      if (
        (records.get(input.printerId)?.version ?? null) !==
        input.expectedVersion
      )
        return false
      records.set(input.printerId, input.next)
      return true
    },
  }
  return { store, records, reads, writes }
}

const reader =
  (...rows: IntegrationPrinterRow[]) =>
  async (id: string) =>
    rows.find((candidate) => candidate.id === id) ?? null

function setRequest(
  mode: 'in-service' | 'maintenance',
  expectedVersion: string | null = null,
  printerIds = [printerA],
): FleetModeRequest {
  return fleetModeRequest.parse({
    action: 'set',
    mode,
    targets: printerIds.map((printerId) => ({ printerId, expectedVersion })),
  })
}

const restoreRequest = fleetModeRequest.parse({
  action: 'restore',
  targets: [{ printerId: printerA, expectedVersion: version }],
})

test('invalid or missing request fields are rejected, not defaulted', () => {
  const target = { printerId: printerA, expectedVersion: null }
  const set = { action: 'set', mode: 'maintenance', targets: [target] }
  const restore = {
    action: 'restore',
    targets: [{ printerId: printerA, expectedVersion: version }],
  }
  assert.equal(fleetModeRequest.safeParse(set).success, true)
  assert.equal(fleetModeRequest.safeParse(restore).success, true)

  const invalid: unknown[] = [
    undefined,
    null,
    {},
    { ...set, action: undefined },
    { ...set, action: 'force' },
    { ...set, mode: undefined },
    ...[null, '', 'Maintenance', ' in-service', 'available', true].map(
      (mode) => ({ ...set, mode }),
    ),
    { ...restore, mode: 'in-service' },
    { ...set, targets: undefined },
    { ...set, targets: [] },
    { ...restore, targets: [] },
    { ...set, targets: [{ printerId: printerA }] },
    { ...set, targets: [{ expectedVersion: null }] },
    { ...set, targets: [{ ...target, printerId: 'all' }] },
    { ...set, targets: [{ ...target, printerId: `${printerA} ` }] },
    { ...set, targets: [{ ...target, expectedVersion: '' }] },
    { ...set, targets: [{ ...target, expectedVersion: '*' }] },
    { ...restore, targets: [{ printerId: printerA }] },
    { ...set, force: true },
    { ...set, targets: [{ ...target, requiresApproval: false }] },
    { ...restore, previousMode: 'in-service' },
  ]
  for (const body of invalid)
    assert.equal(
      fleetModeRequest.safeParse(body).success,
      false,
      JSON.stringify(body),
    )
})

test('a batch holds at most 50 targets and identifiers are canonicalized', () => {
  const targets = Array.from({ length: 51 }, (_, index) => ({
    printerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    expectedVersion: version.toUpperCase(),
  }))
  for (const body of [
    { action: 'set', mode: 'in-service' },
    { action: 'restore' },
  ]) {
    assert.equal(
      fleetModeRequest.safeParse({ ...body, targets: targets.slice(0, 50) })
        .success,
      true,
    )
    assert.equal(
      fleetModeRequest.safeParse({ ...body, targets }).success,
      false,
    )
  }
  assert.deepEqual(
    fleetModeRequest.parse({
      action: 'restore',
      targets: [
        {
          printerId: printerA.toUpperCase(),
          expectedVersion: version.toUpperCase(),
        },
      ],
    }),
    restoreRequest,
  )
})

test('a missing record reads as in service with no version', async () => {
  const { store } = memory()
  const principal = caller([grant({ scopes: ['printers:read'] })])
  assert.deepEqual(
    await readFleetMode(principal, reader(row()), store, printerA),
    {
      printerId: printerA,
      mode: 'in-service',
      label: 'Em serviço',
      version: null,
    },
  )
})

test('a stored mode is read without exposing its owner or history', async () => {
  const { store } = memory({ [printerA]: record() })
  const principal = caller([grant({ scopes: ['printers:read'] })])
  assert.deepEqual(
    await readFleetMode(principal, reader(row()), store, printerA),
    {
      printerId: printerA,
      mode: 'maintenance',
      label: 'Em manutenção',
      version,
    },
  )
})

test('reading requires a covering read grant before the store is touched', async () => {
  const { store, reads } = memory({ [printerA]: record() })
  for (const grants of [
    [],
    [grant()],
    [grant({ scopes: ['printers:read'], farmId: otherFarmId })],
    [grant({ scopes: ['printers:read'], printerAssignmentId: printerB })],
  ])
    assert.equal(
      await readFleetMode(caller(grants), reader(row()), store, printerA),
      null,
    )
  assert.equal(
    await readFleetMode(
      caller([grant({ scopes: ['printers:read'] })]),
      reader(),
      store,
      printerA,
    ),
    null,
  )
  assert.deepEqual(reads, [])
})

test('changing requires a covering control grant for set and restore', async () => {
  const { store, reads, writes } = memory({ [printerA]: record() })
  for (const request of [setRequest('in-service', version), restoreRequest]) {
    for (const grants of [
      [],
      [grant({ scopes: ['printers:read', 'control:basic'] })],
      [grant({ farmId: otherFarmId, printerAssignmentId: null })],
      [grant({ printerAssignmentId: printerB })],
    ])
      assert.equal(
        await changeFleetMode(
          caller(grants),
          reader(row()),
          store,
          request,
          now,
        ),
        null,
      )
  }
  assert.deepEqual(reads, [])
  assert.deepEqual(writes, [])
})

test('an approval-only grant cannot restore a printer to service', async () => {
  const { store, writes } = memory({ [printerA]: record() })
  assert.deepEqual(
    await changeFleetMode(
      caller([grant({ requiresApproval: true })]),
      reader(row()),
      store,
      restoreRequest,
      now,
    ),
    {
      data: [
        {
          printerId: printerA,
          outcome: 'denied',
          reason: 'approval-required',
        },
      ],
    },
  )
  assert.deepEqual(writes, [])
})

test('one permitted target does not extend permission to the rest of a batch', async () => {
  const { store, writes } = memory()
  const result = await changeFleetMode(
    caller([
      grant({ id: 'grant-c', printerAssignmentId: printerC }),
      grant({
        id: 'grant-b',
        printerAssignmentId: printerB,
        requiresApproval: true,
      }),
      grant({ id: 'grant-a' }),
    ]),
    // D exists without a grant; the unknown printer does not exist.
    reader(
      row(),
      row({ id: printerB }),
      row({ id: printerC }),
      row({ id: printerD }),
    ),
    store,
    setRequest('maintenance', null, [
      printerC,
      printerD,
      printerB,
      unknownPrinter,
      printerA,
    ]),
    now,
  )
  assert.deepEqual(
    result?.data.map((item) => [
      item.printerId,
      item.outcome,
      'reason' in item ? item.reason : item.mode,
    ]),
    [
      [printerC, 'applied', 'maintenance'],
      [printerD, 'denied', 'not-found'],
      [printerB, 'denied', 'approval-required'],
      [unknownPrinter, 'denied', 'not-found'],
      [printerA, 'applied', 'maintenance'],
    ],
  )
  // Writes use each target's own grant, in a stable lock order.
  assert.deepEqual(
    writes.map(({ printerId, grantId }) => [printerId, grantId]),
    [
      [printerA, 'grant-a'],
      [printerC, 'grant-c'],
    ],
  )
})

test('a missing, invalid or untrustworthy observation blocks both actions', async () => {
  const cases: [string, Partial<IntegrationPrinterRow>][] = [
    ['no state', { state: null }],
    ['malformed state', { state: { ...observation, state: 'ready' } }],
    ['stale', { observedAt: now - 60_001 }],
    [
      'stale state time without a row time',
      {
        observedAt: null,
        state: { ...observation, observedAt: now - 60_001 },
      },
    ],
    ['older than the assignment', { assignedAt: now + 1 }],
    ['offline', { state: { ...observation, state: 'offline' } }],
    ['error', { state: { ...observation, state: 'error' } }],
  ]
  for (const request of [setRequest('in-service', version), restoreRequest])
    for (const [name, overrides] of cases) {
      const { store, writes } = memory({ [printerA]: record() })
      assert.deepEqual(
        await changeFleetMode(
          caller(),
          reader(row(overrides)),
          store,
          request,
          now,
        ),
        {
          data: [
            {
              printerId: printerA,
              outcome: 'denied',
              reason: 'observation-unavailable',
            },
          ],
        },
        name,
      )
      assert.deepEqual(writes, [], name)
    }
})

test('an observation exactly at the age and assignment limits is accepted', async () => {
  const { store } = memory()
  const observedAt = now - 60_000
  const result = await changeFleetMode(
    caller(),
    reader(row({ observedAt, assignedAt: observedAt })),
    store,
    setRequest('maintenance'),
    now,
  )
  assert.equal(result?.data[0]?.outcome, 'applied')
})

test('missing or unqualified capability evidence blocks both actions', async () => {
  const cases: [string, object][] = [
    ['no controls', { ...observation, controls: undefined }],
    ['no start control', { ...observation, controls: ['pause', 'resume'] }],
    ['no identity', { ...observation, identity: undefined }],
    [
      'unproven firmware',
      {
        ...observation,
        identity: { ...observation.identity, firmware: 'Moonraker 9.9.9' },
      },
    ],
  ]
  for (const request of [setRequest('in-service', version), restoreRequest])
    for (const [name, state] of cases) {
      const { store, writes } = memory({ [printerA]: record() })
      assert.deepEqual(
        await changeFleetMode(
          caller(),
          reader(row({ state })),
          store,
          request,
          now,
        ),
        {
          data: [
            {
              printerId: printerA,
              outcome: 'unsupported',
              reason: 'capability-unqualified',
            },
          ],
        },
        name,
      )
      assert.deepEqual(writes, [], name)
    }
})

test('a valid set records its previous mode and restore consumes it once', async () => {
  const { store, records } = memory()
  const change = (request: FleetModeRequest) =>
    changeFleetMode(caller(), reader(row()), store, request, now)

  const applied = await change(setRequest('maintenance'))
  const first = records.get(printerA)!
  assert.deepEqual(applied?.data, [
    {
      outcome: 'applied',
      printerId: printerA,
      mode: 'maintenance',
      label: 'Em manutenção',
      version: first.version,
    },
  ])
  assert.equal(first.previousMode, 'in-service')
  assert.equal(first.appId, appId)

  const restore = (expectedVersion: string) =>
    change(
      fleetModeRequest.parse({
        action: 'restore',
        targets: [{ printerId: printerA, expectedVersion }],
      }),
    )
  assert.equal((await restore(first.version))?.data[0]?.outcome, 'applied')
  const restored = records.get(printerA)!
  assert.equal(restored.mode, 'in-service')
  assert.equal(restored.previousMode, null)
  assert.notEqual(restored.version, first.version)

  assert.deepEqual((await restore(restored.version))?.data, [
    { printerId: printerA, outcome: 'denied', reason: 'not-reversible' },
  ])
  assert.equal(records.get(printerA), restored)
})

test('restore cannot undo another app, missing history or a missing record', async () => {
  const cases: [FleetModeRecord | undefined, string][] = [
    [record({ appId: otherAppId }), 'not-reversible'],
    [record({ previousMode: null }), 'not-reversible'],
    [undefined, 'version-conflict'],
  ]
  for (const [current, reason] of cases) {
    const { store, writes } = memory(current ? { [printerA]: current } : {})
    assert.deepEqual(
      await changeFleetMode(
        caller(),
        reader(row()),
        store,
        restoreRequest,
        now,
      ),
      { data: [{ printerId: printerA, outcome: 'denied', reason }] },
    )
    assert.deepEqual(writes, [])
  }
})

test('a null or outdated version cannot overwrite maintenance', async () => {
  for (const expectedVersion of [null, olderVersion]) {
    const { store, writes } = memory({ [printerA]: record() })
    assert.deepEqual(
      await changeFleetMode(
        caller(),
        reader(row()),
        store,
        setRequest('in-service', expectedVersion),
        now,
      ),
      {
        data: [
          {
            printerId: printerA,
            outcome: 'denied',
            reason: 'version-conflict',
          },
        ],
      },
    )
    assert.deepEqual(writes, [])
  }
})

test('setting the mode already in effect writes nothing', async () => {
  const cases: [Record<string, FleetModeRecord>, FleetModeRequest][] = [
    [{}, setRequest('in-service')],
    [{ [printerA]: record() }, setRequest('maintenance', version)],
  ]
  for (const [initial, request] of cases) {
    const { store, writes } = memory(initial)
    assert.deepEqual(
      await changeFleetMode(caller(), reader(row()), store, request, now),
      {
        data: [
          {
            printerId: printerA,
            outcome: 'denied',
            reason: 'mode-unchanged',
          },
        ],
      },
    )
    assert.deepEqual(writes, [])
  }
})

test('a refused write is reported as a conflict and is not retried', async () => {
  let writes = 0
  const result = await changeFleetMode(
    caller(),
    reader(row()),
    {
      read: async () => null,
      compareAndSet: async () => {
        writes += 1
        return false
      },
    },
    setRequest('maintenance'),
    now,
  )
  assert.deepEqual(result?.data, [
    { printerId: printerA, outcome: 'denied', reason: 'version-conflict' },
  ])
  assert.equal(writes, 1)
})

test('a store failure rejects the batch without a retry', async () => {
  for (const failing of ['read', 'compareAndSet'] as const) {
    const calls = { read: 0, compareAndSet: 0 }
    const fail = async (operation: keyof typeof calls) => {
      calls[operation] += 1
      if (operation === failing) throw new Error('synthetic store failure')
    }
    await assert.rejects(
      changeFleetMode(
        caller(),
        reader(row()),
        {
          read: async () => {
            await fail('read')
            return null
          },
          compareAndSet: async () => {
            await fail('compareAndSet')
            return true
          },
        },
        setRequest('maintenance'),
        now,
      ),
      /synthetic store failure/,
    )
    assert.deepEqual(calls, {
      read: 1,
      compareAndSet: failing === 'read' ? 0 : 1,
    })
  }
})
