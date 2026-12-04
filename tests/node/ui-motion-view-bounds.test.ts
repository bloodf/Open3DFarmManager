// SPDX-License-Identifier: AGPL-3.0-or-later
// Boundary behaviour of the motion panel helpers: unknown readouts stay honest
// and no missing or nonfinite value becomes a command argument. Pure functions
// only; nothing is sent anywhere.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BABYSTEP_STEPS_MM,
  JOG_FEEDS_MM_MIN,
  JOG_STEPS_MM,
  babystepDelta,
  factorRequest,
  jogRequest,
  percentInRange,
  positionText,
  unhomedAxes,
} from '../../apps/farm/app/components/printer-detail/motion-view.ts'
import { ControlArguments } from '../../packages/farm-protocol/src/control-actions.ts'

const axes = ['x', 'y', 'z'] as const
const signs = [1, -1] as const
// Values a cleared, half-typed or broken control could hand to the helpers.
const unusable = [
  '',
  '   ',
  'abc',
  '10mm',
  '1,5',
  'NaN',
  'Infinity',
  '-Infinity',
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
]
const SPEED_NOTE = 'Informe a velocidade como número inteiro entre 10 e 300 %.'
const FLOW_NOTE = 'Informe o fluxo como número inteiro entre 50 e 150 %.'

const accepted = (action: string, args: Record<string, unknown>) =>
  ControlArguments.safeParse({ action, args }).success

test('a missing or nonfinite coordinate reads as unavailable', () => {
  for (const axis of axes) {
    const unknown = `${axis.toUpperCase()}: Indisponível`
    assert.equal(positionText(axis, undefined), unknown)
    assert.equal(positionText(axis, []), unknown)
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ])
      assert.equal(positionText(axis, [value, value, value]), unknown)
  }
})

test('one unknown coordinate does not hide or borrow from the others', () => {
  const position = [12.3456, Number.NaN]
  assert.equal(positionText('x', position), 'X: 12,346 mm')
  assert.equal(positionText('y', position), 'Y: Indisponível')
  assert.equal(positionText('z', position), 'Z: Indisponível')
})

test('zero and negative coordinates are readings, not unknowns', () => {
  const position = [0, -2.5, 0]
  assert.equal(positionText('x', position), 'X: 0 mm')
  assert.equal(positionText('y', position), 'Y: -2,5 mm')
  assert.equal(positionText('z', position), 'Z: 0 mm')
})

test('unreported homing differs from a report that nothing is homed', () => {
  assert.deepEqual(unhomedAxes(undefined), [])
  assert.deepEqual(unhomedAxes([]), ['x', 'y', 'z'])
  assert.deepEqual(unhomedAxes(['z', 'x']), ['y'])
  assert.deepEqual(unhomedAxes(['x', 'y', 'z']), [])
})

test('percent fields yield only integers inside inclusive bounds', () => {
  for (const input of unusable)
    assert.equal(percentInRange(input, 10, 300), undefined, String(input))
  // A blank field must not read as zero, even where zero is in range.
  assert.equal(percentInRange('', 0, 100), undefined)
  assert.equal(percentInRange('  ', 0, 100), undefined)
  assert.equal(percentInRange('0', 0, 100), 0)
  assert.equal(percentInRange(10, 10, 300), 10)
  assert.equal(percentInRange('300', 10, 300), 300)
  for (const outside of [9, 301, -10, 10.5, 299.999])
    assert.equal(percentInRange(outside, 10, 300), undefined, String(outside))
  // Unknown limits accept nothing.
  assert.equal(percentInRange(100, Number.NaN, 300), undefined)
  assert.equal(percentInRange(100, 10, Number.NaN), undefined)
})

test('an unusable speed or flow gives a note and no arguments', () => {
  for (const input of unusable) {
    assert.deepEqual(factorRequest(input, 100), { note: SPEED_NOTE })
    assert.deepEqual(factorRequest(100, input), { note: FLOW_NOTE })
    // With both bad, the first field is reported.
    assert.deepEqual(factorRequest(input, input), { note: SPEED_NOTE })
  }
})

test('a blank flow blocks a speed-only change until 100 is typed', () => {
  assert.deepEqual(factorRequest('120', ''), { note: FLOW_NOTE })
  assert.deepEqual(factorRequest('', '100'), { note: SPEED_NOTE })
  assert.deepEqual(factorRequest('100', '100'), {
    speedPct: 100,
    flowPct: 100,
  })
})

test('the stated factor limits match what the command schema accepts', () => {
  const schema = (speed: number, flow: number) =>
    accepted('set_factor', { speed_pct: speed, flow_pct: flow })
  for (const [speed, flow] of [
    [10, 50],
    [300, 150],
  ] as const) {
    assert.deepEqual(factorRequest(String(speed), String(flow)), {
      speedPct: speed,
      flowPct: flow,
    })
    assert.equal(schema(speed, flow), true)
  }
  for (const speed of [9, 301]) {
    assert.deepEqual(factorRequest(speed, 100), { note: SPEED_NOTE })
    assert.equal(schema(speed, 100), false)
  }
  for (const flow of [49, 151]) {
    assert.deepEqual(factorRequest(100, flow), { note: FLOW_NOTE })
    assert.equal(schema(100, flow), false)
  }
})

test('every offered jog yields finite arguments the schema accepts', () => {
  for (const sign of signs)
    for (const step of JOG_STEPS_MM)
      for (const feed of JOG_FEEDS_MM_MIN) {
        const request = jogRequest(sign, String(step), String(feed))
        assert.deepEqual(request, { distanceMm: sign * step, feed })
        for (const axis of axes)
          assert.equal(
            accepted('jog', {
              axis,
              distance_mm: request?.distanceMm,
              feed: request?.feed,
            }),
            true,
          )
      }
})

test('an unusable or unlisted jog selection yields no request', () => {
  for (const sign of signs) {
    for (const input of [...unusable, 0, -10, 5, 1000]) {
      assert.equal(jogRequest(sign, input, 3000), undefined, String(input))
      assert.equal(jogRequest(sign, 10, input), undefined, String(input))
    }
  }
})

test('babystep yields only offered, signed, schema-accepted deltas', () => {
  for (const sign of signs) {
    for (const size of BABYSTEP_STEPS_MM) {
      const delta = babystepDelta(sign, String(size))
      assert.equal(delta, sign * size)
      assert.equal(accepted('z_babystep', { delta_mm: delta }), true)
    }
    for (const input of [...unusable, 0, -0.01, 0.02, 0.1, 1])
      assert.equal(babystepDelta(sign, input), undefined, String(input))
  }
})
