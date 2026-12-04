// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  resolveSpoolLevel,
  spoolLevelLabel,
  type SpoolLevelInput,
} from '../../apps/farm/app/utils/spool-level.ts'
import { formatPercentage } from '../../apps/farm/app/utils/ui-format.ts'

const unknown = { kind: 'unknown' }
const notAmounts = [
  undefined,
  null,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -1,
  -Number.MIN_VALUE,
]

// The input type has optional properties; drop absent ones entirely.
function input(values: Record<string, number | null | undefined>) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as SpoolLevelInput
}

test('an unusable remaining or initial weight never becomes a level', () => {
  for (const value of notAmounts) {
    for (const weights of [
      { spoolmanRemainingWeight: value, spoolmanInitialWeight: 1000 },
      { spoolmanRemainingWeight: 500, spoolmanInitialWeight: value },
    ]) {
      assert.deepEqual(resolveSpoolLevel(input(weights)), unknown)
      assert.deepEqual(
        resolveSpoolLevel(input({ ...weights, spoolmanPercent: 30 })),
        { kind: 'known', fraction: 0.3, source: 'spoolman' },
      )
    }
  }
})

test('a zero capacity is skipped, including with nothing left on it', () => {
  for (const initial of [0, -0]) {
    for (const left of [0, 500]) {
      const weights = {
        spoolmanRemainingWeight: left,
        spoolmanInitialWeight: initial,
      }
      assert.deepEqual(resolveSpoolLevel(weights), unknown)
      assert.deepEqual(resolveSpoolLevel({ ...weights, printerPercent: 20 }), {
        kind: 'known',
        fraction: 0.2,
        source: 'printer',
      })
    }
  }
})

test('weights at the numeric extremes stay inside 0..1', () => {
  for (const [left, initial, fraction] of [
    [Number.MAX_VALUE, Number.MIN_VALUE, 1],
    [Number.MIN_VALUE, Number.MAX_VALUE, 0],
    [Number.MAX_VALUE, Number.MAX_VALUE, 1],
  ] as const) {
    assert.deepEqual(
      resolveSpoolLevel({
        spoolmanRemainingWeight: left,
        spoolmanInitialWeight: initial,
      }),
      { kind: 'known', fraction, source: 'spoolman' },
    )
  }
})

test('both percentage sources accept 0 and 100 and refuse anything outside', () => {
  for (const [key, source] of [
    ['spoolmanPercent', 'spoolman'],
    ['printerPercent', 'printer'],
  ] as const) {
    for (const [percent, fraction] of [
      [0, 0],
      [100, 1],
    ] as const) {
      assert.deepEqual(resolveSpoolLevel({ [key]: percent }), {
        kind: 'known',
        fraction,
        source,
      })
    }
    for (const percent of [...notAmounts, 100.0001, 255, Number.MAX_VALUE]) {
      assert.deepEqual(
        resolveSpoolLevel(input({ [key]: percent })),
        unknown,
        `${key}=${percent}`,
      )
    }
  }
})

test('an unusable Spoolman percentage falls back to the printer', () => {
  for (const percent of [...notAmounts, 101]) {
    assert.deepEqual(
      resolveSpoolLevel(
        input({ spoolmanPercent: percent, printerPercent: 60 }),
      ),
      { kind: 'known', fraction: 0.6, source: 'printer' },
    )
  }
})

test('a negative zero reading is an empty spool, never "-0%"', () => {
  for (const reading of [
    { spoolmanRemainingWeight: -0, spoolmanInitialWeight: 1000 },
    { spoolmanPercent: -0 },
    { printerPercent: -0 },
  ]) {
    const level = resolveSpoolLevel(reading)
    assert.ok(level.kind === 'known')
    // assert.equal is Object.is in strict mode: -0 does not pass as 0.
    assert.equal(level.fraction, 0)
    assert.equal(formatPercentage(level.fraction * 100), formatPercentage(0))
  }
})

test('the label says unknown when there is no finite fraction', () => {
  for (const fraction of [
    undefined,
    null,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.equal(spoolLevelLabel(fraction), 'Nível restante desconhecido')
  }
})

test('the label is bounded to 0..100 %, like the drawn spool', () => {
  const label = (points: number) =>
    `Nível restante: ${formatPercentage(points)}`
  for (const [fraction, points] of [
    [-Number.MAX_VALUE, 0],
    [-0.5, 0],
    [-0, 0],
    [0, 0],
    [0.255, 25.5],
    [1, 100],
    [1.08, 100],
    [Number.MAX_VALUE, 100],
  ] as const) {
    assert.equal(spoolLevelLabel(fraction), label(points), `${fraction}`)
  }
})
