import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  ConnectorLibraryRelayHub,
  RELAY_MAX_QUEUED_PER_AGENT,
} from '../../apps/farm/server/utils/library/connector-relay.ts'
import {
  LIBRARY_RELAY_MAX_PURGE,
  LIBRARY_RELAY_MAX_READ,
  LIBRARY_RELAY_MAX_SWEEP,
} from '../../packages/farm-protocol/src/library-relay.ts'

// Pure in-process hub: authentication is a double, no socket, database or disk.
const identities = {
  owner: { farmId: 'farm', agentId: 'connector' },
  otherAgent: { farmId: 'farm', agentId: 'other-connector' },
  otherFarm: { farmId: 'other-farm', agentId: 'connector' },
}
const as = (who: string) => new Headers({ 'x-test-identity': who })
const owner = as('owner')
const common = identities.owner
const hash = 'a'.repeat(64)
const CLAIM_MS = 10_000
const RUN_MS = 5_000
const POLL_MS = 2_000

let hub: ConnectorLibraryRelayHub
let gate: Promise<void> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  gate = undefined
  hub = new ConnectorLibraryRelayHub({
    authenticate: async (headers) => {
      await gate
      const who = headers.get('x-test-identity')
      if (who === 'unavailable') throw new Error('enrollment unavailable')
      return identities[who as keyof typeof identities] ?? null
    },
    claimMs: CLAIM_MS,
    runMs: RUN_MS,
    pollMs: POLL_MS,
  })
})
afterEach(() => {
  hub.close()
  vi.useRealTimers()
})

/** Settles a server call into a value so an early rejection is never unhandled. */
const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined }),
    (error: Error) => ({ value: undefined, error: error.message }),
  )
const nextOp = async (headers = owner) => {
  const pending = hub.poll(headers)
  await vi.advanceTimersByTimeAsync(0)
  const claimed = await Promise.race([pending, Promise.resolve(undefined)])
  if (claimed) return claimed.op
  await vi.advanceTimersByTimeAsync(POLL_MS)
  return (await pending)!.op
}
const stream = (bytes: Uint8Array | string) => new Response(bytes as never).body
const json = (opId: string, result: unknown, headers = owner) =>
  hub.result(headers, opId, 'application/json', stream(JSON.stringify(result)))
const binary = (opId: string, bytes: Uint8Array, headers = owner) =>
  hub.result(headers, opId, 'application/octet-stream', stream(bytes))
/** A result body that stays open until `end` is called. */
function heldBody(text: string) {
  let end!: () => void
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      end = () => {
        controller.enqueue(Buffer.from(text))
        controller.close()
      }
    },
  })
  return { body, end: () => end() }
}

describe('operation identity and farm/connector correlation', () => {
  test('only the claiming Connector of the same farm completes an operation', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    // Queued work of one farm is not handed to the same agent id elsewhere.
    expect(await nextOp(as('otherFarm'))).toBeNull()
    expect(await nextOp(as('otherAgent'))).toBeNull()
    const op = (await nextOp())!
    expect(op).toMatchObject({ type: 'discard', sha256: hash })
    const ok = { ok: true, type: 'discard' }
    for (const who of ['otherAgent', 'otherFarm'])
      expect(await json(op.op_id, ok, as(who))).toEqual({ status: 404 })
    expect(await json(op.op_id, ok, as('nobody'))).toEqual({ status: 403 })
    expect(await json(op.op_id, ok, as('unavailable'))).toEqual({ status: 503 })
    expect(await json('not-an-op', ok)).toEqual({ status: 404 })
    expect(await json(op.op_id.toUpperCase(), ok)).toEqual({ status: 404 })
    expect(await json(op.op_id, ok)).toEqual({ status: 204 })
    expect(await done).toEqual({ value: undefined, error: undefined })
    expect(await json(op.op_id, ok)).toEqual({ status: 404 })
  })

  test('an operation nobody claims expires and is never handed out', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    await vi.advanceTimersByTimeAsync(CLAIM_MS)
    expect((await done).error).toContain('O Conector não respondeu')
    expect(await nextOp()).toBeNull()
  })

  test('upload bytes are served once, only for a put of that Connector', async () => {
    const put = settle(
      hub.put({
        ...common,
        body: Readable.from([Buffer.from('bytes')]),
        maxBytes: 5,
      }),
    )
    const op = (await nextOp())!
    expect(await hub.body(as('otherFarm'), op.op_id)).toEqual({ status: 404 })
    expect(await hub.body(as('nobody'), op.op_id)).toEqual({ status: 403 })
    expect(await hub.body(as('unavailable'), op.op_id)).toEqual({ status: 503 })
    const first = await hub.body(owner, op.op_id)
    expect(first.status).toBe(200)
    expect(await hub.body(owner, op.op_id)).toEqual({ status: 409 })
    hub.close()
    expect((await put).error).toBe('Connector relay closed')

    const discard = settle(hub.discard({ ...common, sha256: hash }))
    const other = (await nextOp())!
    expect(await hub.body(owner, other.op_id)).toEqual({ status: 404 })
    await json(other.op_id, { ok: true, type: 'discard' })
    await discard
  })
})

