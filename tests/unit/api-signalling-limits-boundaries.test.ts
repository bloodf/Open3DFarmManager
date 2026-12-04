import { describe, expect, it, vi } from 'vitest'
import {
  acceptSignallingMessage,
  consumeSignallingMessageToken,
  SignallingWebSocketResources,
  type SignallingResourceClock,
  type SignallingSocketPort,
} from '../../apps/farm/server/services/signalling-websocket-limits.ts'

// The limits only need the boundary's constants; keep the session and password
// stack that the boundary also imports out of this pure test.
vi.mock('../../apps/farm/server/services/authenticated-session.ts', () => ({
  sealedSessionRecordId: () => {
    throw new Error('not available in this test')
  },
}))

const NATIVE_MAX = 12 * 1024
const PENDING_MAX = 32 * 1024

function fixture() {
  let now = 0
  const timers = new Set<() => void>()
  const clock: SignallingResourceClock = {
    now: () => now,
    after(_delay, callback) {
      timers.add(callback)
      return () => {
        timers.delete(callback)
      }
    },
  }
  const resources = new SignallingWebSocketResources(clock)
  return {
    resources,
    timers,
    setTime(value: number) {
      now = value
    },
  }
}

function socket(overrides: Partial<SignallingSocketPort> = {}) {
  const state = { buffered: 0 }
  const port = {
    bufferedAmount: vi.fn(() => state.buffered),
    send: vi.fn<(text: string) => void>(),
    terminate: vi.fn<() => void>(),
    ...overrides,
  }
  return { port, state }
}

function open(
  resources: SignallingWebSocketResources,
  overrides: Partial<SignallingSocketPort> = {},
) {
  const peer = socket(overrides)
  const handle = resources.reserve(peer.port)
  if (!handle) throw new Error('expected a resource handle')
  return { ...peer, handle }
}

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('signalling frame size limits', () => {
  // Each "é" is one UTF-16 code unit and two UTF-8 bytes.
  const atLimit = 'é'.repeat(NATIVE_MAX / 2)
  const overLimit = `${atLimit}a`

  it('measures inbound frames in UTF-8 bytes and never processes an oversized one', async () => {
    const { resources } = fixture()
    const process = vi.fn(async () => {})
    const peer = open(resources)

    expect(resources.receive(peer.handle, atLimit, process)).toBe(true)
    await settle()
    expect(resources.receive(peer.handle, overLimit, process)).toBe(false)

    expect(overLimit.length).toBeLessThan(NATIVE_MAX)
    expect(process.mock.calls).toEqual([[atLimit]])
    expect(peer.port.terminate).toHaveBeenCalledTimes(1)
    resources.dispose()
  })

  it('measures outbound frames in UTF-8 bytes and never writes an oversized one', () => {
    const { resources } = fixture()
    const peer = open(resources)

    expect(resources.send(peer.handle, atLimit)).toBe(true)
    expect(resources.send(peer.handle, overLimit)).toBe(false)

    expect(peer.port.send.mock.calls).toEqual([[atLimit]])
    expect(peer.port.terminate).toHaveBeenCalledTimes(1)
  })
})

describe('signalling backpressure', () => {
  it.each([0, 1])(
    'adds socket, retained and incoming bytes for inbound frames (%i byte over)',
    async (excess) => {
      const { resources } = fixture()
      const gate = deferred()
      const peer = open(resources)
      const process = () => gate.promise
      const frame = 'x'.repeat(NATIVE_MAX)
      expect(resources.receive(peer.handle, frame, process)).toBe(true)
      expect(resources.receive(peer.handle, frame, process)).toBe(true)
      peer.state.buffered = 4096

      const incoming = 'y'.repeat(PENDING_MAX - 2 * NATIVE_MAX - 4096 + excess)
      expect(resources.receive(peer.handle, incoming, process)).toBe(!excess)
      expect(peer.port.terminate).toHaveBeenCalledTimes(excess)

      resources.dispose()
      gate.resolve()
      await settle()
    },
  )

  it.each([0, 1])(
    'counts unprocessed inbound bytes against outbound frames (%i byte over)',
    async (excess) => {
      const { resources } = fixture()
      const gate = deferred()
      const peer = open(resources)
      resources.receive(peer.handle, 'x'.repeat(NATIVE_MAX), () => gate.promise)
      peer.state.buffered = PENDING_MAX - NATIVE_MAX - 10

      expect(resources.send(peer.handle, 'y'.repeat(10 + excess))).toBe(!excess)
      expect(peer.port.send).toHaveBeenCalledTimes(1 - excess)

      resources.dispose()
      gate.resolve()
      await settle()
    },
  )

  it('releases inbound bytes once their processor settles', async () => {
    const { resources } = fixture()
    const peer = open(resources)
    const frame = 'x'.repeat(NATIVE_MAX)
    for (let i = 0; i < 6; i++) {
      expect(resources.receive(peer.handle, frame, async () => {})).toBe(true)
      await settle()
    }
    peer.state.buffered = PENDING_MAX - 1
    expect(resources.send(peer.handle, 'a')).toBe(true)
    expect(peer.port.terminate).not.toHaveBeenCalled()
    resources.dispose()
  })

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'fails closed on a buffered amount of %s in either direction',
    (buffered) => {
      const { resources } = fixture()
      const inbound = open(resources)
      const outbound = open(resources)
      inbound.state.buffered = buffered
      outbound.state.buffered = buffered
      const process = vi.fn(async () => {})

      expect(resources.receive(inbound.handle, 'a', process)).toBe(false)
      expect(resources.send(outbound.handle, 'a')).toBe(false)

      expect(process).not.toHaveBeenCalled()
      expect(outbound.port.send).not.toHaveBeenCalled()
      expect(inbound.port.terminate).toHaveBeenCalledTimes(1)
      expect(outbound.port.terminate).toHaveBeenCalledTimes(1)
    },
  )
})

