import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import type { PauseDriver } from '../../packages/connector/src/control/pause-dispatcher.ts'

type GuardedSend = NonNullable<
  Awaited<ReturnType<NonNullable<PauseDriver['guardedExecute']>>>
>
const token = Symbol.for('pause-router-guarded-family')
let writes = 0
let preparations = 0
let releaseClose = () => {}
let closeStarted = false
let guarded = true
let lastSend: GuardedSend | undefined
const open = (config: { signal: AbortSignal }) => {
  let closed = false
  const prepareSend: NonNullable<PauseDriver['guardedExecute']> = async (
    _action,
    args,
    input,
  ) => {
    preparations++
    const snapshot = Object.freeze({ ...args })
    let sent = false
    const send: GuardedSend = {
      send() {
        if (closed || config.signal.aborted || input.signal.aborted || sent)
          throw new Error('Retired send')
        assert.deepEqual(snapshot, {})
        sent = true
        writes++
        return undefined
      },
      async waitForAcknowledgement() {
        return { acknowledged: true }
      },
    }
    lastSend = send
    return send
  }
  const driver: PauseDriver = {
    ...(guarded
      ? ({
          guardedExecute: prepareSend,
          guardedPauseOnce: (input) =>
            prepareSend(input.action ?? 'pause', input.args ?? {}, input),
        } satisfies Pick<PauseDriver, 'guardedExecute' | 'guardedPauseOnce'>)
      : {}),
    async execute(_action, _args, input) {
      if (input.beforeSend()) writes++
      return { acknowledged: true }
    },
    async pauseOnce(input) {
      if (input.beforeSend()) writes++
      return { acknowledged: true }
    },
    async waitForPaused() {
      return null
    },
  }
  return {
    driver,
    async prepare() {},
    async close() {
      closed = true
      closeStarted = true
      await new Promise<void>((resolve) => {
        releaseClose = resolve
      })
    },
  }
}
Object.defineProperty(globalThis, token, { configurable: true, value: open })
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.endsWith('/runtime/pause-driver-router.ts') &&
      specifier === '../moonraker/pause-driver.ts'
    )
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent("export const openFixedMoonrakerPause = config => globalThis[Symbol.for('pause-router-guarded-family')](config)")}`,
      }
    if (
      context.parentURL?.endsWith('/runtime/pause-driver-router.ts') &&
      specifier === '../moonraker/control-support.ts'
    ) {
      const original = new URL(
        '../../packages/connector/src/moonraker/control-support.ts',
        import.meta.url,
      ).href
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(`export * from '${original}'; export const detectMoonrakerObjects = async () => ['heater_bed']; export const detectMoonrakerComponents = async () => [];`)}`,
      }
    }
    return next(specifier, context)
  },
})
const { createPauseDriverRouter } =
  await import('../../packages/connector/src/runtime/pause-driver-router.ts')
after(() => {
  hooks.deregister()
  Reflect.deleteProperty(globalThis, token)
})

function fixture() {
  writes = 0
  preparations = 0
  closeStarted = false
  const registry = createPrinterBindingRegistry({
    allowedOrigins: ['http://127.0.0.1:7125'],
  })
  const provision = () =>
    registry.provision({
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: randomUUID(),
      moonraker_origin: 'http://127.0.0.1:7125',
    })
  const binding = provision()
  const owner = new AbortController()
  const router = createPauseDriverRouter({
    allowedOrigins: ['http://127.0.0.1:7125'],
    limits: {
      maxMessageBytes: 4096,
      connectTimeoutMs: 500,
      requestTimeoutMs: 500,
      staleAfterMs: 2000,
      reconnectMinMs: 100,
      reconnectMaxMs: 100,
    },
    clock: { monotonicNow: () => 1 },
    observe: () => true,
  })
  const input = { binding, signal: owner.signal }
  const close = async () => {
    const pending = router.closeAttempt(binding)
    releaseClose()
    await pending
  }
  return { registry, provision, binding, owner, router, input, close }
}

test('real router preserves the family handoff, exact once and legacy paths', async () => {
  const f = fixture()
  await f.router.prepare(f.input)
  try {
    const args: Record<string, unknown> = {}
    const send = await f.router.guardedExecute!('pause', args, f.input)
    args.unexpected = true
    assert.equal(send, lastSend)
    assert.equal(writes, 0)
    assert.ok(send)
    assert.equal(send.send(), undefined)
    assert.equal(writes, 1)
    assert.throws(() => send.send())
    assert.deepEqual(await send.waitForAcknowledgement(), {
      acknowledged: true,
    })
    const pause = await f.router.guardedPauseOnce!(f.input)
    assert.equal(pause, lastSend)
    assert.equal(writes, 1)
    pause!.send()
    await f.router.execute('pause', {}, { ...f.input, beforeSend: () => false })
    await f.router.pauseOnce({ ...f.input, beforeSend: () => true })
    assert.equal(writes, 3)
  } finally {
    await f.close()
  }
})

test('wrong binding, unsupported action, invalid arguments and retired binding never reach the family', async () => {
  const f = fixture()
  await f.router.prepare(f.input)
  try {
    await assert.rejects(
      f.router.guardedExecute!(
        'pause',
        {},
        { ...f.input, binding: f.provision() },
      ),
    )
    await assert.rejects(
      f.router.guardedExecute!('set_light', { on: true }, f.input),
    )
    await f.router.detect(f.binding)
    assert.ok(f.router.controls(f.binding).includes('set_temperature'))
    await assert.rejects(
      f.router.guardedExecute!(
        'set_temperature',
        { heater: 'bed', target_c: 121 },
        f.input,
      ),
    )
    await assert.rejects(
      f.router.guardedExecute!('pause', { unexpected: true }, f.input),
    )
    await assert.rejects(
      f.router.guardedPauseOnce!({ ...f.input, args: { unexpected: true } }),
    )
    f.registry.retire(f.binding)
    await assert.rejects(f.router.guardedPauseOnce!(f.input))
    assert.equal(preparations, 0)
    assert.equal(writes, 0)
  } finally {
    await f.close()
  }
})

test('cancellation and delayed close retain actual family ownership', async () => {
  const f = fixture()
  await f.router.prepare(f.input)
  const send = await f.router.guardedPauseOnce!(f.input)
  f.owner.abort()
  assert.throws(() => send!.send())
  const closing = f.router.closeAttempt(f.binding)
  assert.equal(closeStarted, true)
  await assert.rejects(
    f.router.prepare({ ...f.input, signal: new AbortController().signal }),
  )
  assert.equal(writes, 0)
  releaseClose()
  await closing
})

test('a legacy-only family refuses guarded preparation while preserving legacy execution', async () => {
  guarded = false
  const f = fixture()
  try {
    await f.router.prepare(f.input)
    await assert.rejects(f.router.guardedExecute!('pause', {}, f.input))
    await assert.rejects(f.router.guardedPauseOnce!(f.input))
    assert.equal(writes, 0)
    await f.router.execute('pause', {}, { ...f.input, beforeSend: () => true })
    assert.equal(writes, 1)
  } finally {
    await f.close()
    guarded = true
  }
})