describe('abandoned polls', () => {
  test('a poll already gone does not claim queued work', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const gone = new AbortController()
    gone.abort()
    expect((await hub.poll(owner, gone.signal))!.op).toBeNull()
    const op = (await nextOp())!
    expect(op.type).toBe('discard')
    await json(op.op_id, { ok: true, type: 'discard' })
    expect((await done).error).toBeUndefined()
  })

  test('a poll aborted during authentication is not left waiting for work', async () => {
    let release!: () => void
    gate = new Promise((resolve) => (release = resolve))
    const gone = new AbortController()
    const abandoned = hub.poll(owner, gone.signal)
    gone.abort()
    release()
    await vi.advanceTimersByTimeAsync(0)
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = await nextOp()
    expect(op?.type).toBe('discard')
    await json(op!.op_id, { ok: true, type: 'discard' })
    expect((await done).error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect((await abandoned)!.op).toBeNull()
  })

  test('a waiting poll that aborts leaves later work queued', async () => {
    const gone = new AbortController()
    const waiting = hub.poll(owner, gone.signal)
    await vi.advanceTimersByTimeAsync(0)
    gone.abort()
    expect((await waiting)!.op).toBeNull()
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = (await nextOp())!
    await json(op.op_id, { ok: true, type: 'discard' })
    expect((await done).error).toBeUndefined()
  })
})