describe('signalling per-session isolation', () => {
  it('discards only the refused session queue when its frame count overflows', async () => {
    const { resources } = fixture()
    const gate = deferred()
    const noisy = open(resources)
    const quiet = open(resources)
    const processed: string[] = []
    const process = async (text: string) => {
      processed.push(text)
      await gate.promise
    }
    expect(resources.receive(quiet.handle, 'quiet-1', process)).toBe(true)
    for (let i = 1; i <= 8; i++)
      expect(resources.receive(noisy.handle, `noisy-${i}`, process)).toBe(true)
    expect(resources.receive(quiet.handle, 'quiet-2', process)).toBe(true)

    expect(resources.receive(noisy.handle, 'noisy-9', process)).toBe(false)
    gate.resolve()
    await settle()

    expect(processed).toEqual(['quiet-1', 'noisy-1', 'quiet-2'])
    expect(noisy.port.terminate).toHaveBeenCalledTimes(1)
    expect(quiet.port.terminate).not.toHaveBeenCalled()
    expect(resources.send(quiet.handle, 'still open')).toBe(true)
    resources.dispose()
  })

  it('closes a failed processor session without running its queued frames', async () => {
    const { resources } = fixture()
    const gate = deferred()
    const failing = open(resources)
    const healthy = open(resources)
    const process = vi.fn((_text: string) => gate.promise)
    resources.receive(failing.handle, 'first', process)
    resources.receive(failing.handle, 'queued', process)

    gate.reject(new Error('processor failed'))
    await settle()

    expect(process.mock.calls).toEqual([['first']])
    expect(failing.port.terminate).toHaveBeenCalledTimes(1)
    expect(resources.send(failing.handle, 'late')).toBe(false)
    expect(resources.send(healthy.handle, 'ok')).toBe(true)
    resources.dispose()
  })

  it('closes only the session whose socket write or upgrade work throws', async () => {
    const { resources, timers } = fixture()
    const writer = open(resources, {
      send: () => {
        throw new Error('write failed')
      },
    })
    const worker = open(resources)
    const healthy = open(resources)

    expect(resources.send(writer.handle, 'a')).toBe(false)
    await expect(
      resources.work(worker.handle, async () => {
        throw new Error('unseal failed')
      }),
    ).resolves.toEqual({ ok: false })

    expect(writer.port.terminate).toHaveBeenCalledTimes(1)
    expect(worker.port.terminate).toHaveBeenCalledTimes(1)
    expect(healthy.port.terminate).not.toHaveBeenCalled()
    // Admission and lifetime timers remain for the healthy session alone.
    expect(timers.size).toBe(2)
    await expect(
      resources.work(healthy.handle, async () => 'record'),
    ).resolves.toEqual({ ok: true, value: 'record' })
    resources.dispose()
  })

  it('treats a handle from another resource pool as inert', async () => {
    const first = fixture()
    const second = fixture()
    const owner = open(first.resources)
    const other = open(second.resources)
    const operation = vi.fn(async () => {})

    expect(second.resources.finishPreauth(owner.handle)).toBe(false)
    expect(second.resources.send(owner.handle, 'a')).toBe(false)
    expect(second.resources.receive(owner.handle, 'a', operation)).toBe(false)
    await expect(
      second.resources.work(owner.handle, operation),
    ).resolves.toEqual({ ok: false })
    second.resources.close(owner.handle)

    expect(operation).not.toHaveBeenCalled()
    expect(owner.port.terminate).not.toHaveBeenCalled()
    expect(other.port.terminate).not.toHaveBeenCalled()
    expect(first.resources.send(owner.handle, 'a')).toBe(true)
    first.resources.dispose()
    second.resources.dispose()
  })
})

