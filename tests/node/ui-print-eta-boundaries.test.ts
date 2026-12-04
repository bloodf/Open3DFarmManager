import { test } from 'node:test'
import assert from 'node:assert/strict'
import { printStatusEta } from '../../apps/farm/app/components/printer-detail/print-status-eta.ts'

type Input = Parameters<typeof printStatusEta>[0]

const horizon = 365 * 86400
const running: Input = {
  elapsed: 100,
  progress: 0.25,
  estimatedSeconds: 480,
  filamentUsed: 200,
  filamentTotal: 600,
}
const hostile = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -Number.MAX_VALUE,
  -1,
  -0,
  0,
  Number.MIN_VALUE,
  0.5,
  1,
  2,
  Number.MAX_VALUE,
]

test('zero progress never extrapolates from elapsed time or filament', () => {
  for (const zero of [0, -0]) {
    assert.deepEqual(
      printStatusEta({
        elapsed: 900,
        progress: zero,
        estimatedSeconds: 480,
        filamentUsed: zero,
        filamentTotal: 600,
      }),
      { file: null, slicer: 480, filament: null },
    )
  }
  assert.deepEqual(printStatusEta({ ...running, elapsed: 0 }), {
    file: null,
    slicer: 360,
    filament: null,
  })
})

test('an overrun slicer estimate is unavailable, not zero remaining', () => {
  for (const progress of [undefined, Number.NaN, -0.1, 1.1]) {
    for (const elapsed of [480, 481, 100_000]) {
      assert.equal(
        printStatusEta({ elapsed, progress, estimatedSeconds: 480 }).slicer,
        null,
        `elapsed ${elapsed}, progress ${progress}`,
      )
    }
  }
  assert.equal(
    printStatusEta({ elapsed: 240, estimatedSeconds: 480, speed: 2 }).slicer,
    null,
  )
})

test('a slicer estimate with time left is still shown without progress', () => {
  assert.equal(
    printStatusEta({ elapsed: 479, estimatedSeconds: 480 }).slicer,
    1,
  )
  assert.equal(
    printStatusEta({ elapsed: 479.5, estimatedSeconds: 480 }).slicer,
    1,
  )
  assert.equal(
    printStatusEta({ elapsed: 100, estimatedSeconds: 480, speed: 2 }).slicer,
    140,
  )
})

test('reported file progress outranks an overrun slicer estimate', () => {
  assert.equal(printStatusEta({ ...running, elapsed: 5_000 }).slicer, 360)
})

test('a completed job reports exactly zero, even after an overrun', () => {
  assert.deepEqual(
    printStatusEta({
      elapsed: 5_000,
      progress: 1,
      estimatedSeconds: 480,
      filamentUsed: 600,
      filamentTotal: 600,
      speed: 2,
    }),
    { file: 0, slicer: 0, filament: 0 },
  )
})

test('totals already exceeded by the job give no filament estimate', () => {
  assert.equal(
    printStatusEta({ ...running, filamentUsed: 600.1 }).filament,
    null,
  )
})

test('a nonfinite input disables only the estimates that depend on it', () => {
  for (const bad of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.deepEqual(printStatusEta({ ...running, elapsed: bad }), {
      file: null,
      slicer: null,
      filament: null,
    })
    assert.deepEqual(printStatusEta({ ...running, progress: bad }), {
      file: null,
      slicer: 380,
      filament: 200,
    })
    assert.deepEqual(printStatusEta({ ...running, estimatedSeconds: bad }), {
      file: 300,
      slicer: null,
      filament: 200,
    })
    for (const key of ['filamentUsed', 'filamentTotal'] as const) {
      assert.deepEqual(printStatusEta({ ...running, [key]: bad }), {
        file: 300,
        slicer: 360,
        filament: null,
      })
    }
    assert.deepEqual(printStatusEta({ ...running, speed: bad }), {
      file: 300,
      slicer: 360,
      filament: 200,
    })
  }
})

test('an unusable speed factor counts as normal speed', () => {
  for (const speed of [0, -0, -1]) {
    assert.equal(printStatusEta({ ...running, speed }).slicer, 360)
  }
})

test('estimates beyond one year are unavailable', () => {
  assert.equal(
    printStatusEta({ elapsed: 0, estimatedSeconds: horizon }).slicer,
    horizon,
  )
  assert.equal(
    printStatusEta({ elapsed: 0, estimatedSeconds: horizon + 1 }).slicer,
    null,
  )
  assert.deepEqual(
    printStatusEta({
      elapsed: horizon,
      progress: 0.001,
      filamentUsed: 1,
      filamentTotal: 1_000,
    }),
    { file: null, slicer: null, filament: null },
  )
})

test('hostile telemetry only yields null or whole seconds within a year', () => {
  const values = [undefined, ...hostile]
  const check = (input: Input) => {
    for (const [name, seconds] of Object.entries(printStatusEta(input))) {
      if (seconds === null) continue
      assert.ok(
        Number.isInteger(seconds) &&
          !Object.is(seconds, -0) &&
          seconds >= 0 &&
          seconds <= horizon,
        `${name}=${seconds} for ${JSON.stringify(Object.entries(input).map(String))}`,
      )
    }
  }
  for (const elapsed of hostile) {
    for (const progress of values) {
      for (const estimatedSeconds of values) {
        for (const speed of values) {
          check({ elapsed, progress, estimatedSeconds, speed })
        }
      }
    }
    for (const filamentUsed of values) {
      for (const filamentTotal of values) {
        check({ elapsed, filamentUsed, filamentTotal })
      }
    }
  }
})
