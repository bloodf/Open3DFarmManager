// spec-derived, not captured: https://moonraker.readthedocs.io/en/latest/external_api/printer/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  chamberTemperatureReading,
  observedTemperatureDetails,
  parseTemperatureFields,
  type TemperatureFields,
} from '../../packages/connector/src/moonraker/temperature-observation.ts'
import { createFarmSnapshotSource } from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type { CompleteFarmSnapshot } from '../../packages/connector/src/webrtc/farm-status-sender.ts'

const MIN = -273.15
const MAX = 2000

const unusable: [string, unknown][] = [
  ['null', null],
  ['undefined', undefined],
  ['numeric string', '210'],
  ['boolean', true],
  ['object', { celsius: 210 }],
  ['array', [210]],
  ['NaN', Number.NaN],
  ['positive infinity', Number.POSITIVE_INFINITY],
  ['negative infinity', Number.NEGATIVE_INFINITY],
  ['overflowing JSON number', JSON.parse('1e999')],
  ['below absolute zero', MIN - 0.01],
  ['above the Moonraker bound', MAX + 0.01],
  ['huge finite number', 1e308],
]

test('an unusable value is never a tool or bed reading', () => {
  for (const [label, value] of unusable) {
    const status = {
      toolhead: { extruder: 'extruder1' },
      extruder: { temperature: 210 },
      extruder1: { temperature: value },
      heater_bed: { temperature: value },
    }
    assert.deepEqual(
      parseTemperatureFields(status, true),
      { tool: { kind: 'invalid' }, bed: { kind: 'invalid' } },
      label,
    )
  }
})

test('a missing or malformed active tool never borrows another nozzle', () => {
  const others = {
    extruder: { temperature: 210 },
    extruder1: { temperature: 220 },
  }
  const cases: [string, Record<string, unknown>, string][] = [
    ['no toolhead', {}, 'invalid'],
    ['null toolhead', { toolhead: null }, 'invalid'],
    ['no selection', { toolhead: {} }, 'invalid'],
    ['numeric selection', { toolhead: { extruder: 1 } }, 'invalid'],
    ['empty selection', { toolhead: { extruder: '' } }, 'invalid'],
    ['non extruder', { toolhead: { extruder: 'heater_bed' } }, 'invalid'],
    ['unreported tool', { toolhead: { extruder: 'extruder2' } }, 'absent'],
    [
      'tool without temperature',
      { toolhead: { extruder: 'extruder2' }, extruder2: { target: 200 } },
      'absent',
    ],
    [
      'null tool object',
      { toolhead: { extruder: 'extruder2' }, extruder2: null },
      'invalid',
    ],
  ]
  for (const [label, extra, kind] of cases)
    assert.deepEqual(
      parseTemperatureFields({ ...others, ...extra }, true).tool,
      { kind },
      label,
    )
})

test('a later status without temperatures carries no earlier reading', () => {
  const first = parseTemperatureFields({
    extruder: { temperature: 210 },
    heater_bed: { temperature: 60 },
  })
  assert.equal(first.tool.kind, 'reading')
  assert.deepEqual(parseTemperatureFields({}), {
    tool: { kind: 'absent' },
    bed: { kind: 'absent' },
  })
  assert.deepEqual(observedTemperatureDetails({}), {})
  assert.equal(chamberTemperatureReading({}), undefined)
})

test('an unusable chamber value or target is omitted, not published', () => {
  for (const [label, value] of unusable) {
    const status = {
      extruder: { target: value },
      extruder1: { target: value },
      'heater_generic chamber': { temperature: value, target: value },
      'temperature_sensor chamber': { temperature: value },
    }
    assert.equal(chamberTemperatureReading(status), undefined, label)
    assert.deepEqual(observedTemperatureDetails(status), {}, label)
  }
  for (const object of [null, 35, 'chamber', [], {}])
    assert.deepEqual(
      observedTemperatureDetails({
        extruder: object,
        'heater_generic chamber': object,
        'temperature_sensor chamber': object,
      }),
      {},
      JSON.stringify(object),
    )
})

