import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import {
  MAX_SILENCE_MS,
  parseAlertAction,
  recordObservedAlerts,
} from '../../apps/farm/server/utils/integration-alerts.ts'

const farmA = '00000000-0000-4000-8000-00000000000a'
const farmB = '00000000-0000-4000-8000-00000000000b'
const agent = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const otherAgent = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printerA = '11111111-1111-4111-8111-111111111111'
const printerB = '22222222-2222-4222-8222-222222222222'
const observedAt = 1_800_000_000_000

type Assignment = {
  id: string
  farmId: string
  agentId: string
  printerKey: string
  createdAt: number
}
type Statement = { verb: string; text: string; values: unknown[] }
type Alert = { id: string; kind: string; label: string; message: string }

const assignmentA: Assignment = {
  id: printerA,
  farmId: farmA,
  agentId: agent,
  printerKey: 'shared-key',
  createdAt: observedAt - 1,
}
const assignmentB: Assignment = { ...assignmentA, id: printerB, farmId: farmB }

/**
 * In-process transaction double. The assignment lookup answers only from the
 * values bound to it; revocation and conflict handling stay in SQL and are not
 * evaluated here.
 */
function transaction(assignments: Assignment[], resolvedCount = 0) {
  const statements: Statement[] = []
  const tx = Object.assign(
    async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const verb = parts[0]!.trim().split(/\s+/)[0]!
      // Placeholders are numbered as postgres binds them, so predicates can be
      // checked against the parameter they read.
      const text = parts
        .map((part, index) => (index ? `$${index}${part}` : part))
        .join('')
        .replace(/\s+/g, ' ')
      statements.push({ verb, text, values })
      if (verb === 'SELECT') {
        const [farmId, agentId, printerKey, at] = values
        return assignments.filter(
          (row) =>
            row.farmId === farmId &&
            row.agentId === agentId &&
            row.printerKey === printerKey &&
            row.createdAt <= (at as number),
        )
      }
      return Object.assign([], {
        count: verb === 'UPDATE' ? resolvedCount : 0,
      })
    },
    { json: (value: unknown) => value },
  )
  return { tx: tx as never, statements }
}

function printer(overrides: Partial<PrinterState> = {}): PrinterState {
  return {
    printerKey: 'shared-key',
    state: 'idle',
    progress: 0,
    observedAt,
    ...overrides,
  }
}

async function record(
  state: PrinterState,
  options: {
    scope?: { farmId: string; agentId: string }
    assignments?: Assignment[]
    resolvedCount?: number
  } = {},
) {
  const { tx, statements } = transaction(
    options.assignments ?? [assignmentA, assignmentB],
    options.resolvedCount,
  )
  await recordObservedAlerts(
    tx,
    options.scope ?? { farmId: farmA, agentId: agent },
    state,
  )
  const insert = statements.find((entry) => entry.verb === 'INSERT')
  const update = statements.find((entry) => entry.verb === 'UPDATE')
  return {
    statements,
    verbs: statements.map((entry) => entry.verb),
    insert,
    update,
    inserted: (insert?.values.find(
      (value) => Array.isArray(value) && typeof value[0] === 'object',
    ) ?? []) as Alert[],
    keptKeys: update?.values.find((value) => Array.isArray(value)) as
      string[] | undefined,
  }
}

test('writes are bound only to the assignment of the reporting farm', async () => {
  for (const [farmId, own, foreign] of [
    [farmA, printerA, printerB],
    [farmB, printerB, printerA],
  ] as const) {
    const result = await record(printer({ state: 'error' }), {
      scope: { farmId, agentId: agent },
      resolvedCount: 1,
    })
    assert.deepEqual(result.verbs, ['SELECT', 'UPDATE', 'INSERT', 'DELETE'])
    for (const statement of result.statements.slice(1)) {
      assert.ok(statement.values.includes(own))
      assert.ok(!JSON.stringify(statement.values).includes(foreign))
    }
    assert.deepEqual(
      result.inserted.map((alert) => alert.id),
      [`${own}:error`],
    )
    assert.deepEqual(result.keptKeys, [`${own}:error`])
  }
})

test('nothing is written without a matching assignment for the observation', async () => {
  const cases: Array<Parameters<typeof record>> = [
    [printer({ state: 'error' }), { assignments: [] }],
    [printer({ state: 'error' }), { assignments: [assignmentB] }],
    [
      printer({ state: 'error' }),
      { scope: { farmId: farmA, agentId: otherAgent } },
    ],
    [printer({ state: 'error', printerKey: 'unassigned-key' })],
    // Observed before this assignment existed: belongs to an earlier owner.
    [
      printer({ state: 'error' }),
      { assignments: [{ ...assignmentA, createdAt: observedAt + 1 }] },
    ],
  ]
  for (const [state, options] of cases) {
    const result = await record(state, { ...options, resolvedCount: 1 })
    assert.deepEqual(result.verbs, ['SELECT'])
  }
  const atCreation = await record(printer({ state: 'error' }), {
    assignments: [{ ...assignmentA, createdAt: observedAt }],
  })
  assert.equal(atCreation.inserted.length, 1)
})

