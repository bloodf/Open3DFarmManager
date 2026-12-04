import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseStatusSummary,
  statusSummaryPath,
} from '../../apps/farm/app/utils/status-summary.ts'

const NOW = 1_800_000_000_000
const UNAVAILABLE = { ok: false, reason: 'unavailable' }
const NO_PRINTERS = {
  idle: 0,
  printing: 0,
  paused: 0,
  error: 0,
  offline: 0,
}

const printer = (index = 0, extra: Record<string, unknown> = {}) => ({
  assignmentId: `assignment-${index}`,
  printerKey: `printer-${index}`,
  state: 'idle',
  temperatures: {},
  observedAt: NOW,
  ...extra,
})

const answer = (extra: Record<string, unknown> = {}) => ({
  generatedAt: NOW,
  total: 1,
  counts: { idle: 1 },
  truncated: false,
  printers: [printer()],
  ...extra,
})

function accepted(value: unknown) {
  const parsed = parseStatusSummary(value)
  assert.ok(parsed.ok, 'expected the summary to be accepted')
  return parsed.summary
}

test('printers without an observation stay out of every state count', () => {
  const summary = accepted(answer({ total: 5, counts: {}, printers: [] }))
  assert.equal(summary.total, 5)
  assert.deepEqual(summary.counts, NO_PRINTERS)
  assert.deepEqual(summary.states, [])
})

test('a state the view does not know is not folded into a known count', () => {
  const summary = accepted(
    answer({
      total: 4,
      counts: { idle: 1, unknown: 2, online: 1 },
      printers: [],
    }),
  )
  assert.deepEqual(summary.counts, { ...NO_PRINTERS, idle: 1 })
})

test('an unknown printer is listed beside known ones and counted nowhere', () => {
  const summary = accepted(
    answer({
      total: 3,
      counts: { idle: 1, printing: 1, unknown: 1 },
      printers: [
        printer(0),
        printer(1, { state: 'unknown' }),
        printer(2, { state: 'printing' }),
      ],
    }),
  )
  assert.equal(summary.total, 3)
  assert.deepEqual(
    summary.states.map((state) => state.state),
    ['idle', 'unknown', 'printing'],
  )
  assert.deepEqual(summary.counts, { ...NO_PRINTERS, idle: 1, printing: 1 })
})

test('state counts that exceed the farm total are refused', () => {
  for (const counts of [
    { idle: 2 },
    { idle: 1, printing: 1 },
    { idle: 1, unknown: 1 },
  ])
    assert.deepEqual(
      parseStatusSummary(answer({ total: 1, counts })),
      UNAVAILABLE,
      JSON.stringify(counts),
    )
  assert.deepEqual(
    parseStatusSummary(
      answer({ total: 0, counts: { printing: 1 }, printers: [] }),
    ),
    UNAVAILABLE,
  )
})

test('more printer cards than the farm total are refused', () => {
  assert.deepEqual(
    parseStatusSummary(
      answer({ total: 1, counts: {}, printers: [printer(0), printer(1)] }),
    ),
    UNAVAILABLE,
  )
})

test('a truncated answer keeps the counts of the whole farm', () => {
  const summary = accepted(
    answer({
      total: 501,
      counts: { idle: 500, error: 1 },
      truncated: true,
      printers: Array.from({ length: 500 }, (_, index) => printer(index)),
    }),
  )
  assert.equal(summary.truncated, true)
  assert.equal(summary.total, 501)
  assert.equal(summary.states.length, 500)
  assert.deepEqual(summary.counts, { ...NO_PRINTERS, idle: 500, error: 1 })
})

test('more than 500 printers in one answer are refused', () => {
  assert.deepEqual(
    parseStatusSummary(
      answer({
        total: 501,
        counts: { idle: 501 },
        printers: Array.from({ length: 501 }, (_, index) => printer(index)),
      }),
    ),
    UNAVAILABLE,
  )
})

test('a degraded state is never coerced into a healthy one', () => {
  for (const state of ['offline', 'error', 'paused']) {
    const summary = accepted(
      answer({
        counts: { [state]: 1 },
        printers: [printer(0, { state })],
      }),
    )
    assert.equal(summary.states[0]?.state, state)
    assert.equal(summary.counts.idle, 0)
    assert.equal(summary.counts.printing, 0)
  }
  for (const state of ['online', 'ready', 'stale', '', undefined])
    assert.deepEqual(
      parseStatusSummary(answer({ printers: [printer(0, { state })] })),
      UNAVAILABLE,
      String(state),
    )
})

test('an old observation keeps its own time, not the answer time', () => {
  const observedAt = NOW - 86_400_000
  const summary = accepted(
    answer({ printers: [printer(0, { observedAt, dataAgeMs: 0 })] }),
  )
  assert.equal(summary.generatedAt, NOW)
  assert.equal(summary.states[0]?.observedAt, observedAt)
})

test('an observation without a usable time refuses the whole answer', () => {
  for (const observedAt of [undefined, null, -1, 1.5, '1800000000000', NaN])
    assert.deepEqual(
      parseStatusSummary(
        answer({
          total: 2,
          counts: { idle: 2 },
          printers: [printer(0), printer(1, { observedAt })],
        }),
      ),
      UNAVAILABLE,
      String(observedAt),
    )
})

test('absent readings stay absent and no command readiness is published', () => {
  const [state] = accepted(
    answer({
      printers: [
        printer(0, {
          controls: ['pause'],
          connection: 'authenticated',
          linkHealth: { state: 'connected' },
          macros: ['HOME'],
          dataAgeMs: 0,
        }),
      ],
    }),
  ).states
  assert.deepEqual(state, {
    assignmentId: 'assignment-0',
    printerKey: 'printer-0',
    state: 'idle',
    progress: undefined,
    temperatures: { toolCelsius: undefined, bedCelsius: undefined },
    observedAt: NOW,
  })
})

test('a measured zero stays distinct from a missing reading', () => {
  const [state] = accepted(
    answer({
      printers: [
        printer(0, {
          progress: 0,
          temperatures: { toolCelsius: 0 },
        }),
      ],
    }),
  ).states
  assert.equal(state?.progress, 0)
  assert.deepEqual(state?.temperatures, {
    toolCelsius: 0,
    bedCelsius: undefined,
  })
})

test('one printer reported twice refuses the whole answer', () => {
  assert.deepEqual(
    parseStatusSummary(
      answer({
        total: 2,
        counts: { idle: 2 },
        printers: [printer(0), printer(0, { state: 'offline' })],
      }),
    ),
    UNAVAILABLE,
  )
})

test('an incomplete or malformed answer is never a partial summary', () => {
  for (const key of ['generatedAt', 'total', 'counts', 'truncated', 'printers'])
    assert.deepEqual(
      parseStatusSummary(answer({ [key]: undefined })),
      UNAVAILABLE,
      key,
    )
  for (const counts of [{ idle: -1 }, { idle: 0.5 }, { idle: '1' }])
    assert.deepEqual(parseStatusSummary(answer({ counts })), UNAVAILABLE)
  for (const value of [undefined, null, '', 304, []])
    assert.deepEqual(parseStatusSummary(value), UNAVAILABLE)
})

test('the farm id cannot change the route that is read', () => {
  assert.equal(statusSummaryPath('farm-1'), '/api/farms/farm-1/status-summary')
  assert.equal(
    statusSummaryPath('../other?x=1#y'),
    '/api/farms/..%2Fother%3Fx%3D1%23y/status-summary',
  )
})