test('an unusable chamber sensor does not hide a usable chamber heater', () => {
  for (const [label, value] of unusable)
    assert.equal(
      chamberTemperatureReading({
        'temperature_sensor chamber': { temperature: value },
        'heater_generic chamber': { temperature: 35 },
      }),
      35,
      label,
    )
})

test('zero and the exact Moonraker bounds remain readings', () => {
  for (const celsius of [MIN, 0, MAX]) {
    assert.deepEqual(
      parseTemperatureFields({
        extruder: { temperature: celsius },
        heater_bed: { temperature: celsius },
      }),
      {
        tool: { kind: 'reading', celsius },
        bed: { kind: 'reading', celsius },
      },
    )
    assert.deepEqual(
      observedTemperatureDetails({
        extruder: { target: celsius },
        'heater_generic chamber': { temperature: celsius, target: celsius },
      }),
      {
        toolTargetsCelsius: [{ tool: 0, target: celsius }],
        chamberTemperatureCelsius: celsius,
        chamberTargetCelsius: celsius,
      },
    )
  }
})

/** A farm source on a synthetic clock, holding one Moonraker printer. */
function farm() {
  let now = 1000
  const agentId = randomUUID()
  const assignmentRefs = [
    { assignmentId: randomUUID(), agentId, printerKey: 'sim' },
  ]
  const source = createFarmSnapshotSource({
    assignmentRefs,
    nowMono: () => now,
  })
  return {
    close: () => source.close(),
    /** Fresh printer state, with temperature evidence only when supplied. */
    observe(at: number, fields?: TemperatureFields) {
      now = at
      source.observe({
        printerKey: 'sim',
        epoch: 1,
        printer: {
          printerKey: 'sim',
          state: 'printing',
          progress: 0.2,
          observedAt: at,
        },
        status: {
          webhooks: { state: 'ready' },
          print_stats: { state: 'printing' },
          virtual_sdcard: { progress: 0.2 },
        },
        fieldObservedAtMonoMs: { webhooks: at, printState: at, progress: at },
        receivedAtMonoMs: at,
        ...(fields
          ? { temperatureObservation: { fields, observedAtMonoMs: at } }
          : {}),
      })
    },
    /** The snapshot at `at`, or undefined when the farm is unavailable. */
    read(at: number): CompleteFarmSnapshot | undefined {
      now = at
      const controller = new AbortController()
      let snapshot: CompleteFarmSnapshot | undefined
      source
        .open({
          binding: { agent_id: agentId } as never,
          deadlineMonoMs: at + 60_000,
          assignmentRefs,
          signal: controller.signal,
          onComplete(value) {
            snapshot = value
          },
          onUnavailable() {},
        })
        .close()
      return snapshot
    },
  }
}

test('state-only updates do not refresh an old temperature reading', () => {
  const source = farm()
  try {
    source.observe(
      1000,
      parseTemperatureFields({ extruder: { temperature: 210 } }),
    )
    source.observe(4000)
    const live = source.read(5999)
    assert.equal(live?.printers[0]?.toolTemperatureCelsius, 210)
    assert.equal(live?.capturedAtMonoMs, 1000)
    assert.equal(live?.validUntilMonoMs, 6000)
    assert.equal(source.read(6000), undefined)
  } finally {
    source.close()
  }
})

test('missing or invalid evidence replaces a reading and claims no temperature', () => {
  for (const status of [
    {},
    { extruder: { temperature: null }, heater_bed: { temperature: 1e308 } },
  ]) {
    const source = farm()
    try {
      source.observe(
        1000,
        parseTemperatureFields({
          extruder: { temperature: 210 },
          heater_bed: { temperature: 60 },
        }),
      )
      source.observe(2000, parseTemperatureFields(status))
      const live = source.read(2000)
      assert.ok(live)
      assert.equal(live.printers[0]?.toolTemperatureCelsius, undefined)
      assert.equal(live.printers[0]?.bedTemperatureCelsius, undefined)
      assert.equal(live.validUntilMonoMs, 7000)
    } finally {
      source.close()
    }
  }
})
