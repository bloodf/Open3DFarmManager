import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  historyRange,
  MAX_HISTORY_WINDOW_MS,
  OBSERVATION_FRESH_MS,
  projectHealth,
  projectHistory,
  projectTransitions,
} from '../../apps/farm/server/utils/integration-telemetry.ts'

const NOW = 10_000_000
const nonfinite = [Number.NaN, Infinity, -Infinity]

const assignment = {
  printerKey: 'sim',
  state: 'connected',
  lastSuccessAt: NOW,
  p50Ms: null,
  p95Ms: null,
  reconnects: 0,
  lastErrorCode: null,
}
const connector = {
  version: 'sim',
  uptimeMs: 1,
  queueBacklog: 0,
  storage: 'healthy',
  rtcScope: 'lan',
}
const health = (overrides: Record<string, unknown> = {}) => ({
  connector,
  printers: [{ ...assignment, ...overrides }],
})

const printing = (overrides: Record<string, unknown> = {}) => ({
  state: {
    printerKey: 'sim',
    state: 'printing',
    progress: 0.5,
    observedAt: 1000,
    ...overrides,
  },
})

test('heartbeat freshness ends just past the limit', () => {
  const at = (lastSeenAt: number) =>
    projectHealth({ lastSeenAt, health: health() }, 'sim', NOW)
  const edge = at(NOW - OBSERVATION_FRESH_MS)
  assert.equal(edge.connector, 'connected')
  assert.equal(edge.assignment, 'connected')
  assert.equal(edge.degraded, false)

  for (const lastSeenAt of [
    NOW - OBSERVATION_FRESH_MS - 1,
    NOW + 1,
    ...nonfinite,
  ]) {
    const result = at(lastSeenAt)
    assert.equal(result.connector, 'unknown', String(lastSeenAt))
    assert.equal(result.assignment, 'unknown', String(lastSeenAt))
    assert.equal(result.degraded, true)
    assert.deepEqual(result.reasons, ['connector-stale'])
  }
})

test('a nonfinite clock cannot make a heartbeat current', () => {
  for (const now of nonfinite) {
    const result = projectHealth(
      { lastSeenAt: NOW, health: health() },
      'sim',
      now,
    )
    assert.equal(result.connector, 'unknown', String(now))
    assert.equal(result.assignment, 'unknown', String(now))
    assert.equal(result.degraded, true)
  }
})

test('a connected assignment needs its own current success time', () => {
  const at = (lastSuccessAt: number | null) =>
    projectHealth(
      { lastSeenAt: NOW, health: health({ lastSuccessAt }) },
      'sim',
      NOW,
    )
  assert.equal(at(NOW - OBSERVATION_FRESH_MS).assignment, 'connected')

  for (const lastSuccessAt of [NOW - OBSERVATION_FRESH_MS - 1, NOW + 1, null]) {
    const result = at(lastSuccessAt)
    assert.equal(result.connector, 'connected')
    assert.equal(result.assignment, 'unknown', String(lastSuccessAt))
    assert.deepEqual(result.reasons, ['assignment-stale'])
  }
  assert.equal('assignmentObservedAt' in at(NOW + 1), false)
  assert.equal('assignmentObservedAt' in at(null), false)
})

test('malformed health refuses the whole report, including a connected entry', () => {
  const malformed: unknown[] = [
    undefined,
    null,
    'connected',
    {},
    { ...health(), ready: true },
    { connector, printers: [assignment, { printerKey: 'other' }] },
    { ...health(), connector: { ...connector, storage: 'ready' } },
    ...nonfinite.flatMap((value) => [
      { ...health(), connector: { ...connector, uptimeMs: value } },
      health({ lastSuccessAt: value }),
      health({ p50Ms: value }),
      health({ p95Ms: value }),
      health({ reconnects: value }),
    ]),
  ]
  for (const [index, value] of malformed.entries()) {
    const result = projectHealth({ lastSeenAt: NOW, health: value }, 'sim', NOW)
    assert.equal(result.assignment, 'unknown', `case ${index}`)
    assert.equal(result.degraded, true, `case ${index}`)
    assert.deepEqual(
      result.reasons,
      ['health-unavailable', 'assignment-unreported'],
      `case ${index}`,
    )
    assert.equal('assignmentObservedAt' in result, false, `case ${index}`)
  }
})

