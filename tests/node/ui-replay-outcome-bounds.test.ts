// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createReplayOutcomeLocks,
  replayOutcomeLocks,
} from '../../apps/farm/app/utils/replay-outcome.ts'
import type { ReplayResult } from '../../apps/farm/app/utils/replay-view.ts'

const unknown: ReplayResult = { outcome: 'outcome-unknown' }
const notStarted: readonly ReplayResult[] = [
  { outcome: 'rejected' },
  { outcome: 'rejected', code: 'busy', message: 'A impressora está ocupada.' },
  { outcome: 'not-sent' },
  { outcome: 'not-sent', code: 'stale-selection' },
]

test('an item without a recorded attempt has no lock', () => {
  assert.equal(createReplayOutcomeLocks().get('item'), null)
})

test('only an uncertain outcome creates a lock', () => {
  for (const result of [{ outcome: 'applied' } as const, ...notStarted]) {
    const locks = createReplayOutcomeLocks()
    locks.record('item', result)
    assert.equal(locks.get('item'), null, JSON.stringify(result))
  }
})

test('an uncertain outcome is returned unchanged on every read', () => {
  const locks = createReplayOutcomeLocks()
  const result: ReplayResult = {
    outcome: 'outcome-unknown',
    code: 'state',
    reasons: ['sem resposta'],
  }
  locks.record('item', result)

  for (let read = 0; read < 3; read++)
    assert.deepEqual(locks.get('item'), {
      outcome: 'outcome-unknown',
      code: 'state',
      reasons: ['sem resposta'],
    })
})

test('a later attempt that did not start does not settle an uncertain one', () => {
  // Two dialogs can have attempts in flight for the same item: the second is
  // typically refused (busy) because the first one may be printing.
  for (const later of notStarted) {
    const locks = createReplayOutcomeLocks()
    locks.record('item', unknown)
    locks.record('item', later)
    assert.deepEqual(locks.get('item'), unknown, JSON.stringify(later))
  }
})

test('a newer uncertain outcome replaces the older one', () => {
  const locks = createReplayOutcomeLocks()
  locks.record('item', unknown)
  locks.record('item', { outcome: 'outcome-unknown', code: 'state' })

  assert.deepEqual(locks.get('item'), {
    outcome: 'outcome-unknown',
    code: 'state',
  })
})

test('a confirmed start releases only its own item', () => {
  const locks = createReplayOutcomeLocks()
  locks.record('item-a', unknown)
  locks.record('item-b', unknown)
  locks.record('item-a', { outcome: 'applied', source: 'cache' })

  assert.equal(locks.get('item-a'), null)
  assert.deepEqual(locks.get('item-b'), unknown)
})

test('the operator check releases only the checked item', () => {
  const locks = createReplayOutcomeLocks()
  locks.record('item-a', unknown)
  locks.record('item-b', unknown)
  locks.confirmPrinterChecked('item-a')
  locks.confirmPrinterChecked('never-recorded')

  assert.equal(locks.get('item-a'), null)
  assert.deepEqual(locks.get('item-b'), unknown)
})

test('an item can be locked again after the operator check', () => {
  const locks = createReplayOutcomeLocks()
  locks.record('item', unknown)
  locks.confirmPrinterChecked('item')
  locks.record('item', unknown)

  assert.deepEqual(locks.get('item'), unknown)
})

test('item keys are exact, including prototype-like and empty ids', () => {
  const locks = createReplayOutcomeLocks()
  locks.record('item', unknown)
  for (const key of ['', 'Item', 'item ', '__proto__', 'constructor'])
    assert.equal(locks.get(key), null, key)

  locks.record('__proto__', unknown)
  assert.deepEqual(locks.get('__proto__'), unknown)
  assert.equal(locks.get('constructor'), null)
})

test('separate lock stores do not share state', () => {
  const first = createReplayOutcomeLocks()
  const second = createReplayOutcomeLocks()
  first.record('item', unknown)

  assert.equal(second.get('item'), null)
  assert.equal(replayOutcomeLocks.get('item'), null)
})
