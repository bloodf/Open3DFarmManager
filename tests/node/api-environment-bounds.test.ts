import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  ENVIRONMENT_STALE_AFTER_MS,
  environmentForPrinter,
  listIntegrationEnvironment,
  observationIsStale,
} from '../../apps/farm/server/utils/integration-environment.ts'

const now = 1_800_000_000_000
const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const printerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const nonfinite = [Number.NaN, Infinity, -Infinity]

const reading = {
  printerKey: 'synthetic',
  state: 'idle',
  progress: 0,
  observedAt: now - 1_000,
  fans: { chamber: 40 },
  chamberTemperatureCelsius: 30,
}

function row(
  state: unknown,
  extra: Partial<IntegrationPrinterRow> = {},
): IntegrationPrinterRow {
  return {
    id: printerId,
    farmId,
    printerKey: 'synthetic',
    sandbox: true,
    state,
    observedAt: null,
    ...extra,
  }
}

const principal: IntegrationPrincipal = {
  appId: 'app',
  scopes: ['environment:read'],
  grants: [
    {
      id: 'grant',
      appId: 'app',
      farmId,
      printerAssignmentId: null,
      scopes: ['environment:read'],
      requiresApproval: false,
      createdAt: 0,
      disabledAt: null,
      disabledReason: null,
    },
  ],
}

const chamber = (state: unknown, at = now) =>
  environmentForPrinter(row(state), at).measurements.filter(
    (entry) => entry.kind === 'temperature' || entry.kind === 'air',
  )

const unknownChamber = (reason: string, lastObservedAt?: number) =>
  ['temperature', 'air'].map((kind) => ({
    kind,
    state: 'unknown',
    reason,
    ...(lastObservedAt === undefined ? {} : { lastObservedAt }),
  }))

test('a nonfinite clock or timestamp is never current', () => {
  for (const value of nonfinite) {
    assert.equal(observationIsStale(value, now), true, `observedAt ${value}`)
    assert.equal(observationIsStale(now, value), true, `now ${value}`)
    assert.equal(observationIsStale(value, value), true, `both ${value}`)
  }
  assert.equal(observationIsStale(now - ENVIRONMENT_STALE_AFTER_MS, now), false)
  assert.equal(
    observationIsStale(now - ENVIRONMENT_STALE_AFTER_MS - 1, now),
    true,
  )
})

test('freshness ends after the bound and a future timestamp is never current', () => {
  assert.equal(observationIsStale(now, now), false, 'equal time')
  assert.equal(observationIsStale(now - 60_000, now), false, 'exactly 60000ms')
  assert.equal(observationIsStale(now - 60_001, now), true, '60001ms')
  assert.equal(observationIsStale(now + 1, now), true, 'now + 1')
  assert.equal(observationIsStale(now + 60_000, now), true, 'now + 60000')
  assert.equal(
    observationIsStale(Number.MAX_SAFE_INTEGER, now),
    true,
    'far future',
  )
})

test('a reading from the future yields unknown measurements without values', () => {
  for (const observedAt of [now + 1, now + 60_000])
    assert.deepEqual(
      chamber({ ...reading, observedAt }),
      unknownChamber('stale', observedAt),
      `observedAt now + ${observedAt - now}`,
    )
  assert.deepEqual(chamber({ ...reading, observedAt: now }), [
    {
      kind: 'temperature',
      state: 'known',
      value: 30,
      unit: 'celsius',
      lastObservedAt: now,
    },
    {
      kind: 'air',
      state: 'known',
      value: 40,
      unit: 'percent',
      lastObservedAt: now,
    },
  ])
})

test('a nonfinite clock yields unknown measurements without values', () => {
  for (const value of nonfinite)
    assert.deepEqual(
      chamber(reading, value),
      unknownChamber('stale', reading.observedAt),
      `now ${value}`,
    )
})

test('an invalid reading rejects the whole state instead of reporting part of it', () => {
  const invalid: [string, unknown][] = [
    ...nonfinite.flatMap((value): [string, unknown][] => [
      [
        `temperature ${value}`,
        { ...reading, chamberTemperatureCelsius: value },
      ],
      [`fan ${value}`, { ...reading, fans: { chamber: value } }],
      [`observedAt ${value}`, { ...reading, observedAt: value }],
    ]),
    ['fan below range', { ...reading, fans: { chamber: -1 } }],
    ['fan above range', { ...reading, fans: { chamber: 101 } }],
    ['fractional fan', { ...reading, fans: { chamber: 40.5 } }],
    ['text temperature', { ...reading, chamberTemperatureCelsius: '30' }],
    ['null temperature', { ...reading, chamberTemperatureCelsius: null }],
    ['negative observedAt', { ...reading, observedAt: -1 }],
    ['missing observedAt', { ...reading, observedAt: undefined }],
    ['unrecognised state', { ...reading, state: 'ready' }],
    ['unrecognised field', { ...reading, humidityPercent: 50 }],
    ['no state', null],
    ['text state', 'idle'],
  ]
  for (const [label, state] of invalid)
    assert.deepEqual(
      chamber(state),
      unknownChamber('never-observed'),
      `${label}`,
    )
})