test('a missing heartbeat or unreported printer stays unknown', () => {
  assert.deepEqual(projectHealth(null, 'sim', NOW), {
    connector: 'unknown',
    assignment: 'unknown',
    degraded: true,
    reasons: ['connector-stale', 'health-unavailable'],
  })
  const other = projectHealth(
    { lastSeenAt: NOW, health: health() },
    'another',
    NOW,
  )
  assert.equal(other.assignment, 'unknown')
  assert.deepEqual(other.reasons, ['assignment-unreported'])
})

test('malformed or nonfinite states yield only a gap and no metrics', () => {
  const malformed: unknown[] = [
    null,
    undefined,
    7,
    'printing',
    {},
    { state: null },
    printing({ state: 'ready' }),
    printing({ progress: undefined }),
    printing({ progress: 1.01 }),
    printing({ ready: true }),
    printing({ observedAt: -1 }),
    printing({ observedAt: '1000' }),
    ...nonfinite.flatMap((value) => [
      printing({ observedAt: value }),
      printing({ progress: value }),
      printing({ toolTemperatureCelsius: value }),
      printing({ bedTemperatureCelsius: value }),
      printing({ chamberTemperatureCelsius: value }),
      printing({ chamberTargetCelsius: value }),
      printing({ toolTargetsCelsius: [{ tool: 0, target: value }] }),
      printing({ fans: { chamber: value } }),
      printing({ printDuration: value }),
      printing({ runEnergyWh: value }),
    ]),
  ]
  for (const [index, payload] of malformed.entries())
    assert.deepEqual(
      projectHistory([payload], 0, 5000),
      { metrics: [], intervals: [{ from: 0, until: 5000, state: 'gap' }] },
      `case ${index}`,
    )
})

test('an expired or later observation cannot describe the window', () => {
  const since = 1000 + OBSERVATION_FRESH_MS
  const until = since + 5000
  const gap = {
    metrics: [],
    intervals: [{ from: since, until, state: 'gap' }],
  }
  assert.deepEqual(projectHistory([printing()], since, until), gap)
  for (const observedAt of [until, until + 1])
    assert.deepEqual(
      projectHistory([printing({ observedAt })], since, until),
      gap,
    )
})

test('an unknown observation ends an earlier printing interval', () => {
  const result = projectHistory(
    [
      printing({
        state: 'unknown',
        progress: undefined,
        preformStatus: 'unrecognized',
        observedAt: 2000,
      }),
      printing(),
    ],
    1000,
    3000,
  )
  assert.deepEqual(result.intervals, [
    { from: 1000, until: 2000, state: 'printing' },
    { from: 2000, until: 3000, state: 'unknown' },
  ])
  assert.deepEqual(result.metrics, [
    { observedAt: 1000, progress: { value: 0.5, unit: 'ratio' } },
    { observedAt: 2000 },
  ])
})

test('transitions with malformed content are omitted', () => {
  const transition = (overrides: Record<string, unknown> = {}) => ({
    transition: {
      printerKey: 'sim',
      from: 'printing',
      to: 'idle',
      observedAt: 1000,
      ...overrides,
    },
  })
  assert.deepEqual(
    projectTransitions([
      null,
      'transition',
      {},
      { transition: null },
      transition({ to: 'ready' }),
      transition({ to: 'printing' }),
      transition({ reason: 'invented-reason' }),
      transition({ url: 'hidden' }),
      transition({ observedAt: -1 }),
      ...nonfinite.map((observedAt) => transition({ observedAt })),
    ]),
    { events: [], eventsTruncated: false },
  )
  const full = Array.from({ length: 500 }, () => transition())
  assert.equal(projectTransitions(full).events.length, 500)
  assert.equal(projectTransitions(full).eventsTruncated, false)
  const over = projectTransitions([...full, transition()])
  assert.equal(over.events.length, 500)
  assert.equal(over.eventsTruncated, true)
})