describe('expiry', () => {
  test('a claimed operation expires after silence and refuses its late result', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = (await nextOp())!
    await vi.advanceTimersByTimeAsync(RUN_MS)
    expect((await done).error).toBe('O Conector parou de responder.')
    expect(await json(op.op_id, { ok: true, type: 'discard' })).toEqual({
      status: 404,
    })
    // Never handed out again: the relay does not retry on its own.
    expect(await nextOp()).toBeNull()
  })

  test('a result still arriving when the operation expires is refused', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = (await nextOp())!
    const held = heldBody(JSON.stringify({ ok: true, type: 'discard' }))
    const late = hub.result(owner, op.op_id, 'application/json', held.body)
    await vi.advanceTimersByTimeAsync(RUN_MS)
    held.end()
    expect(await late).toEqual({ status: 404 })
    expect((await done).error).toBe('O Conector parou de responder.')
  })

  test('late read bytes are refused', async () => {
    const done = settle(
      hub.read({ ...common, sha256: hash, offset: 0, length: 3 }),
    )
    const op = (await nextOp())!
    const held = heldBody('abc')
    const late = hub.result(
      owner,
      op.op_id,
      'application/octet-stream',
      held.body,
    )
    await vi.advanceTimersByTimeAsync(RUN_MS)
    held.end()
    expect(await late).toEqual({ status: 404 })
    expect((await done).error).toBe('O Conector parou de responder.')
  })

  test('an expired upload stops handing bytes to the Connector', async () => {
    let resume!: () => void
    const stalled = new Promise<void>((resolve) => (resume = resolve))
    const put = settle(
      hub.put({
        ...common,
        body: (async function* () {
          yield Buffer.from('first')
          await stalled
          yield Buffer.from('late')
        })(),
        maxBytes: 100,
      }),
    )
    const op = (await nextOp())!
    const body = await hub.body(owner, op.op_id)
    if (body.status !== 200) throw new Error('Expected an upload stream')
    const received: string[] = []
    const pulled = settle(
      (async () => {
        for await (const chunk of body.stream) received.push(String(chunk))
      })(),
    )
    await vi.advanceTimersByTimeAsync(RUN_MS)
    expect((await put).error).toBe('O Conector parou de responder.')
    resume()
    await vi.advanceTimersByTimeAsync(0)
    expect((await pulled).error).toBe('Connector relay operation ended')
    expect(received).toEqual(['first'])
    expect(vi.getTimerCount()).toBe(0)
  })

  test('the per-Connector queue is bounded and frees on expiry', async () => {
    const queued = Array.from({ length: RELAY_MAX_QUEUED_PER_AGENT }, () =>
      settle(hub.discard({ ...common, sha256: hash })),
    )
    await expect(hub.discard({ ...common, sha256: hash })).rejects.toThrow(
      'Connector relay is busy',
    )
    await vi.advanceTimersByTimeAsync(CLAIM_MS)
    for (const result of await Promise.all(queued))
      expect(result.error).toContain('O Conector não respondeu')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('malformed results', () => {
  test.each([
    ['not JSON', '{'],
    ['unknown field', '{"ok":true,"type":"discard","extra":1}'],
    ['unknown reason', '{"ok":false,"reason":"other"}'],
    ['another operation type', `{"ok":true,"type":"sweep","removed":[]}`],
  ])('%s is refused and the operation stays open', async (_label, text) => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = (await nextOp())!
    expect(
      await hub.result(owner, op.op_id, 'application/json', stream(text)),
    ).toEqual({ status: 400 })
    expect(await binary(op.op_id, Buffer.from('x'))).toEqual({ status: 400 })
    expect(await json(op.op_id, { ok: true, type: 'discard' })).toEqual({
      status: 204,
    })
    expect((await done).error).toBeUndefined()
  })

  test('an oversized JSON result is refused', async () => {
    const done = settle(hub.discard({ ...common, sha256: hash }))
    const op = (await nextOp())!
    expect(
      await hub.result(
        owner,
        op.op_id,
        'application/json',
        stream(' '.repeat(1_048_577)),
      ),
    ).toEqual({ status: 413 })
    await json(op.op_id, { ok: false, reason: 'failed' })
    expect((await done).error).toBe('Connector relay failed: failed')
  })

  test('a put answered before its bytes were pulled is not accepted', async () => {
    const put = settle(
      hub.put({
        ...common,
        body: Readable.from([Buffer.from('x')]),
        maxBytes: 1,
      }),
    )
    const op = (await nextOp())!
    await json(op.op_id, {
      ok: true,
      type: 'put',
      sha256: createHash('sha256').update('x').digest('hex'),
      size: 1,
      created: false,
    })
    expect((await put).error).toContain('integridade divergentes')
    // Not created by this operation, so nothing is discarded.
    expect(await nextOp()).toBeNull()
  })

  test('an upload over its cap fails the operation', async () => {
    const put = settle(
      hub.put({
        ...common,
        body: Readable.from([Buffer.from('toolong')]),
        maxBytes: 3,
      }),
    )
    const op = (await nextOp())!
    const body = await hub.body(owner, op.op_id)
    if (body.status !== 200) throw new Error('Expected an upload stream')
    await expect(new Response(body.stream as never).text()).rejects.toThrow()
    expect((await put).error).toContain('limite de 512 MiB')
  })
})

describe('bounded read, purge and sweep', () => {
  test('a long read is split and ends at a short answer', async () => {
    const done = settle(
      hub.read({
        ...common,
        sha256: hash,
        offset: 7,
        length: LIBRARY_RELAY_MAX_READ * 3,
      }),
    )
    const first = (await nextOp())!
    expect(first).toMatchObject({
      type: 'read',
      offset: 7,
      length: LIBRARY_RELAY_MAX_READ,
    })
    expect(
      await binary(first.op_id, new Uint8Array(LIBRARY_RELAY_MAX_READ + 1)),
    ).toEqual({ status: 413 })
    await binary(first.op_id, new Uint8Array(LIBRARY_RELAY_MAX_READ))
    const second = (await nextOp())!
    expect(second).toMatchObject({
      offset: 7 + LIBRARY_RELAY_MAX_READ,
      length: LIBRARY_RELAY_MAX_READ,
    })
    expect(second.op_id).not.toBe(first.op_id)
    await binary(second.op_id, new Uint8Array(2))
    expect((await done).value?.byteLength).toBe(LIBRARY_RELAY_MAX_READ + 2)
    expect(await nextOp()).toBeNull()
  })

  test('purge is sent in capped batches and stops at the first failure', async () => {
    const hashes = Array.from(
      { length: LIBRARY_RELAY_MAX_PURGE * 2 + 1 },
      (_, i) => i.toString(16).padStart(64, '0'),
    )
    const done = settle(hub.purge(common.agentId, hashes))
    const first = (await nextOp())!
    if (first.type !== 'purge') throw new Error('Expected a purge')
    expect(first.sha256s).toEqual(hashes.slice(0, LIBRARY_RELAY_MAX_PURGE))
    await json(first.op_id, {
      ok: true,
      type: 'purge',
      removed: first.sha256s,
    })
    const second = (await nextOp())!
    await json(second.op_id, { ok: false, reason: 'failed' })
    expect((await done).error).toBe('Connector relay failed: failed')
    expect(await nextOp()).toBeNull()
  })

  test('sweep refuses an oversized reference list before queueing it', async () => {
    await expect(
      hub.sweep(
        common.agentId,
        Array<string>(LIBRARY_RELAY_MAX_SWEEP + 1).fill(hash),
      ),
    ).rejects.toThrow('Too many referenced files')
    expect(await nextOp()).toBeNull()
  })
})
