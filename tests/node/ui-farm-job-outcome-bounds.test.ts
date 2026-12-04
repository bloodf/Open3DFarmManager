// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test'
import assert from 'node:assert/strict'
import { farmJobOutcome } from '../../apps/farm/app/utils/farm-job-outcome.ts'
import type { PrinterState } from '../../packages/farm-protocol/src/state.ts'

type LastJob = NonNullable<PrinterState['lastJob']>

const maxDateMs = 8_640_000_000_000_000
const endedAt = Date.UTC(2026, 10, 19, 12)

const lastJob = (extra: Record<string, unknown> = {}): LastJob => ({
  outcome: 'completed',
  filename: 'peca.gcode',
  endedAt,
  printDuration: 3_720,
  ...extra,
})
const printer = (extra: Partial<PrinterState> = {}): PrinterState => ({
  printerKey: 'printer-a',
  state: 'idle',
  observedAt: endedAt,
  progress: 0,
  lastJob: lastJob(),
  ...extra,
})
const shown = (state: PrinterState) => {
  const outcome = farmJobOutcome(state)
  assert.ok(outcome)
  return outcome
}
const withJob = (extra: Record<string, unknown>) =>
  shown(printer({ lastJob: lastJob(extra) }))

test('each known outcome keeps its own label', () => {
  for (const [outcome, label] of [
    ['completed', 'Concluído'],
    ['cancelled', 'Cancelado'],
    ['failed', 'Falhou'],
  ] as const)
    assert.equal(withJob({ outcome }).label, label)
})

test('an unrecognized outcome is reported as not confirmed', () => {
  for (const outcome of [
    'outcome-unknown',
    'applied',
    'rejected',
    'success',
    'canceled',
    'Completed',
    'completed ',
    '',
    undefined,
    null,
  ])
    assert.equal(
      withJob({ outcome }).label,
      'Resultado não confirmado',
      `outcome ${JSON.stringify(outcome)}`,
    )
})

test('an outcome naming an inherited object member is not a label', () => {
  for (const outcome of [
    '__proto__',
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
  ])
    assert.equal(
      withJob({ outcome }).label,
      'Resultado não confirmado',
      `outcome ${outcome}`,
    )
})

test('an unrecognized outcome keeps the other observed facts and adds none', () => {
  assert.deepStrictEqual(withJob({ outcome: 'aborted' }), {
    label: 'Resultado não confirmado',
    filename: 'peca.gcode',
    endedAt: '19/11/2026, 09:00:00',
    duration: '1 h 2 min',
  })
})

test('the view is display only and carries no command or retry permission', () => {
  for (const outcome of ['completed', 'cancelled', 'failed', 'outcome-unknown'])
    assert.deepStrictEqual(Object.keys(withJob({ outcome })).sort(), [
      'duration',
      'endedAt',
      'filename',
      'label',
    ])
})

test('a current job hides the previous result', () => {
  for (const state of ['printing', 'paused'] as const)
    assert.equal(farmJobOutcome(printer({ state })), undefined, state)
})

test('other printer states keep the last reported result unchanged', () => {
  for (const state of ['idle', 'error', 'offline', 'unknown'] as const)
    assert.equal(
      shown(printer({ state, lastJob: lastJob({ outcome: 'failed' }) })).label,
      'Falhou',
      state,
    )
})

test('no result is inferred without a last job, even at full progress', () => {
  for (const state of ['idle', 'error', 'offline', 'unknown'] as const)
    assert.equal(
      farmJobOutcome(printer({ state, progress: 1, lastJob: undefined })),
      undefined,
      state,
    )
})

test('a missing or empty filename stays absent', () => {
  assert.equal(withJob({ filename: undefined }).filename, undefined)
  assert.equal(withJob({ filename: '' }).filename, undefined)
})

test('the end time is formatted up to the largest valid date only', () => {
  assert.equal(withJob({ endedAt: 0 }).endedAt, '31/12/1969, 21:00:00')
  const last = withJob({ endedAt: maxDateMs }).endedAt
  assert.equal(typeof last, 'string')
  assert.notEqual(last, 'Horário não confirmado')
  for (const value of [maxDateMs + 1, Number.MAX_SAFE_INTEGER])
    assert.equal(
      withJob({ endedAt: value }).endedAt,
      'Horário não confirmado',
      String(value),
    )
})

test('the end time is formatted down to the smallest valid date only', () => {
  for (const value of [-1, -maxDateMs]) {
    const first = withJob({ endedAt: value }).endedAt
    assert.equal(typeof first, 'string', String(value))
    assert.notEqual(first, 'Horário não confirmado', String(value))
  }
  assert.equal(withJob({ endedAt: -1 }).endedAt, '31/12/1969, 20:59:59')
  for (const value of [-maxDateMs - 1, Number.MIN_SAFE_INTEGER])
    assert.equal(
      withJob({ endedAt: value }).endedAt,
      'Horário não confirmado',
      String(value),
    )
})

test('a non-finite end time is not confirmed', () => {
  for (const value of [
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NaN,
  ])
    assert.equal(
      withJob({ endedAt: value }).endedAt,
      'Horário não confirmado',
      String(value),
    )
})

test('print time is preferred, including zero, over total time', () => {
  assert.equal(
    withJob({ printDuration: 0, totalDuration: 7_200 }).duration,
    '0 h 0 min',
  )
  assert.equal(
    withJob({ printDuration: undefined, totalDuration: 7_200 }).duration,
    '2 h 0 min',
  )
  assert.equal(withJob({ printDuration: undefined }).duration, undefined)
})