test('history queries refuse nonfinite, malformed and future bounds', () => {
  const range = (query: string) => historyRange(new URLSearchParams(query), NOW)
  for (const name of ['since', 'until', 'limit'])
    for (const value of [
      '',
      'NaN',
      'Infinity',
      '-1',
      '1e3',
      '1.5',
      '01',
      '9999999999999999',
    ])
      assert.equal(range(`${name}=${value}`), null, `${name}=${value}`)
  for (const query of [
    `until=${NOW + 1}`,
    'since=1000&until=1000',
    'since=1001&until=1000',
    'limit=0',
    'limit=501',
    'printer=sim',
  ])
    assert.equal(range(query), null, query)
})

test('history queries accept the exact window and page limits', () => {
  const now = MAX_HISTORY_WINDOW_MS + 1000
  const range = (query: string) => historyRange(new URLSearchParams(query), now)
  assert.deepEqual(range(`since=1000&until=${now}&limit=500`), {
    since: 1000,
    until: now,
    limit: 500,
  })
  assert.equal(range(`since=999&until=${now}`), null)
  assert.deepEqual(range(''), {
    since: now - 86_400_000,
    until: now,
    limit: 100,
  })
  assert.deepEqual(range('until=500&limit=1'), {
    since: 0,
    until: 500,
    limit: 1,
  })
})

test('a duplicated printer key projects an unavailable assignment', () => {
  const project = (printers: unknown[], lastSeenAt = NOW) =>
    projectHealth({ lastSeenAt, health: { connector, printers } }, 'sim', NOW)
  const offline = { ...assignment, state: 'offline', lastSuccessAt: NOW - 1 }
  const cases: [string, unknown[]][] = [
    ['connected then offline', [assignment, offline]],
    ['offline then connected', [offline, assignment]],
    ['identical entries', [assignment, { ...assignment }]],
  ]
  for (const [label, printers] of cases) {
    const result = project(printers)
    assert.deepEqual(
      result,
      {
        connector: 'connected',
        assignment: 'unknown',
        degraded: true,
        reasons: ['health-unavailable'],
        observedAt: NOW,
      },
      label,
    )
    assert.equal('assignmentObservedAt' in result, false, label)
  }

  const stale = project([assignment, offline], NOW - OBSERVATION_FRESH_MS - 1)
  assert.equal(stale.connector, 'unknown')
  assert.equal(stale.assignment, 'unknown')
  assert.deepEqual(stale.reasons, ['connector-stale', 'health-unavailable'])
  assert.equal('assignmentObservedAt' in stale, false)

  const degradedConnector = projectHealth(
    {
      lastSeenAt: NOW,
      health: {
        connector: { ...connector, storage: 'degraded', rtcScope: 'disabled' },
        printers: [offline, assignment],
      },
    },
    'sim',
    NOW,
  )
  assert.equal(degradedConnector.connector, 'connected')
  assert.equal(degradedConnector.assignment, 'unknown')
  assert.deepEqual(degradedConnector.reasons, [
    'health-unavailable',
    'rtc-disabled',
    'storage-degraded',
  ])
  assert.equal('assignmentObservedAt' in degradedConnector, false)
})

test('a duplicate key for another printer leaves this printer intact', () => {
  const other = { ...assignment, printerKey: 'other', state: 'offline' }
  const result = projectHealth(
    {
      lastSeenAt: NOW,
      health: { connector, printers: [other, assignment, { ...other }] },
    },
    'sim',
    NOW,
  )
  assert.deepEqual(result, {
    connector: 'connected',
    assignment: 'connected',
    degraded: false,
    reasons: [],
    observedAt: NOW,
    assignmentObservedAt: NOW,
  })
})

test('a single valid entry still projects its assignment', () => {
  const connected = projectHealth(
    { lastSeenAt: NOW, health: health() },
    'sim',
    NOW,
  )
  assert.deepEqual(connected, {
    connector: 'connected',
    assignment: 'connected',
    degraded: false,
    reasons: [],
    observedAt: NOW,
    assignmentObservedAt: NOW,
  })
  const offline = projectHealth(
    {
      lastSeenAt: NOW,
      health: health({ state: 'offline', lastSuccessAt: NOW - 1 }),
    },
    'sim',
    NOW,
  )
  assert.equal(offline.assignment, 'offline')
  assert.deepEqual(offline.reasons, ['printer-offline'])
  assert.equal(offline.assignmentObservedAt, NOW - 1)
})
