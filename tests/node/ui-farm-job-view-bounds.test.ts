import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import {
  farmJobView,
  formatJobTime,
} from '../../apps/farm/app/utils/farm-job-view.ts'

const base: PrinterState = {
  printerKey: 'printer-a',
  state: 'printing',
  observedAt: 1_800_000_000_000,
  progress: 0.5,
}
const empty = {
  filename: undefined,
  layer: undefined,
  elapsed: undefined,
  remaining: undefined,
}
const malformed = [NaN, Infinity, -Infinity, -1]

test('missing metadata stays absent', () => {
  assert.deepEqual(farmJobView(base), empty)
  assert.deepEqual(farmJobView({ ...base, filename: '' }), empty)
})

test('a layer needs both the current and the total count', () => {
  assert.equal(farmJobView({ ...base, currentLayer: 3 }).layer, undefined)
  assert.equal(farmJobView({ ...base, totalLayer: 20 }).layer, undefined)
  assert.equal(
    farmJobView({ ...base, currentLayer: 0, totalLayer: 20 }).layer,
    '0/20',
  )
  assert.equal(
    farmJobView({ ...base, currentLayer: 20, totalLayer: 20 }).layer,
    '20/20',
  )
})

test('a layer that is not a whole non-negative count is hidden', () => {
  for (const bad of [...malformed, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(
      farmJobView({ ...base, currentLayer: bad, totalLayer: 20 }).layer,
      undefined,
      `current layer ${bad}`,
    )
    assert.equal(
      farmJobView({ ...base, currentLayer: 3, totalLayer: bad }).layer,
      undefined,
      `total layer ${bad}`,
    )
  }
})

test('malformed durations are hidden, not shown as zero', () => {
  for (const bad of malformed) {
    assert.equal(formatJobTime(bad), undefined, `seconds ${bad}`)
    assert.deepEqual(
      farmJobView({
        ...base,
        printDuration: bad,
        estimatedRemainingSeconds: bad,
      }),
      empty,
    )
  }
  assert.equal(formatJobTime(undefined), undefined)
})

test('durations round down and always name hours and minutes', () => {
  assert.equal(formatJobTime(0), '0 h 0 min')
  assert.equal(formatJobTime(59.9), '0 h 0 min')
  assert.equal(formatJobTime(60), '0 h 1 min')
  assert.equal(formatJobTime(3599), '0 h 59 min')
  assert.equal(formatJobTime(3600), '1 h 0 min')
  assert.equal(formatJobTime(90_000), '25 h 0 min')
})

test('elapsed and remaining come only from their own fields', () => {
  assert.deepEqual(
    farmJobView({ ...base, printDuration: 60, totalDuration: 7200 }),
    { ...empty, elapsed: '0 h 1 min' },
  )
  assert.deepEqual(farmJobView({ ...base, totalDuration: 7200 }), empty)
  assert.deepEqual(farmJobView({ ...base, estimatedRemainingSeconds: 120 }), {
    ...empty,
    remaining: '0 h 2 min',
  })
})

test('a finished job never fills gaps in the current job', () => {
  const lastJob: PrinterState['lastJob'] = {
    outcome: 'completed',
    filename: 'previous.gcode',
    printDuration: 3600,
    totalDuration: 3700,
    endedAt: 1_799_999_000_000,
  }
  for (const state of ['printing', 'idle', 'offline', 'unknown'] as const)
    assert.deepEqual(farmJobView({ ...base, state, lastJob }), empty, state)
  assert.deepEqual(
    farmJobView({ ...base, filename: 'current.gcode', lastJob }),
    { ...empty, filename: 'current.gcode' },
  )
})

test('full progress does not invent completion', () => {
  for (const state of ['printing', 'idle', 'error'] as const)
    assert.deepEqual(
      farmJobView({
        ...base,
        state,
        progress: 1,
        currentLayer: 20,
        totalLayer: 20,
        estimatedRemainingSeconds: 0,
      }),
      { ...empty, layer: '20/20', remaining: '0 h 0 min' },
      state,
    )
})

test('views of printers sharing a filename do not share data', () => {
  const first: PrinterState = {
    ...base,
    filename: 'part.gcode',
    currentLayer: 4,
    totalLayer: 20,
    printDuration: 60,
  }
  const second: PrinterState = {
    ...base,
    printerKey: 'printer-b',
    filename: 'part.gcode',
  }
  const input = structuredClone(first)
  farmJobView(first)
  assert.deepEqual(farmJobView(second), { ...empty, filename: 'part.gcode' })
  assert.deepEqual(first, input)
})
