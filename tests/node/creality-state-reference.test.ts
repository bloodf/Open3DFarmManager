import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeCrealityStatus } from '../../packages/connector/src/creality/index.ts'

// CrealityPrint 6262848e302b8c0d593f2b341cd01310aa2f58a1:
// applyDeviceData(n,i) copies i.state unchanged, as does setDataFromOldPrinter.
// The stock UI enum identifies 2 COMPLETE, 3 FAILED, 4 ABORT and 5 PAUSED.
// Orca 07f38df2a4fd3439cffbf991ee41ee99ec71fbee does not qualify these phases.
test('stock state preserves explicit terminal evidence separately from generic state', () => {
  for (const [state, expected] of [
    [0, { state: 'idle' }],
    [1, { state: 'printing' }],
    [2, { state: 'idle', jobPhase: 'completed' }],
    [3, { state: 'error', jobPhase: 'failed' }],
    [4, { state: 'idle', jobPhase: 'cancelled' }],
    [5, { state: 'paused' }],
  ] as const)
    assert.deepEqual(decodeCrealityStatus(JSON.stringify({ state })), expected)
})

test('unsupported stock states and absent fields never invent a phase or success', () => {
  for (const state of [6, 7, 8, -1, 99, 1.5, '2', null])
    assert.deepEqual(
      decodeCrealityStatus(JSON.stringify({ state, unknown: 123 })),
      {},
    )
  assert.deepEqual(decodeCrealityStatus('{}'), {})
})

test('documented object errors signal device error independently of job termination', () => {
  for (const err of [
    { errcode: 123 },
    { key: 456 },
    { errcode: 0, key: -1 },
    4,
  ]) {
    assert.deepEqual(decodeCrealityStatus(JSON.stringify({ err })), {
      state: 'error',
    })
    assert.deepEqual(decodeCrealityStatus(JSON.stringify({ state: 1, err })), {
      state: 'error',
    })
    assert.deepEqual(decodeCrealityStatus(JSON.stringify({ state: 2, err })), {
      state: 'error',
      jobPhase: 'completed',
    })
  }
  for (const err of [
    0,
    {},
    { errcode: 0, key: 0 },
    { errcode: '123' },
    { key: null },
    [],
    null,
  ])
    assert.deepEqual(decodeCrealityStatus(JSON.stringify({ err })), {})
})
