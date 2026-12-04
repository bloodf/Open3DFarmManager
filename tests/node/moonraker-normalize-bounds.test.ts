import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  controlObservationState,
  MOONRAKER_CANCELLED_STATUS,
} from '@open3dfarmmanager/farm-protocol'
import {
  moonrakerLastJob,
  normalizeMoonrakerSnapshot,
} from '../../packages/connector/src/moonraker/normalize.ts'
import {
  MoonrakerReadError,
  parseMoonrakerSnapshot,
  type ValidatedMoonrakerSnapshot,
} from '../../packages/connector/src/moonraker/parse.ts'

type Status = ValidatedMoonrakerSnapshot['status']
type PrintStats = Status['print_stats']

const context = { printerKey: 'printer', observedAt: 1_800_000_000_000 }

// Values the printer controls that are not a finite, nonnegative number.
const malformedNumbers: unknown[] = [
  undefined,
  null,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -1,
  '100',
  true,
  [100],
  { value: 100 },
]

// In-process input: JSON cannot carry NaN, so the pure function is called here.
function normalize(
  options: {
    stats?: Partial<PrintStats>
    webhooks?: Status['webhooks']['state']
    progress?: number
    extra?: Record<string, unknown>
  } = {},
) {
  return normalizeMoonrakerSnapshot(
    {
      eventtime: 1,
      status: {
        webhooks: { state: options.webhooks ?? 'ready' },
        print_stats: { state: 'printing', ...options.stats },
        virtual_sdcard: { progress: options.progress ?? 0.5 },
        ...options.extra,
      },
    },
    context,
  ).printer
}

const readyStatus = {
  webhooks: { state: 'ready' },
  print_stats: { state: 'printing', filename: 'peca.gcode' },
  virtual_sdcard: { progress: 0.5 },
}

function wire(status: unknown, eventtime: unknown = 1) {
  return JSON.stringify({ result: { eventtime, status } })
}

function assertRefused(text: string, label: string) {
  assert.throws(
    () => parseMoonrakerSnapshot(text, context),
    (error: unknown) =>
      error instanceof MoonrakerReadError &&
      (error.code === 'invalid-result' || error.code === 'invalid-frame'),
    label,
  )
}

test('missing or unrecognized required status is refused, never defaulted', () => {
  assert.equal(
    parseMoonrakerSnapshot(wire(readyStatus), context).printer.state,
    'printing',
  )
  for (const key of ['webhooks', 'print_stats', 'virtual_sdcard']) {
    for (const value of [undefined, null, {}, [], 'ready'])
      assertRefused(
        wire({ ...readyStatus, [key]: value }),
        `${key}=${JSON.stringify(value)}`,
      )
  }
  for (const state of [null, 1, '', 'Printing', 'ready', 'toString']) {
    assertRefused(
      wire({ ...readyStatus, print_stats: { state } }),
      `print_stats.state=${state}`,
    )
  }
  for (const state of [null, '', 'Ready', 'idle', 'disconnected'])
    assertRefused(
      wire({ ...readyStatus, webhooks: { state } }),
      `webhooks.state=${state}`,
    )
  for (const progress of [null, '0.5', -0.01, 1.01])
    assertRefused(
      wire({ ...readyStatus, virtual_sdcard: { progress } }),
      `progress=${progress}`,
    )
  assertRefused(wire(readyStatus, -1), 'negative eventtime')
  assertRefused(wire(readyStatus, null), 'null eventtime')
})

test('numbers that overflow to infinity on the wire are refused', () => {
  const valid = wire(readyStatus)
  for (const [from, to] of [
    ['"eventtime":1', '"eventtime":1e999'],
    ['"progress":0.5', '"progress":1e999'],
  ] as const) {
    assert.ok(valid.includes(from))
    assertRefused(valid.replace(from, to), to)
  }
})

test('Klippy not ready overrides every print state and cancellation', () => {
  const expected = {
    startup: 'offline',
    shutdown: 'error',
    error: 'error',
  } as const
  for (const webhooks of ['startup', 'shutdown', 'error'] as const) {
    for (const state of [
      'standby',
      'printing',
      'paused',
      'complete',
      'cancelled',
      'error',
    ] as const) {
      const printer = normalize({ webhooks, stats: { state } })
      assert.equal(printer.state, expected[webhooks], `${webhooks}/${state}`)
      assert.equal(printer.statusMessage, undefined, `${webhooks}/${state}`)
    }
  }
})

test('a ready cancelled job is neither idle nor printing', () => {
  const printer = normalize({ stats: { state: 'cancelled' } })
  assert.equal(printer.state, 'unknown')
  assert.equal(printer.statusMessage, MOONRAKER_CANCELLED_STATUS)
  assert.equal(controlObservationState(printer), 'cancelled')
})

