// #576/#668: malformed U1 object names or markers never create a trusted tool
// identity or U1 control, and the exact documented names stay recognised.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  SNAPMAKER_U1_MARKER,
  SnapmakerU1CommandRefused,
  snapmakerU1Controls,
  snapmakerU1ToolHeaters,
  U1_MAX_BED_C,
  U1_MAX_TOOL_C,
  U1_TOOL_OBJECTS,
} from '../../packages/connector/src/moonraker/u1-marker.ts'

const lifecycle = ['webhooks', 'print_stats']

/** Look like a tool heater, but are not one of the four documented objects. */
const forgedTools = [
  '',
  'extruder0',
  'extruder4',
  'extruder10',
  'extruder01',
  'extruder-1',
  'extruder 1',
  'extruder_1',
  'Extruder',
  'EXTRUDER1',
  ' extruder',
  'extruder ',
  'extruder1\n',
  'extruder1\0',
  'extrude​r',
  'extruder１',
  'extruder_stepper extruder1',
  'heater_generic extruder2',
  'gcode_macro extruder3',
  'extruder,extruder1',
  'T0',
  'tool0',
  SNAPMAKER_U1_MARKER,
]

test('the documented marker, tool objects and limits are unchanged', () => {
  assert.equal(SNAPMAKER_U1_MARKER, 'openfarm:snapmaker-u1')
  assert.deepEqual(
    [...U1_TOOL_OBJECTS],
    ['extruder', 'extruder1', 'extruder2', 'extruder3'],
  )
  assert.equal(U1_MAX_TOOL_C, 300)
  assert.equal(U1_MAX_BED_C, 100)
})

test('an unknown or empty object list yields no tool and no control', () => {
  for (const objects of [undefined, []]) {
    assert.deepEqual(snapmakerU1ToolHeaters(objects), [])
    assert.deepEqual(snapmakerU1Controls(objects), [])
  }
})

test('a malformed object name never becomes a tool identity', () => {
  for (const name of forgedTools) {
    const label = JSON.stringify(name)
    assert.deepEqual(snapmakerU1ToolHeaters([name]), [], label)
    assert.deepEqual(
      snapmakerU1Controls([...lifecycle, name]),
      ['pause', 'resume', 'cancel', 'gcode'],
      label,
    )
  }
  assert.deepEqual(snapmakerU1ToolHeaters(forgedTools), [])
})

test('each documented object maps to its own tool index only', () => {
  for (const [tool, object] of U1_TOOL_OBJECTS.entries()) {
    assert.deepEqual(snapmakerU1ToolHeaters([object]), [{ tool, maxC: 300 }])
    assert.ok(
      snapmakerU1Controls([...lifecycle, object]).includes(
        'set_tool_temperature',
      ),
    )
  }
})

test('order, repetition and forged neighbours never add or move a tool', () => {
  assert.deepEqual(
    snapmakerU1ToolHeaters([
      'extruder3',
      'extruder4',
      'extruder1',
      'extruder1',
      'Extruder2',
      'extruder3',
    ]),
    [
      { tool: 1, maxC: 300 },
      { tool: 3, maxC: 300 },
    ],
  )
})

test('a changed result never leaks into a later reading', () => {
  const first = snapmakerU1ToolHeaters(['extruder'])
  first[0]!.maxC = 999
  first.push({ tool: 3, maxC: 999 })
  assert.deepEqual(snapmakerU1ToolHeaters(['extruder']), [
    { tool: 0, maxC: 300 },
  ])
})

test('the marker and heaters alone prove no control', () => {
  const rest = [
    SNAPMAKER_U1_MARKER,
    ...U1_TOOL_OBJECTS,
    'heater_bed',
    'toolhead',
    'virtual_sdcard',
  ]
  assert.deepEqual(snapmakerU1Controls(rest), [])
  for (const [present, forged] of [
    ['webhooks', 'print_stats '],
    ['webhooks', 'Print_Stats'],
    ['print_stats', 'webhooks '],
    ['print_stats', 'Webhooks'],
  ] as const)
    assert.deepEqual(
      snapmakerU1Controls([...rest, present, forged]),
      [],
      JSON.stringify(forged),
    )
})

test('each optional control needs its exact object', () => {
  const base = ['pause', 'resume', 'cancel', 'gcode']
  assert.deepEqual(snapmakerU1Controls(lifecycle), base)
  assert.deepEqual(
    snapmakerU1Controls([
      ...lifecycle,
      'heater_bed ',
      'heater_generic heater_bed',
      'toolhead2',
      'Toolhead',
      'virtual_sdcard ',
      'gcode_macro virtual_sdcard',
    ]),
    base,
  )
  for (const [object, added] of [
    ['heater_bed', ['set_temperature']],
    ['toolhead', ['home', 'jog']],
    ['virtual_sdcard', ['start_print']],
    ['extruder', ['set_temperature', 'set_tool_temperature']],
    ['extruder2', ['set_tool_temperature']],
  ] as const)
    assert.deepEqual(
      snapmakerU1Controls([...lifecycle, object]),
      ['pause', 'resume', 'cancel', ...added, 'gcode'],
      object,
    )
})

test('a U1 refusal is typed as an unsupported pre-write refusal', () => {
  const refused = new SnapmakerU1CommandRefused('select_tool')
  assert.ok(refused instanceof DriverRefusalError)
  assert.equal(refused.refusal, 'unsupported-action')
  assert.equal(refused.message, 'Snapmaker U1 command unavailable: select_tool')
})
