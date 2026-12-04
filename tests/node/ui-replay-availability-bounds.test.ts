// SPDX-License-Identifier: AGPL-3.0-or-later
// Replay availability boundaries: only synthetic, in-process sessions. Version
// and receipt matching belong to library-replay-audit, not to this module.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  AVAILABILITY_WAIT_MS,
  checkReplayConnection,
  replayWithFreshAvailability,
} from '../../apps/farm/app/utils/replay-availability.ts'
import type { ReplayControl } from '../../apps/farm/app/utils/replay-live.ts'

const args = { sha256: 'a'.repeat(64), plate: 2, ams_mapping: [1, 0] }
const always = () => true

type Outcome = Awaited<ReturnType<ReplayControl['issueControlCommand']>>

function session(
  options: {
    admitted?: readonly string[] | null
    outcome?: () => Promise<Outcome>
    dispose?: () => Promise<void>
  } = {},
) {
  const sent: unknown[][] = []
  const calls = { close: 0, dispose: 0 }
  const control: ReplayControl = {
    ...(options.admitted === null
      ? {}
      : { admittedActions: options.admitted ?? ['start_library_print'] }),
    async issueControlCommand(...command) {
      sent.push(command)
      return options.outcome ? options.outcome() : 'applied'
    },
    close() {
      calls.close++
    },
    async dispose() {
      calls.dispose++
      await options.dispose?.()
    },
  }
  return { control, sent, calls }
}

/** Runs a replay on a fake clock until it settles. */
async function settle<T>(t: TestContext, start: () => Promise<T>): Promise<T> {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let done = false
  const result = start().finally(() => (done = true))
  for (let step = 0; !done && step < 200; step++) {
    await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.tick(250)
  }
  assert.ok(done, 'the replay did not settle')
  return result
}

test('availability lost during the handshake sends no command', async (t) => {
  let live = true
  let connects = 0
  const opened = session()
  const result = await settle(t, () =>
    replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => {
        connects++
        live = false
        return opened.control
      },
      args,
    }),
  )
  assert.deepEqual(result, { outcome: 'not-sent', code: 'availability-stale' })
  assert.deepEqual(opened.sent, [])
  // Every admitted session is released, used or not.
  assert.equal(opened.calls.close, connects)
  assert.equal(opened.calls.dispose, connects)
})

test('a session without reported actions is also held back when stale', async (t) => {
  let live = true
  const opened = session({ admitted: null })
  const result = await settle(t, () =>
    replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => {
        live = false
        return opened.control
      },
      args,
    }),
  )
  assert.deepEqual(result, { outcome: 'not-sent', code: 'availability-stale' })
  assert.deepEqual(opened.sent, [])
})

test('a retry after an unsent attempt cannot send on stale availability', async (t) => {
  let live = true
  const first = session({
    outcome: async () => {
      live = false
      return undefined
    },
  })
  const later = session()
  let connects = 0
  const result = await settle(t, () =>
    replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => (connects++ ? later.control : first.control),
      args,
    }),
  )
  assert.deepEqual(result, { outcome: 'not-sent', code: 'availability-stale' })
  assert.equal(first.sent.length, 1)
  assert.deepEqual(later.sent, [])
})

test('availability that returns on a new admission sends exactly once', async (t) => {
  let live = true
  const lost = session()
  const fresh = session()
  let connects = 0
  const result = await settle(t, () =>
    replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => {
        live = connects > 0
        return connects++ ? fresh.control : lost.control
      },
      args,
    }),
  )
  assert.deepEqual(result, { outcome: 'applied' })
  assert.deepEqual(lost.sent, [])
  assert.deepEqual(fresh.sent, [['start_library_print', args]])
})

test('a selection changed during the handshake stays a stale selection', async () => {
  let selected = true
  let live = true
  let connects = 0
  const opened = session()
  const result = await replayWithFreshAvailability({
    isLive: () => live,
    current: () => selected,
    connect: async () => {
      connects++
      selected = false
      live = false
      return opened.control
    },
    args,
  })
  assert.deepEqual(result, { outcome: 'not-sent', code: 'stale-selection' })
  assert.deepEqual(opened.sent, [])
  assert.equal(connects, 1)
  assert.equal(opened.calls.dispose, 1)
})