test('exported alerts carry fixed copy and no printer-provided strings', async () => {
  const result = await record(
    printer({
      state: 'error',
      filename: 'leak-filename.gcode',
      statusReason: 'printer-fault',
      statusMessage: 'leak-status',
      materials: [{ slot: 'leak-slot', remainingPercent: 1 }],
      firmware: { updateAvailable: true, latest: 'leak-version' },
    }),
  )
  assert.deepEqual(result.inserted, [
    {
      id: `${printerA}:error`,
      kind: 'error',
      label: 'Erro',
      message: 'Impressora em estado de erro.',
    },
    {
      id: `${printerA}:low-slot`,
      kind: 'low-slot',
      label: 'Filamento abaixo de 10%',
      message: 'Filamento abaixo de 10%',
    },
    {
      id: `${printerA}:firmware-update`,
      kind: 'firmware-update',
      label: 'Atualização de firmware',
      message: 'Atualização de firmware',
    },
  ])
  assert.doesNotMatch(
    JSON.stringify(result.statements.map((entry) => entry.values)),
    /leak-/,
  )

  for (const state of [
    printer({ state: 'paused', filename: 'leak-paused.gcode' }),
    printer({
      lastJob: {
        outcome: 'completed',
        filename: 'leak-finished.gcode',
        endedAt: observedAt,
      },
    }),
  ]) {
    const { inserted } = await record(state)
    assert.equal(inserted.length, 1)
    assert.equal(inserted[0]!.message, inserted[0]!.label)
  }
})

test('absent or non-alarming optional fields raise no alert', async () => {
  const quiet: PrinterState[] = [
    printer(),
    printer({ state: 'printing', progress: 0.5 }),
    printer({ state: 'unknown' }),
    printer({ materials: [] }),
    printer({ materials: [{ slot: 'external' }] }),
    printer({ materials: [{ slot: 'external', remainingPercent: 10 }] }),
    printer({ firmware: {} }),
    printer({ firmware: { current: '1.0', latest: '2.0' } }),
    printer({ firmware: { latest: '2.0', updateAvailable: false } }),
    printer({ lastJob: { outcome: 'cancelled', endedAt: observedAt } }),
    printer({ lastJob: { outcome: 'failed', endedAt: observedAt } }),
    printer({
      state: 'printing',
      lastJob: { outcome: 'completed', endedAt: observedAt },
    }),
    printer({ alarms: { printError: null, hmsCount: null, hmsCode: null } }),
  ]
  for (const state of quiet) {
    const result = await record(state)
    assert.deepEqual(result.verbs, ['SELECT', 'UPDATE'], JSON.stringify(state))
    assert.deepEqual(result.keptKeys, [])
  }
  for (const remainingPercent of [0, 9.999]) {
    const { inserted } = await record(
      printer({ materials: [{ slot: 'external', remainingPercent }] }),
    )
    assert.deepEqual(
      inserted.map((alert) => alert.kind),
      ['low-slot'],
    )
  }
})

test('an offline report raises only the offline alert and tells resolution it is offline', async () => {
  for (const [statusReason, label] of [
    [undefined, 'Offline'],
    ['client-certificate-missing', 'Certificado ausente'],
  ] as const) {
    const result = await record(
      printer({ state: 'offline', progress: undefined, statusReason }),
    )
    assert.deepEqual(result.inserted, [
      {
        id: `${printerA}:offline-or-stale`,
        kind: 'offline-or-stale',
        label,
        message: label,
      },
    ])
    // Resolution needs the reported state to keep earlier alarms open.
    assert.ok(result.update!.values.includes('offline'))
    assert.ok(result.insert!.values.includes(observedAt))
  }
})

test('history is pruned only after an alert was resolved', async () => {
  const unchanged = await record(printer(), { resolvedCount: 0 })
  assert.deepEqual(unchanged.verbs, ['SELECT', 'UPDATE'])
  const resolved = await record(printer(), { resolvedCount: 2 })
  assert.deepEqual(resolved.verbs, ['SELECT', 'UPDATE', 'DELETE'])
  assert.deepEqual(resolved.statements[2]!.values, [printerA])
  assert.ok(resolved.update!.values.includes(observedAt))
})

