// SPDX-License-Identifier: AGPL-3.0-or-later
// Every message here is synthetic; none is a hardware capture.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendEntries,
  isTemperatureChatter,
  visibleEntries,
} from '../../apps/farm/app/components/printer-detail/console-view.ts'

const DIAGNOSTICS = [
  '!! Heater error T:20 /200',
  '!! T:20.0 /200.0',
  'ok T:20.0 /200.0 !!',
  '// T:20.0 /200.0',
  '// Warning: bed is slow B:30.0 /60.0',
  'Error: heater fault T0:20 /200',
  'WARNING T:20 /200',
  'ok B:60.0 /60.0 Heater extruder not heating at expected rate',
  'T:20 /200 shutdown',
  'ok T:20 /200 not ok',
  'T:20 /200\nHeater fault',
  'Falha no aquecedor T:20 /200',
]

const CHATTER = [
  'ok T:200.0 /210.0 B:60.0 /60.0',
  'OK T:200.0 /210.0',
  'T:25.1 /0.0 B:24.9 /0.0 @:0 B@:0',
  'B:60.0 /60.0 T0:210.0 /210.0 T1:-1.5 /0.0 C:31.0 /0.0',
  'T:199.6 /200.0 E:0 W:?',
  'T:25.0/0.0',
]

test('errors, warnings and mixed messages stay visible while filtering', () => {
  const entries = appendEntries([], 'response', DIAGNOSTICS)
  for (const text of DIAGNOSTICS)
    assert.equal(isTemperatureChatter(text), false, JSON.stringify(text))
  assert.deepEqual(visibleEntries(entries, true), entries)
})

test('genuine temperature reports are still hidden, typed commands are not', () => {
  const entries = appendEntries(
    appendEntries([], 'response', CHATTER),
    'command',
    [...CHATTER, ...DIAGNOSTICS],
  )
  for (const text of CHATTER)
    assert.equal(isTemperatureChatter(text), true, JSON.stringify(text))
  assert.deepEqual(visibleEntries(entries, true), entries.slice(CHATTER.length))
})

test('with the filter off every entry is returned, in order, as a copy', () => {
  const entries = appendEntries(
    appendEntries([], 'command', ['M105']),
    'response',
    [...CHATTER, ...DIAGNOSTICS],
  )
  const shown = visibleEntries(entries, false)
  assert.deepEqual(shown, entries)
  assert.notEqual(shown, entries)
})