test('either offline signal hides a recent reading', () => {
  const linkHealth = {
    state: 'offline',
    lastSuccessAt: null,
    p50Ms: null,
    p95Ms: null,
    reconnects: 0,
    lastErrorCode: null,
  }
  for (const state of [
    { ...reading, state: 'offline' },
    { ...reading, linkHealth },
  ])
    assert.deepEqual(
      chamber(state),
      unknownChamber('offline', reading.observedAt),
    )
})

test('zero is a known reading and an absent one stays unsupported', () => {
  assert.deepEqual(
    chamber({
      ...reading,
      fans: { chamber: 0 },
      chamberTemperatureCelsius: undefined,
    }),
    [
      { kind: 'temperature', state: 'unsupported' },
      {
        kind: 'air',
        state: 'known',
        value: 0,
        unit: 'percent',
        lastObservedAt: reading.observedAt,
      },
    ],
  )
})

test('the row timestamp does not refresh an old reading, and empty labels are omitted', () => {
  const observedAt = now - ENVIRONMENT_STALE_AFTER_MS - 1
  const result = environmentForPrinter(
    row(
      { ...reading, observedAt },
      { observedAt: now, displayName: null, location: '' },
    ),
    now,
  )
  assert.equal('displayName' in result, false)
  assert.equal('location' in result, false)
  assert.deepEqual(result.measurements, [
    {
      kind: 'temperature',
      state: 'unknown',
      reason: 'stale',
      lastObservedAt: observedAt,
    },
    { kind: 'humidity', state: 'unsupported' },
    {
      kind: 'air',
      state: 'unknown',
      reason: 'stale',
      lastObservedAt: observedAt,
    },
    { kind: 'power', state: 'unsupported' },
  ])
})

function recordingReader(rows: IntegrationPrinterRow[] = []) {
  const calls: unknown[] = []
  return {
    calls,
    readPrinters: async (input: unknown) => {
      calls.push(input)
      return rows
    },
  }
}

const encode = (text: string) => Buffer.from(text).toString('base64url')

test('malformed queries are refused before any printer is read', async () => {
  const id = JSON.stringify(printerId)
  const cursors = [
    '',
    'a'.repeat(513),
    encode('null'),
    encode('[]'),
    encode('not json'),
    encode(`{"id":${id}}`),
    encode(`{"id":"x","snapshotAt":${now}}`),
    encode(`{"id":${id},"snapshotAt":"${now}"}`),
    encode(`{"id":${id},"snapshotAt":null}`),
    encode(`{"id":${id},"snapshotAt":1e999}`),
    encode(`{"id":${id},"snapshotAt":-1}`),
    encode(`{"id":${id},"snapshotAt":1.5}`),
    encode(`{"id":${id},"snapshotAt":9007199254740992}`),
  ]
  const queries = [
    ...cursors.map((cursor) => `cursor=${cursor}`),
    ...['', '01', '-1', '1.5', '1e2', '%2010', 'NaN', 'Infinity', '1000'].map(
      (limit) => `limit=${limit}`,
    ),
    'farmId=',
    `farmId=${farmId}&farmId=${farmId}`,
    'limit=1&limit=1',
    'cursor=a&cursor=a',
  ]
  const reader = recordingReader()
  for (const query of queries)
    assert.deepEqual(
      await listIntegrationEnvironment(
        principal,
        reader,
        new URLSearchParams(query),
        now,
      ),
      { error: 'invalid-request' },
      query,
    )
  assert.deepEqual(reader.calls, [])
})

test('limit bounds and the cursor snapshot reach the reader unchanged', async () => {
  const snapshotAt = now - 5_000
  const cursor = encode(
    JSON.stringify({ id: printerId.toUpperCase(), snapshotAt }),
  )
  const base = {
    farmIds: [farmId],
    farmWideFarmIds: [farmId],
    assignmentIds: [],
  }
  const reader = recordingReader()
  for (const query of ['', 'limit=1', 'limit=100', `cursor=${cursor}`])
    await listIntegrationEnvironment(
      principal,
      reader,
      new URLSearchParams(query),
      now,
    )
  assert.deepEqual(reader.calls, [
    { ...base, snapshotAt: now, limit: 51 },
    { ...base, snapshotAt: now, limit: 2 },
    { ...base, snapshotAt: now, limit: 101 },
    { ...base, afterId: printerId, snapshotAt, limit: 51 },
  ])
})

test('an old cursor snapshot does not make an old reading current', async () => {
  const observedAt = now - ENVIRONMENT_STALE_AFTER_MS - 1
  const cursor = encode(JSON.stringify({ id: farmId, snapshotAt: observedAt }))
  const result = await listIntegrationEnvironment(
    principal,
    recordingReader([row({ ...reading, observedAt })]),
    new URLSearchParams(`cursor=${cursor}`),
    now,
  )
  assert.ok('data' in result && result.data)
  assert.deepEqual(
    result.data[0]?.measurements
      .filter((entry) => entry.kind === 'air')
      .map((entry) => entry.state),
    ['unknown'],
  )
  assert.equal(result.nextCursor, null)
})