test('missing and malformed optional fields do not create job telemetry', () => {
  const absent = {
    ...context,
    state: 'printing',
    progress: 0.5,
  }
  assert.deepEqual(normalize(), absent)
  for (const value of malformedNumbers) {
    assert.deepEqual(
      normalize({
        stats: {
          print_duration: value,
          total_duration: value,
          info: { current_layer: value, total_layer: value },
        },
      }),
      absent,
      `numeric ${String(value)}`,
    )
  }
  for (const info of [null, 7, 'layers', [1, 2]])
    assert.deepEqual(normalize({ stats: { info } }), absent)
  for (const layer of [1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.deepEqual(
      normalize({
        stats: { info: { current_layer: layer, total_layer: layer } },
      }),
      absent,
      `layer ${layer}`,
    )
})

test('zero is a reported value, distinct from missing', () => {
  const printer = normalize({
    stats: {
      print_duration: 0,
      total_duration: 0,
      info: { current_layer: 0, total_layer: 0 },
    },
  })
  assert.equal(printer.printDuration, 0)
  assert.equal(printer.totalDuration, 0)
  assert.equal(printer.currentLayer, 0)
  assert.equal(printer.totalLayer, 0)
  assert.equal(printer.estimatedRemainingSeconds, undefined)
})

test('remaining time is omitted when the estimate is not finite', () => {
  const printer = normalize({
    stats: { print_duration: Number.MAX_VALUE },
    progress: 0.001,
  })
  assert.equal(printer.printDuration, Number.MAX_VALUE)
  assert.equal(printer.estimatedRemainingSeconds, undefined)
})

test('malformed filenames do not create a job identity', () => {
  for (const filename of [
    undefined,
    null,
    0,
    42,
    true,
    ['peca.gcode'],
    { toString: () => 'peca.gcode' },
    '',
    '\u0000\u001f\u007f\u009f',
  ]) {
    assert.equal(
      Object.hasOwn(normalize({ stats: { filename } }), 'filename'),
      false,
      `snapshot ${JSON.stringify(filename)}`,
    )
    const lastJob = moonrakerLastJob(
      {
        webhooks: { state: 'ready' },
        print_stats: { state: 'complete', filename },
      },
      5,
    )
    assert.deepEqual(
      lastJob,
      { outcome: 'completed', endedAt: 5 },
      `last job ${JSON.stringify(filename)}`,
    )
  }
})

test('a finished job needs a ready Klippy and a terminal state', () => {
  const stats = { state: 'complete', filename: 'peca.gcode' }
  for (const webhooks of ['startup', 'shutdown', 'error', '', 'Ready'])
    assert.equal(
      moonrakerLastJob(
        { webhooks: { state: webhooks }, print_stats: stats },
        5,
      ),
      undefined,
      `webhooks ${webhooks}`,
    )
  for (const state of [
    undefined,
    null,
    1,
    ['complete'],
    '',
    'standby',
    'printing',
    'paused',
    'Complete',
    'completed',
    'toString',
    '__proto__',
    'constructor',
  ])
    assert.equal(
      moonrakerLastJob(
        {
          webhooks: { state: 'ready' },
          print_stats: { ...stats, state },
        },
        5,
      ),
      undefined,
      `print state ${String(state)}`,
    )
  for (const [state, outcome] of [
    ['complete', 'completed'],
    ['cancelled', 'cancelled'],
    ['error', 'failed'],
  ] as const)
    assert.deepEqual(
      moonrakerLastJob(
        {
          webhooks: { state: 'ready' },
          print_stats: { ...stats, state },
        },
        5,
      ),
      { outcome, filename: 'peca.gcode', endedAt: 5 },
    )
})

test('finished job totals omit malformed values and keep zero', () => {
  const job = (value: unknown) =>
    moonrakerLastJob(
      {
        webhooks: { state: 'ready' },
        print_stats: {
          state: 'complete',
          print_duration: value,
          total_duration: value,
          filament_used: value,
        },
      },
      5,
    )
  for (const value of malformedNumbers)
    assert.deepEqual(
      job(value),
      { outcome: 'completed', endedAt: 5 },
      `total ${String(value)}`,
    )
  assert.deepEqual(job(0), {
    outcome: 'completed',
    printDuration: 0,
    totalDuration: 0,
    filamentUsedMillimetres: 0,
    endedAt: 5,
  })
})

test('malformed fan and light readings are omitted, not reported as off', () => {
  const names = [
    'fan',
    'fan_generic aux',
    'fan_generic chamber',
    'output_pin caselight',
  ]
  const readings: unknown[] = [
    undefined,
    null,
    1,
    'on',
    [],
    [{ speed: 1, value: 1 }],
    {},
    { speed: null, value: null },
    { speed: '1', value: '1' },
    { speed: Number.NaN, value: Number.NaN },
    { speed: Number.POSITIVE_INFINITY, value: Number.POSITIVE_INFINITY },
  ]
  for (const reading of readings) {
    const printer = normalize({
      extra: Object.fromEntries(names.map((name) => [name, reading])),
    })
    assert.equal(Object.hasOwn(printer, 'fans'), false, String(reading))
    assert.equal(Object.hasOwn(printer, 'light'), false, String(reading))
    assert.equal(printer.state, 'printing')
  }
})