/** Asserts the bound parameters and predicate of the issued resolution. */
function assertResolution(
  update: Statement | undefined,
  reportedState: string,
  keptKeys: string[],
) {
  assert.ok(update)
  assert.deepEqual(update.values, [
    observedAt,
    printerA,
    reportedState,
    keptKeys,
  ])
  assert.match(update.text, /resolved_at = greatest\(opened_at, \$1::bigint\)/)
  assert.match(
    update.text,
    /WHERE printer_id = \$2::uuid AND resolved_at IS NULL/,
  )
  // Only offline and unknown reports keep earlier non-offline alerts open.
  assert.match(
    update.text,
    /AND \(\$3 NOT IN \('offline', 'unknown'\) OR kind = 'offline-or-stale'\)/,
  )
  assert.match(update.text, /AND NOT \(alert_key = ANY\(\$4::text\[\]\)\)$/)
}

test('an unknown report keeps open alerts and adds no status alert of its own', async () => {
  for (const resolvedCount of [0, 1]) {
    const result = await record(printer({ state: 'unknown' }), {
      resolvedCount,
    })
    assert.deepEqual(
      result.verbs,
      resolvedCount ? ['SELECT', 'UPDATE', 'DELETE'] : ['SELECT', 'UPDATE'],
    )
    assert.equal(result.insert, undefined)
    // Nothing is kept by key, so the predicate alone limits resolution to a
    // prior offline alert, matching the farm wall.
    assertResolution(result.update, 'unknown', [])
  }
  // Optional alarms still raise while the status itself is unknown.
  const withMaterial = await record(
    printer({
      state: 'unknown',
      materials: [{ slot: 'external', remainingPercent: 1 }],
    }),
  )
  assert.deepEqual(
    withMaterial.inserted.map((alert) => alert.kind),
    ['low-slot'],
  )
  assertResolution(withMaterial.update, 'unknown', [`${printerA}:low-slot`])
})

test('offline and authoritative reports keep their resolution behaviour', async () => {
  const offline = await record(
    printer({ state: 'offline', progress: undefined }),
  )
  assertResolution(offline.update, 'offline', [`${printerA}:offline-or-stale`])
  for (const state of ['idle', 'printing', 'paused', 'error'] as const) {
    const result = await record(printer({ state }))
    assertResolution(
      result.update,
      state,
      result.inserted.map((alert) => alert.id),
    )
  }
  assert.deepEqual((await record(printer())).keptKeys, [])
})

test('an invalid printer state writes nothing, not even the assignment lookup', async () => {
  const invalid: unknown[] = [
    null,
    undefined,
    'idle',
    [],
    {},
    { ...printer(), state: 'exploded' },
    { ...printer(), state: undefined },
    { ...printer(), printerKey: '' },
    { ...printer(), printerKey: undefined },
    { ...printer(), observedAt: -1 },
    { ...printer(), observedAt: observedAt + 0.5 },
    { ...printer(), observedAt: String(observedAt) },
    { ...printer(), progress: Number.NaN },
    { ...printer(), progress: 2 },
    { ...printer(), injected: 'leak-field' },
    {
      ...printer({ state: 'error' }),
      materials: [{ slot: 'external', remainingPercent: -1 }],
    },
  ]
  for (const state of invalid) {
    const result = await record(state as PrinterState, { resolvedCount: 1 })
    assert.deepEqual(result.statements, [], JSON.stringify(state))
  }
})

const now = 1_800_000_000_000

test('acknowledge and bounded silence are the only accepted actions', () => {
  assert.deepEqual(parseAlertAction({ action: 'acknowledge' }, now), {
    acknowledgedAt: now,
    silencedUntil: null,
  })
  for (const until of [now + 1, now + MAX_SILENCE_MS])
    assert.deepEqual(parseAlertAction({ action: 'silence', until }, now), {
      acknowledgedAt: null,
      silencedUntil: until,
    })
  assert.equal(MAX_SILENCE_MS, 7 * 24 * 60 * 60 * 1000)
})

test('silence deadlines outside the window or of the wrong type are refused', () => {
  for (const until of [
    now - 1,
    now,
    now + MAX_SILENCE_MS + 1,
    now + 1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    String(now + 1),
    null,
    undefined,
  ])
    assert.equal(
      parseAlertAction({ action: 'silence', until }, now),
      null,
      String(until),
    )
})

test('malformed bodies and caller-supplied scope fields are refused', () => {
  const until = now + 1
  for (const body of [
    null,
    undefined,
    '',
    'acknowledge',
    1,
    true,
    [],
    ['acknowledge'],
    {},
    { until },
    { action: 'silence' },
    { action: 'silence', forever: true },
    { action: 'acknowledge', until },
    { action: 'Acknowledge' },
    { action: 'resolve' },
    { action: null },
    { action: 'acknowledge', appId: farmB },
    { action: 'acknowledge', farmId: farmB },
    { action: 'silence', until, printerId: printerB },
  ])
    assert.equal(parseAlertAction(body, now), null, JSON.stringify(body))
})
