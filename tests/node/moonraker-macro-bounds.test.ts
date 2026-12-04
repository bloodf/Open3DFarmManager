import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMoonrakerMacroCommand,
  listMoonrakerMacros,
  supportedMoonrakerFilamentActions,
} from '../../packages/connector/src/moonraker/macros.ts'

const declare = (...names: string[]) =>
  names.map((name) => `gcode_macro ${name}`)

const script = (name: string) => ({
  method: 'printer.gcode.script',
  params: { script: name },
})

const run = (name: unknown, objects: readonly string[]) =>
  buildMoonrakerMacroCommand('run_macro', { name }, objects)

test('identifiers are bounded to the 64 characters of the macro contract', () => {
  const longest = `A${'b'.repeat(63)}`
  const tooLong = `A${'b'.repeat(64)}`
  const objects = declare(longest, tooLong)

  assert.deepEqual(listMoonrakerMacros(objects), [longest])
  assert.deepEqual(run(longest, objects), script(longest))
  assert.throws(() => run(tooLong, objects), /Macro not advertised/)
})

test('over-long declarations never displace valid macros from the list', () => {
  const tooLong = Array.from(
    { length: 50 },
    (_, i) => `A${String(i).padStart(64, '0')}`,
  )
  assert.deepEqual(listMoonrakerMacros(declare(...tooLong, 'PARK')), ['PARK'])
})

test('injection-shaped identifiers are refused even when declared verbatim', () => {
  for (const name of [
    '',
    ' ',
    'PARK\n',
    'PARK\r',
    'PARK\nM112',
    'PARK\r\nM112',
    'PARK M112',
    'PARK\u0000',
    'PARK\tX=1',
    'PARK X=1',
    ' PARK',
    'PARK ',
    'PARK;M112',
    'PARK#',
    'PARK*71',
    'PARK=1',
    'PARK-2',
    'PARK.2',
    '{PARK}',
    'PÁRK',
    '1PARK',
    '_PARK',
  ]) {
    const objects = declare(name, 'SAFE')
    assert.deepEqual(
      listMoonrakerMacros(objects),
      ['SAFE'],
      JSON.stringify(name),
    )
    assert.throws(
      () => run(name, objects),
      /Macro not advertised/,
      JSON.stringify(name),
    )
  }
})

test('only the exact gcode_macro section prefix declares a macro', () => {
  const objects = [
    'PARK',
    'toolhead',
    'gcode_macro',
    'gcode_macroPARK',
    'gcode_macro  PARK',
    'gcode_macro\tPARK',
    ' gcode_macro PARK',
    'GCODE_MACRO PARK',
    'delayed_gcode PARK',
  ]
  assert.deepEqual(listMoonrakerMacros(objects), [])
  assert.throws(() => run('PARK', objects), /Macro not advertised/)
})

test('non-string names are refused without coercion', () => {
  const objects = declare('PARK', 'undefined', 'null')
  for (const name of [
    undefined,
    null,
    1,
    true,
    ['PARK'],
    { toString: () => 'PARK' },
    new String('PARK'),
  ])
    assert.throws(() => run(name, objects), /Macro not advertised/)
})

test('run_macro takes exactly the name argument', () => {
  const objects = declare('PARK')
  for (const args of [
    {},
    { NAME: 'PARK' },
    { script: 'PARK' },
    { name: 'PARK', params: {} },
    { name: 'PARK', params: { X: '1' } },
    { name: 'PARK', script: 'M112' },
    JSON.parse('{"name":"PARK","__proto__":{}}'),
  ])
    assert.throws(
      () => buildMoonrakerMacroCommand('run_macro', args, objects),
      /Invalid macro arguments/,
      JSON.stringify(args),
    )
})

test('filament actions take no arguments', () => {
  const objects = declare('LOAD_FILAMENT', 'UNLOAD_FILAMENT')
  for (const action of ['load_filament', 'unload_filament'])
    for (const args of [
      { name: action.toUpperCase() },
      { params: 'M112' },
      { TEMP: '250' },
      { name: undefined },
    ])
      assert.throws(
        () => buildMoonrakerMacroCommand(action, args, objects),
        /Invalid filament arguments/,
      )
})

test('only the three macro actions build a command', () => {
  const objects = declare('PARK', 'LOAD_FILAMENT', 'UNLOAD_FILAMENT')
  for (const action of [
    '',
    'PARK',
    'gcode',
    'RUN_MACRO',
    'LOAD_FILAMENT',
    'run_macro\n',
    'load_filament ',
    '__proto__',
    'toString',
  ])
    assert.throws(
      () => buildMoonrakerMacroCommand(action, {}, objects),
      /Unsupported macro action/,
      JSON.stringify(action),
    )
})

test('valid declarations keep their case and run by that exact name', () => {
  const objects = declare('park', 'PRINT_START', 'M600', 'T0', 'a', 'park')
  const listed = listMoonrakerMacros(objects)

  assert.deepEqual(listed, ['M600', 'PRINT_START', 'T0', 'a', 'park'])
  for (const name of listed) assert.deepEqual(run(name, objects), script(name))
  for (const name of ['PARK', 'Park', 'print_start'])
    assert.throws(() => run(name, objects), /Macro not advertised/)
})

test('filament macros match in any case and run only through their action', () => {
  const objects = declare('Load_Filament')

  assert.deepEqual(listMoonrakerMacros(objects), [])
  assert.deepEqual(supportedMoonrakerFilamentActions(objects), [
    'load_filament',
  ])
  assert.deepEqual(
    buildMoonrakerMacroCommand('load_filament', {}, objects),
    script('Load_Filament'),
  )
  assert.throws(() => run('Load_Filament', objects), /Macro not advertised/)
  assert.throws(
    () => buildMoonrakerMacroCommand('unload_filament', {}, objects),
    /Filament macro not advertised/,
  )
})

test('look-alike declarations never enable a filament action', () => {
  const objects = declare(
    '_LOAD_FILAMENT',
    'LOAD_FILAMENT_2',
    'LOAD_FILAMENT\nM112',
    'UNLOAD_FILAMENT X=1',
  )
  assert.deepEqual(supportedMoonrakerFilamentActions(objects), [])
  for (const action of ['load_filament', 'unload_filament'])
    assert.throws(
      () => buildMoonrakerMacroCommand(action, {}, objects),
      /Filament macro not advertised/,
    )
})

test('a macro beyond the 50 listed is not dispatchable', () => {
  const names = Array.from(
    { length: 51 },
    (_, i) => `M${String(i).padStart(2, '0')}`,
  )
  const objects = declare(...[...names].reverse())

  assert.deepEqual(listMoonrakerMacros(objects), names.slice(0, 50))
  assert.deepEqual(run('M49', objects), script('M49'))
  assert.throws(() => run('M50', objects), /Macro not advertised/)
})