describe('signalling slot accounting', () => {
  it('frees one preauth place however often one session finishes admission', () => {
    const { resources } = fixture()
    const peers = Array.from({ length: 16 }, () => open(resources))
    const first = peers[0]!

    expect(resources.finishPreauth(first.handle)).toBe(true)
    expect(resources.finishPreauth(first.handle)).toBe(true)
    // Closing an admitted session must not free a second preauth place.
    resources.close(first.handle)

    expect(resources.reserve(socket().port)).not.toBeNull()
    expect(resources.reserve(socket().port)).toBeNull()
    resources.dispose()
  })

  it('caps admitted sessions at 64 and reuses only a released slot', () => {
    const { resources } = fixture()
    const peers = Array.from({ length: 64 }, () => {
      const peer = open(resources)
      resources.finishPreauth(peer.handle)
      return peer
    })
    const refused = socket()

    expect(resources.reserve(refused.port)).toBeNull()
    expect(refused.port.terminate).toHaveBeenCalledTimes(1)
    for (const peer of peers) expect(peer.port.terminate).not.toHaveBeenCalled()

    resources.close(peers[0]!.handle)
    expect(resources.reserve(socket().port)).not.toBeNull()
    expect(resources.reserve(socket().port)).toBeNull()
    resources.dispose()
  })

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a reservation at clock %s without holding capacity or timers',
    (now) => {
      const { resources, timers, setTime } = fixture()
      setTime(now)
      for (let i = 0; i < 16; i++) {
        const refused = socket()
        expect(resources.reserve(refused.port)).toBeNull()
        expect(refused.port.terminate).toHaveBeenCalledTimes(1)
      }
      expect(timers.size).toBe(0)

      setTime(0)
      for (let i = 0; i < 16; i++) open(resources)
      resources.dispose()
      expect(timers.size).toBe(0)
    },
  )

  it('closes a live session when the clock stops being finite', () => {
    const { resources, timers, setTime } = fixture()
    const peer = open(resources)

    setTime(Number.NaN)
    expect(resources.send(peer.handle, 'a')).toBe(false)

    expect(peer.port.send).not.toHaveBeenCalled()
    expect(peer.port.terminate).toHaveBeenCalledTimes(1)
    expect(timers.size).toBe(0)
  })

  it('closes once, using the close code only when the socket supports it', () => {
    const { resources } = fixture()
    const close = vi.fn<(code: number, reason: string) => void>()
    const graceful = open(resources, { close })
    const abrupt = open(resources)
    const reason = { code: 4000, reason: 'test closure' }

    for (const peer of [graceful, abrupt]) {
      resources.close(peer.handle, reason)
      resources.close(peer.handle, reason)
    }

    expect(close.mock.calls).toEqual([[4000, 'test closure']])
    expect(graceful.port.terminate).not.toHaveBeenCalled()
    expect(abrupt.port.terminate).toHaveBeenCalledTimes(1)
  })
})

describe('signalling message bucket', () => {
  it.each([999, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses time %s without spending or minting tokens',
    (now) => {
      const bucket = { tokens: 5, updatedAt: 1000 }

      expect(consumeSignallingMessageToken(bucket, now)).toBe(false)

      expect(bucket).toEqual({ tokens: 5, updatedAt: 1000 })
    },
  )

  it('caps the refill after a long idle period at the burst capacity', () => {
    const bucket = { tokens: 0, updatedAt: 0 }
    const day = 24 * 60 * 60 * 1000
    let accepted = 0
    while (accepted <= 60 && consumeSignallingMessageToken(bucket, day))
      accepted++
    expect(accepted).toBe(60)
  })

  it('accumulates partial refills across refused attempts', () => {
    const bucket = { tokens: 0, updatedAt: 0 }

    expect(consumeSignallingMessageToken(bucket, 50)).toBe(false)
    expect(consumeSignallingMessageToken(bucket, 100)).toBe(true)
    expect(consumeSignallingMessageToken(bucket, 100)).toBe(false)
  })

  it('limits only the exhausted session, preferring the caller handler', () => {
    const exhausted = { tokens: 0, updatedAt: 0 }
    const fresh = { tokens: 1, updatedAt: 0 }
    const onLimit = vi.fn()
    const close = vi.fn<(code: number, reason: string) => void>()
    const handled = socket({ close }).port
    const bare = socket().port

    expect(acceptSignallingMessage(exhausted, 0, handled, onLimit)).toBe(false)
    expect(onLimit).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    expect(handled.terminate).not.toHaveBeenCalled()

    expect(acceptSignallingMessage(exhausted, 0, bare)).toBe(false)
    expect(bare.terminate).toHaveBeenCalledTimes(1)

    expect(acceptSignallingMessage(fresh, 0, handled, onLimit)).toBe(true)
    expect(onLimit).toHaveBeenCalledTimes(1)
  })
})
