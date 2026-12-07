import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  openCommandJournal,
  openGuardedJournal,
} from '../../packages/connector/src/control/command-journal.ts'
import { createJournalLifetime } from '../../packages/connector/src/control/journal-lifetime.ts'
import type { ControlObservation } from '../../packages/connector/src/control/pause-dispatcher.ts'
import { provisionKobraLinkPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import type { KobraLinkOwnedFetch } from '../../packages/connector/src/kobralink/client.ts'
import { openFixedKobraLinkControl } from '../../packages/connector/src/kobralink/control-driver.ts'
import { createControlFixture } from '../fixtures/kobralink-integration/control.ts'

const origin = 'http://127.0.0.1:7100'
const printerPath = '/api/v1/printers/printer-1'

function setup(
  t: TestContext,
  options: {
    respond?(path: string, init: RequestInit): Promise<Response> | undefined
    close?(): Promise<void>
    expectedCloseFailure?: Error
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'kobralink-guarded-send-'))
  const credentialFile = join(directory, 'credential.json')
  const identity = {
    bridgeInstance: 'synthetic-bridge',
    origin,
    deviceId: 'synthetic-device',
    id: 'printer-1',
    printerKey: 'kobra',
    revision: 1,
  }
  writeFileSync(
    credentialFile,
    JSON.stringify({
      ...identity,
      version: 1,
      name: 'Connector',
      email: 'c@example.test',
      password: 'synthetic-password',
    }),
    { mode: 0o600 },
  )
  const assignmentId = randomUUID()
  const binding = provisionKobraLinkPrinter(
    {
      assignment_id: assignmentId,
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: identity.printerKey,
    },
    { ...identity, backend: 'kobralink', version: 2, credentialFile },
  )
  const pinned = createControlFixture()
  const observations: (ControlObservation | null)[] = []
  const traffic: {
    method?: string | undefined
    path: string
    body: unknown
  }[] = []
  const controller = new AbortController()
  const fetch: KobraLinkOwnedFetch = (url, init) => {
    const path = new URL(url).pathname
    traffic.push({
      method: init.method,
      path,
      body:
        path.startsWith(printerPath) && typeof init.body === 'string'
          ? JSON.parse(init.body)
          : undefined,
    })
    return options.respond?.(path, init) ?? pinned.fetch(url, init)
  }
  if (options.close) fetch.close = options.close
  const input = { directory, clock: () => 1000 }
  const attempt = openFixedKobraLinkControl({
    binding,
    allowedOrigins: [origin],
    connectionGeneration: 3,
    clock: { monotonicNow: () => 100 },
    publish: (observation) => {
      observations.push(observation)
    },
    signal: controller.signal,
    fetch,
  })
  const cleanup = {
    cancel: () => controller.abort(),
    close: attempt.closeAttempt,
  }
  let finalize = attempt.closeAttempt
  t.after(async () => {
    try {
      await finalize()
    } catch (error) {
      if (error !== options.expectedCloseFailure) throw error
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  function openJournal() {
    const guard = openGuardedJournal(input)
    finalize = guard.revokeAndDrain
    const writer = guard.registerCommandAttempt(randomUUID(), 'kobra', cleanup)
    return {
      guard,
      writer,
      // Match the dispatcher's retention of ordinary driver errors.
      retain<T>(start: () => Promise<T>) {
        return guard
          .retain(writer, async () => {
            try {
              return { ok: true as const, value: await start() }
            } catch (error) {
              return { ok: false as const, error }
            }
          })
          .then((result) => {
            if (!result.ok) throw result.error
            return result.value
          })
      },
    }
  }
  return {
    attempt,
    assignmentId,
    cleanup,
    input,
    observations,
    openJournal,
    next: { binding, signal: controller.signal },
    pinned,
    traffic,
    writes: () =>
      traffic.filter(
        ({ method, path }) => method === 'POST' && path.startsWith(printerPath),
      ),
  }
}

for (const [action, state] of [
  ['pause', 'printing'],
  ['resume', 'paused'],
  ['cancel', 'pausing'],
] as const) {
  test(`guarded ${action} executes one synchronous handoff through the actual factory`, async (t) => {
    const f = setup(t)
    const { guard, writer, retain } = f.openJournal()
    f.pinned.state.printState = state
    await retain(f.attempt.prepare)
    const prepared = await retain(() =>
      f.attempt.driver.guardedPauseOnce({ ...f.next, action }),
    )
    assert.deepEqual(f.writes(), [])
    assert.equal(Object.isFrozen(prepared), true)
    const permit = guard.issuePermit(writer)
    guard.handoff(writer, permit, prepared.send)
    assert.deepEqual(f.writes(), [
      {
        method: 'POST',
        path: `${printerPath}/print/${action}`,
        body: undefined,
      },
    ])
    assert.deepEqual(await retain(prepared.waitForAcknowledgement), {
      acknowledged: true,
    })
    assert.equal(f.writes().length, 1)

    if (action === 'pause') {
      f.pinned.state.printState = 'paused'
      assert.deepEqual(
        await retain(() =>
          f.attempt.driver.waitForPaused({
            ...f.next,
            after: { connectionGeneration: 3, sequence: 1, sentMono: 100 },
          }),
        ),
        {
          assignmentId: f.assignmentId,
          printerKey: 'kobra',
          connectionGeneration: 3,
          sequence: 2,
          ready: true,
          printState: 'paused',
          readyObservedMono: 100,
          printStateObservedMono: 100,
          receivedMono: 100,
        },
      )
    }
  })
}

test('guarded preflight captures the library ID before awaiting and preserves its request', async (t) => {
  const preflight = Promise.withResolvers<Response>()
  let reads = 0
  const f = setup(t, {
    respond(path, init) {
      if (path === printerPath && ++reads === 2) return preflight.promise
      if (path === `${printerPath}/print` && init.method === 'POST')
        return Promise.resolve(Response.json({ accepted: true }))
    },
  })
  const { guard, writer, retain } = f.openJournal()
  f.pinned.state.printState = 'standby'
  await retain(f.attempt.prepare)
  const args = { file: 'kobralink-library:original_1' }
  const pending = retain(() =>
    f.attempt.driver.guardedExecute('start_print', args, f.next),
  )
  assert.deepEqual(f.writes(), [])
  args.file = 'kobralink-library:changed'
  preflight.resolve(
    Response.json({
      id: 'printer-1',
      deviceId: 'synthetic-device',
      name: 'Synthetic Kobra X',
      live: { printState: 'standby', connected: true, updatedAt: Date.now() },
    }),
  )
  const prepared = await pending
  assert.deepEqual(f.writes(), [])
  guard.handoff(writer, guard.issuePermit(writer), prepared.send)
  assert.deepEqual(f.writes(), [
    {
      method: 'POST',
      path: `${printerPath}/print`,
      body: { fileId: 'original_1', excludedObjects: [] },
    },
  ])
  assert.deepEqual(await retain(prepared.waitForAcknowledgement), {
    acknowledged: true,
  })
})

test('revocation during preflight suppresses a late send and waits for the read to end', async (t) => {
  const read = Promise.withResolvers<Response>()
  let reads = 0
  const f = setup(t, {
    respond(path) {
      if (path === printerPath && ++reads === 2) return read.promise
    },
  })
  const { guard, writer, retain } = f.openJournal()
  await retain(f.attempt.prepare)
  const pending = retain(() => f.attempt.driver.guardedPauseOnce(f.next))
  const denial = assert.rejects(pending, { refusal: 'state' })
  const permit = guard.issuePermit(writer)
  const drain = guard.revokeAndDrain()
  await denial
  assert.equal(guard.inspect().state, 'revoking')
  assert.throws(() => openCommandJournal(f.input), /already owned/)
  let handedOff = false
  assert.throws(
    () =>
      guard.handoff(writer, permit, () => {
        handedOff = true
        return undefined
      }),
    /sealed/,
  )
  assert.equal(handedOff, false)
  assert.deepEqual(f.writes(), [])
  read.resolve(new Response(null, { status: 204 }))
  await drain
  assert.equal(guard.inspect().state, 'closed')
  assert.deepEqual(f.writes(), [])
  assert.deepEqual(
    f.observations.map((value) => value?.printState ?? null),
    ['printing', null],
  )
})

test('revocation of a prepared writer prevents use of its actual send closure', async (t) => {
  const f = setup(t)
  const { guard, writer, retain } = f.openJournal()
  await retain(f.attempt.prepare)
  const prepared = await retain(() => f.attempt.driver.guardedPauseOnce(f.next))
  const permit = guard.issuePermit(writer)
  const drain = guard.revokeAndDrain()
  assert.throws(() => guard.handoff(writer, permit, prepared.send), /sealed/)
  await drain
  assert.deepEqual(f.writes(), [])
})

for (const last of ['body', 'transport'] as const) {
  test(`close holds the journal until the delayed ${last} finishes`, async (t) => {
    const response = Promise.withResolvers<Response>()
    const bodyCancelled = Promise.withResolvers<void>()
    const bodyClosed = Promise.withResolvers<void>()
    const transportClosed = Promise.withResolvers<void>()
    const f = setup(t, {
      respond(path) {
        if (path === `${printerPath}/print/pause`) return response.promise
      },
      close: () => transportClosed.promise,
    })
    const { guard, writer, retain } = f.openJournal()
    try {
      await retain(f.attempt.prepare)
      const { send, waitForAcknowledgement } = await retain(() =>
        f.attempt.driver.guardedPauseOnce(f.next),
      )
      guard.handoff(writer, guard.issuePermit(writer), send)
      const acknowledgement = retain(waitForAcknowledgement)
      const drain = guard.revokeAndDrain()
      assert.deepEqual(await acknowledgement, { acknowledged: false })
      assert.equal(guard.inspect().state, 'revoking')
      assert.throws(() => openCommandJournal(f.input), /already owned/)
      response.resolve(
        new Response(
          new ReadableStream({
            cancel() {
              bodyCancelled.resolve()
              return bodyClosed.promise
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
      await bodyCancelled.promise
      const [first, second] =
        last === 'body'
          ? [transportClosed, bodyClosed]
          : [bodyClosed, transportClosed]
      first.resolve()
      await new Promise<void>((resolve) => {
        setImmediate(resolve)
      })
      assert.equal(guard.inspect().state, 'revoking')
      assert.throws(() => openCommandJournal(f.input), /already owned/)
      second.resolve()
      await drain
      assert.equal(guard.inspect().state, 'closed')
      assert.equal(f.writes().length, 1)
    } finally {
      response.resolve(new Response(null, { status: 204 }))
      transportClosed.resolve()
      bodyClosed.resolve()
    }
  })
}

for (const phase of ['reading', 'late response'] as const) {
  test(`owned abort rejection during ${phase} drains before a subsequent actual send`, async (t) => {
    const reading = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    const transportClosed = Promise.withResolvers<void>()
    let reads = 0
    let requestSignal: AbortSignal | null | undefined
    let streamController:
      ReadableStreamDefaultController<Uint8Array> | undefined
    const f = setup(t, {
      respond(path, init) {
        if (path !== printerPath || ++reads !== 2) return
        requestSignal = init.signal
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller
            requestSignal?.addEventListener(
              'abort',
              () => {
                controller.error(requestSignal?.reason)
              },
              { once: true },
            )
          },
          pull() {
            reading.resolve()
          },
        })
        const result = new Response(body, {
          headers: { 'content-type': 'application/json' },
        })
        if (phase === 'reading') return Promise.resolve(result)
        return response.promise.then(() => result)
      },
      close: () => transportClosed.promise,
    })
    const { guard, writer, retain } = f.openJournal()
    const writerFinished = Promise.withResolvers<void>()
    try {
      await retain(f.attempt.prepare)
      const prepared = retain(() => f.attempt.driver.guardedPauseOnce(f.next))
      const rejected = assert.rejects(prepared)
      await reading.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      const pendingWriter = guard.retain(writer, () => writerFinished.promise)
      const drain = guard.revokeAndDrain()
      await rejected
      assert.equal(requestSignal?.aborted, true)
      assert.ok(streamController)
      response.resolve(new Response(null, { status: 204 }))
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(guard.inspect().state, 'revoking')
      assert.throws(() => openCommandJournal(f.input), /already owned/)
      assert.deepEqual(f.writes(), [])
      transportClosed.resolve()
      await f.attempt.closeAttempt()
      assert.equal(guard.inspect().state, 'revoking')
      assert.throws(() => openCommandJournal(f.input), /already owned/)
      writerFinished.resolve()
      await pendingWriter
      await drain
      assert.equal(guard.inspect().state, 'closed')
      const next = openFixedKobraLinkControl({
        binding: f.next.binding,
        allowedOrigins: [origin],
        connectionGeneration: 4,
        clock: { monotonicNow: () => 100 },
        publish() {},
        signal: new AbortController().signal,
        fetch: f.pinned.fetch,
      })
      const nextGuard = openGuardedJournal(f.input)
      const nextWriter = nextGuard.registerCommandAttempt(
        randomUUID(),
        'kobra',
        {
          cancel() {},
          close: next.closeAttempt,
        },
      )
      try {
        await nextGuard.retain(nextWriter, next.prepare)
        const command = await nextGuard.retain(nextWriter, () =>
          next.driver.guardedPauseOnce({
            binding: f.next.binding,
            signal: new AbortController().signal,
          }),
        )
        nextGuard.handoff(
          nextWriter,
          nextGuard.issuePermit(nextWriter),
          command.send,
        )
        assert.deepEqual(
          await nextGuard.retain(nextWriter, command.waitForAcknowledgement),
          { acknowledged: true },
        )
        assert.deepEqual(f.pinned.commands, ['pause'])
        assert.deepEqual(f.writes(), [])
      } finally {
        await nextGuard.revokeAndDrain()
      }
    } finally {
      response.resolve(new Response(null, { status: 204 }))
      transportClosed.resolve()
      writerFinished.resolve()
    }
  })
}

test('an unrelated body failure remains sticky after the owned signal aborts', async (t) => {
  const reading = Promise.withResolvers<void>()
  const failure = new Error('synthetic body transport failure')
  let reads = 0
  const f = setup(t, {
    expectedCloseFailure: failure,
    respond(path, init) {
      if (path !== printerPath || ++reads !== 2) return
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener(
                'abort',
                () => controller.error(failure),
                { once: true },
              )
            },
            pull() {
              reading.resolve()
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
    },
  })
  const { guard, retain } = f.openJournal()
  await retain(f.attempt.prepare)
  const rejected = assert.rejects(
    retain(() => f.attempt.driver.guardedPauseOnce(f.next)),
  )
  await reading.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const drain = guard.revokeAndDrain()
  await rejected
  await assert.rejects(drain, (error: unknown) => error === failure)
  assert.equal(guard.inspect().state, 'poisoned')
  assert.throws(() => openCommandJournal(f.input), /already owned/)
  assert.deepEqual(f.writes(), [])
})

for (const source of [
  'transport',
  'response body',
  'non-aborted AbortError',
] as const) {
  test(`${source} close failure is sticky and never releases the journal owner`, async (t) => {
    const failure =
      source === 'non-aborted AbortError'
        ? new DOMException('synthetic body abort failure', 'AbortError')
        : new Error(`synthetic ${source} close failure`)
    let cleanupCalls = 0
    const f = setup(t, {
      expectedCloseFailure: failure,
      ...(source === 'transport'
        ? {
            close: async () => {
              cleanupCalls++
              throw failure
            },
          }
        : {
            respond(path: string) {
              if (path !== '/api/auth/sign-in/email') return
              return Promise.resolve(
                new Response(
                  new ReadableStream({
                    cancel() {
                      cleanupCalls++
                      throw failure
                    },
                  }),
                  {
                    headers: {
                      'set-cookie':
                        'better-auth.session_token=synthetic-control-token; HttpOnly; Path=/',
                    },
                  },
                ),
              )
            },
          }),
    })
    let released = false
    const guard = createJournalLifetime('journal', () => {
      released = true
    })
    const writer = guard.register(
      {
        journal: 'journal',
        epoch: 'epoch',
        attempt: 'attempt',
        printer: 'kobra',
      },
      f.cleanup,
    )
    await guard.retain(writer, f.attempt.prepare)
    const drain = guard.revokeAndDrain()
    await assert.rejects(drain, (error: unknown) => error === failure)
    assert.equal(guard.inspect().state, 'poisoned')
    assert.equal(guard.revokeAndDrain(), drain)
    const close = f.attempt.closeAttempt()
    assert.equal(f.attempt.closeAttempt(), close)
    await assert.rejects(close, (error: unknown) => error === failure)
    assert.equal(cleanupCalls, 1)
    assert.equal(released, false)
  })
}

test('attempt close stops observation polling without a caller abort', async (t) => {
  const f = setup(t)
  const { guard, writer, retain } = f.openJournal()
  await retain(f.attempt.prepare)
  const { send, waitForAcknowledgement } = await retain(() =>
    f.attempt.driver.guardedPauseOnce(f.next),
  )
  guard.handoff(writer, guard.issuePermit(writer), send)
  await retain(waitForAcknowledgement)
  const observation = retain(() =>
    f.attempt.driver.waitForPaused({
      ...f.next,
      after: { connectionGeneration: 3, sequence: 1, sentMono: 100 },
    }),
  )
  await new Promise<void>((resolve) => {
    setImmediate(resolve)
  })
  assert.equal(f.traffic.filter(({ path }) => path === printerPath).length, 3)
  await f.attempt.closeAttempt()
  assert.equal(f.next.signal.aborted, false)
  assert.equal(await observation, null)
  assert.equal(f.traffic.filter(({ path }) => path === printerPath).length, 3)
  assert.deepEqual(
    f.observations.map((value) => value?.printState ?? null),
    ['printing', null],
  )
})

test('a malformed guarded acknowledgement leaves the command outcome unknown', async (t) => {
  const f = setup(t)
  const { guard, writer, retain } = f.openJournal()
  await retain(f.attempt.prepare)
  f.pinned.state.malformed = true
  const prepared = await retain(() => f.attempt.driver.guardedPauseOnce(f.next))
  guard.handoff(writer, guard.issuePermit(writer), prepared.send)
  assert.deepEqual(await retain(prepared.waitForAcknowledgement), {
    acknowledged: false,
  })
  assert.equal(f.writes().length, 1)
})

test('guarded refusals write nothing and legacy two-axis home still sends sequentially', async (t) => {
  for (const [action, args, refusal] of [
    ['home', { axes: ['x', 'z'] }, 'unsupported-action'],
    ['set_light', { on: true, brightness: 50 }, 'invalid-command'],
    [
      'start_print',
      { file: 'kobralink-library:../invalid' },
      'invalid-command',
    ],
    ['emergency_stop', {}, 'unsupported-action'],
  ] as const) {
    const f = setup(t)
    f.pinned.state.printState = 'standby'
    await f.attempt.prepare()
    await assert.rejects(
      f.attempt.driver.guardedExecute(action, args, f.next),
      { refusal },
    )
    assert.deepEqual(f.writes(), [])
    assert.equal(f.traffic.filter(({ path }) => path === printerPath).length, 1)
  }

  const firstAxis = Promise.withResolvers<Response>()
  let axes = 0
  let guards = 0
  const f = setup(t, {
    respond(path) {
      if (path === `${printerPath}/axis` && ++axes === 1)
        return firstAxis.promise
    },
  })
  f.pinned.state.printState = 'standby'
  await f.attempt.prepare()
  const pending = f.attempt.driver.execute(
    'home',
    { axes: ['x', 'z'] },
    {
      ...f.next,
      beforeSend: () => {
        guards++
        return true
      },
    },
  )
  await new Promise<void>((resolve) => {
    setImmediate(resolve)
  })
  assert.deepEqual(f.writes(), [
    {
      method: 'POST',
      path: `${printerPath}/axis`,
      body: { axis: 1, moveType: 2, distance: 0 },
    },
  ])
  firstAxis.resolve(new Response(null, { status: 204 }))
  assert.deepEqual(await pending, { acknowledged: true })
  assert.deepEqual(
    f.writes().map(({ body }) => body),
    [
      { axis: 1, moveType: 2, distance: 0 },
      { axis: 3, moveType: 2, distance: 0 },
    ],
  )
  assert.deepEqual(
    f.traffic.slice(2).map(({ method, path }) => [method, path]),
    [
      ['GET', printerPath],
      ['POST', `${printerPath}/axis`],
      ['GET', printerPath],
      ['POST', `${printerPath}/axis`],
    ],
  )
  assert.equal(guards, 1)
})
