import { describe, expect, test } from 'vitest'
import { ConnectorLibraryRelayHub } from '../../apps/farm/server/utils/library/connector-relay.ts'
import {
  LibraryRelayPoll,
  LibraryRelayResult,
} from '../../packages/farm-protocol/src/library-relay.ts'

// In process only: the schemas, and the hub with a stand-in authenticator.
const OP_ID = '0f3a1c2d-4b5e-4c7a-8d9e-0a1b2c3d4e5f'
const KEPT = 'a'.repeat(64)
const DOOMED = 'b'.repeat(64)
const identity = { farmId: 'farm', agentId: 'connector' }
const headers = new Headers()

describe('a malformed deletion instruction is refused as a whole', () => {
  // Refusing, never repairing, is what keeps the target from growing: a keep
  // list that is defaulted or filtered would make a sweep delete more files.
  test.each<[string, Record<string, unknown>]>([
    ['a sweep without its keep list', { type: 'sweep' }],
    ['a sweep with a null keep list', { type: 'sweep', referenced: null }],
    ['a sweep with a single hash as keep list', sweep(KEPT)],
    ['a sweep with one malformed kept hash', sweep([KEPT, DOOMED.slice(1)])],
    ['a sweep with a null kept hash', sweep([KEPT, null])],
    [
      'a sweep that also names files to purge',
      { ...sweep([KEPT]), sha256s: [DOOMED] },
    ],
    ['a purge with one malformed hash', purge([DOOMED, '*'])],
    ['a purge with a single hash as its list', purge(DOOMED)],
    [
      'a purge that also names a discard target',
      { ...purge([DOOMED]), sha256: KEPT },
    ],
    ['a purge with a keep list instead', { type: 'purge', referenced: [KEPT] }],
    ['a discard without its hash', { type: 'discard' }],
    ['a discard with a hash list', { type: 'discard', sha256: [DOOMED, KEPT] }],
    [
      'a discard that also names files to purge',
      { type: 'discard', sha256: DOOMED, sha256s: [KEPT] },
    ],
  ])('%s', (_label, fields) => {
    expect(
      LibraryRelayPoll.safeParse({ op: { op_id: OP_ID, ...fields } }).success,
    ).toBe(false)
  })
})

describe('a result cannot mix one outcome with another', () => {
  test.each<[string, Record<string, unknown>]>([
    [
      'a failure that also lists removals',
      { ok: false, reason: 'failed', removed: [DOOMED] },
    ],
    [
      'a success that also gives a failure reason',
      { ok: true, type: 'purge', removed: [], reason: 'failed' },
    ],
    ['a removal without its list', { ok: true, type: 'purge' }],
    [
      'a removal with one malformed hash',
      { ok: true, type: 'sweep', removed: [DOOMED, '../index'] },
    ],
    [
      'a discard that lists removals',
      { ok: true, type: 'discard', removed: [DOOMED] },
    ],
  ])('%s is refused', (_label, result) => {
    expect(LibraryRelayResult.safeParse(result).success).toBe(false)
  })
})

describe('a well-formed result answers only its own operation type', () => {
  const results = {
    put: { ok: true, type: 'put', sha256: KEPT, size: 1, created: true },
    discard: { ok: true, type: 'discard' },
    purge: { ok: true, type: 'purge', removed: [KEPT] },
    sweep: { ok: true, type: 'sweep', removed: [KEPT] },
  }

  const answer = (
    hub: ConnectorLibraryRelayHub,
    opId: string,
    result: unknown,
  ) =>
    hub.result(
      headers,
      opId,
      'application/json',
      new Response(JSON.stringify(result)).body,
    )

  async function withHub(
    run: (hub: ConnectorLibraryRelayHub) => Promise<void>,
  ) {
    const hub = new ConnectorLibraryRelayHub({
      authenticate: async () => identity,
    })
    try {
      await run(hub)
    } finally {
      hub.close()
    }
  }

  // `purge` and `sweep` share one result shape, so the schema alone does not
  // bind them: the operation that was handed out has to.
  test.each(['purge', 'sweep'] as const)(
    'a %s takes no other result and reports only its own removals',
    (type) =>
      withHub(async (hub) => {
        const done =
          type === 'purge'
            ? hub.purge(identity.agentId, [DOOMED])
            : hub.sweep(identity.agentId, [KEPT])
        const op = (await hub.poll(headers))!.op!
        expect(op.type).toBe(type)

        for (const [other, result] of Object.entries(results)) {
          if (other === type) continue
          expect(LibraryRelayResult.safeParse(result).success).toBe(true)
          expect(await answer(hub, op.op_id, result)).toEqual({ status: 400 })
        }

        expect(
          await answer(hub, op.op_id, { ok: true, type, removed: [DOOMED] }),
        ).toEqual({ status: 204 })
        await expect(done).resolves.toEqual([DOOMED])
      }),
  )

  test('a read takes bytes or a failure, never a JSON success', () =>
    withHub(async (hub) => {
      const done = hub.read({
        ...identity,
        sha256: KEPT,
        offset: 0,
        length: 1,
      })
      const refused = expect(done).rejects.toThrow('not-found')
      const op = (await hub.poll(headers))!.op!
      expect(op.type).toBe('read')

      for (const result of Object.values(results))
        expect(await answer(hub, op.op_id, result)).toEqual({ status: 400 })

      expect(
        await answer(hub, op.op_id, { ok: false, reason: 'not-found' }),
      ).toEqual({ status: 204 })
      await refused
    }))
})

function sweep(referenced: unknown) {
  return { type: 'sweep', referenced }
}
function purge(sha256s: unknown) {
  return { type: 'purge', sha256s }
}