test('a changed selection sends nothing and opens nothing, live or not', async () => {
  for (const live of [true, false]) {
    let connects = 0
    const result = await replayWithFreshAvailability({
      isLive: () => live,
      current: () => false,
      connect: async () => {
        connects++
        return session().control
      },
      args,
    })
    assert.deepEqual(result, { outcome: 'not-sent', code: 'stale-selection' })
    assert.equal(connects, 0)
  }
})

test('the freshness wait ends at its limit without opening a session', async (t) => {
  assert.equal(AVAILABILITY_WAIT_MS, 15_000)
  let connects = 0
  let elapsed = 0
  const result = await settle(t, async () => {
    const started = Date.now()
    const outcome = await replayWithFreshAvailability({
      isLive: () => false,
      current: always,
      connect: async () => {
        connects++
        return session().control
      },
      args,
    })
    elapsed = Date.now() - started
    return outcome
  })
  assert.deepEqual(result, { outcome: 'not-sent', code: 'availability-stale' })
  assert.equal(elapsed, AVAILABILITY_WAIT_MS)
  assert.equal(connects, 0)
})

test('a zero wait admits only availability that is already fresh', async () => {
  for (const live of [false, true]) {
    const opened = session()
    const result = await replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => opened.control,
      args,
      waitMs: 0,
    })
    assert.deepEqual(
      result,
      live
        ? { outcome: 'applied' }
        : { outcome: 'not-sent', code: 'availability-stale' },
    )
    assert.equal(opened.sent.length, live ? 1 : 0)
  }
})

test('a capability with no admitted actions never sends', async (t) => {
  const opened = session({
    admitted: [],
    // A failed disposal must not turn a refusal into a send.
    dispose: async () => {
      throw Error('disposal failed')
    },
  })
  const result = await settle(t, () =>
    replayWithFreshAvailability({
      isLive: always,
      current: always,
      connect: async () => opened.control,
      args,
    }),
  )
  assert.deepEqual(result, { outcome: 'not-sent', code: 'availability-stale' })
  assert.deepEqual(opened.sent, [])
})

test('authorized availability sends the given arguments unchanged', async () => {
  for (const admitted of [['pause', 'start_library_print'], null]) {
    const opened = session({ admitted })
    const result = await replayWithFreshAvailability({
      isLive: always,
      current: always,
      connect: async () => opened.control,
      args,
    })
    assert.deepEqual(result, { outcome: 'applied' })
    assert.equal(opened.sent.length, 1)
    assert.equal(opened.sent[0]![0], 'start_library_print')
    assert.equal(opened.sent[0]![1], args)
  }
})

test('a rejected or uncertain command is never sent again', async () => {
  const cases: [() => Promise<Outcome>, string][] = [
    [async () => 'rejected', 'rejected'],
    [async () => 'outcome-unknown', 'outcome-unknown'],
    [
      async () => {
        throw Error('reply lost')
      },
      'outcome-unknown',
    ],
  ]
  for (const [outcome, expected] of cases) {
    let live = true
    let connects = 0
    const opened = session({
      // Going stale after the send never rewrites what happened to it.
      outcome: () => {
        live = false
        return outcome()
      },
    })
    const result = await replayWithFreshAvailability({
      isLive: () => live,
      current: always,
      connect: async () => {
        connects++
        return opened.control
      },
      args,
    })
    assert.deepEqual(result, { outcome: expected })
    assert.equal(connects, 1)
    assert.equal(opened.sent.length, 1)
  }
})

test('a Connector refusal code is kept over the handshake failure', async () => {
  let connects = 0
  const result = await replayWithFreshAvailability({
    isLive: always,
    current: always,
    connect: async (onState) => {
      connects++
      onState({ kind: 'settled', outcome: 'rejected', code: 'busy' })
      throw Error('File session closed')
    },
    args,
  })
  assert.deepEqual(result, { outcome: 'not-sent', code: 'busy' })
  assert.equal(connects, 1)
})

test('the connection check rejects an uncovered capability and sends nothing', async () => {
  for (const admitted of [[], ['start_print', 'pause']]) {
    const opened = session({ admitted })
    assert.equal(await checkReplayConnection(async () => opened.control), false)
    assert.deepEqual(opened.sent, [])
    assert.deepEqual(opened.calls, { close: 1, dispose: 1 })
  }
  const unreported = session({
    admitted: null,
    dispose: async () => {
      throw Error('disposal failed')
    },
  })
  assert.equal(
    await checkReplayConnection(async () => unreported.control),
    true,
  )
  assert.deepEqual(unreported.sent, [])
  assert.deepEqual(unreported.calls, { close: 1, dispose: 1 })
})
