import { createHash, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { acceptSignallingProof } from '../../apps/farm/server/services/signalling-proof-acceptance.ts'
import type { CredentialAcceptanceDecision } from '../../apps/farm/server/storage/postgres-connector-credential-acceptance.ts'

// Synthetic identities and in-process doubles only. The credential double stands
// in for storage, so nothing here is evidence about SQL, signature verification
// or the signalling transport.
const uuid = (suffix: string) =>
  `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`
const digest = (value: string) =>
  createHash('sha256').update(value).digest('base64url')
const spki = generateKeyPairSync('ed25519')
  .publicKey.export({ format: 'der', type: 'spki' })
  .toString('base64url')

function proof() {
  const challenge = {
    v: 1 as const,
    agent_id: uuid('a1'),
    farm_id: uuid('f1'),
    jti: uuid('b1'),
    connection_id: uuid('c1'),
    public_key_spki: spki,
    fingerprint: `SHA256:${digest('fingerprint')}`,
    thumbprint: digest('thumbprint'),
    token_hash: digest('synthetic-token'),
    origin: 'https://farm.example',
    audience: 'fixture',
    purpose: 'signalling' as const,
    generation: 1,
    nonce: digest('nonce'),
    issued_at: 1_000,
    expires_at: 9_000,
  }
  return {
    token: 'synthetic-token',
    agentId: challenge.agent_id,
    farmId: challenge.farm_id,
    connectionId: challenge.connection_id,
    challenge,
    signature: Buffer.alloc(64, 1).toString('base64url'),
  }
}

const accepted: CredentialAcceptanceDecision = {
  ok: true,
  kind: 'accepted',
  agentId: uuid('a1'),
  farmId: uuid('f1'),
  jti: uuid('b1'),
  connectionId: uuid('c1'),
  purpose: 'signalling',
  acceptedAt: 1_000,
  expiresAt: 9_000,
}
const denied = { ok: false, reason: 'denied' } as const
const busy = (retryAfterMs: number): CredentialAcceptanceDecision => ({
  ok: false,
  reason: 'busy',
  retryAfterMs,
})

type Reply = (
  input: unknown,
  attempt: number,
) => CredentialAcceptanceDecision | Promise<CredentialAcceptanceDecision>

/** Manual clock whose timers fire on a microtask after advancing it. */
function harness(reply: Reply = () => accepted) {
  const controller = new AbortController()
  const state = {
    now: 0,
    attempts: [] as unknown[],
    waits: [] as number[],
    cancelled: 0,
  }
  const options = {
    request: proof() as unknown,
    deadline: 8_000,
    signal: controller.signal,
    clock: { monotonic: () => state.now },
    timers: {
      after(milliseconds: number, callback: () => void) {
        state.waits.push(milliseconds)
        queueMicrotask(() => {
          state.now += milliseconds
          callback()
        })
        return () => {
          state.cancelled++
        }
      },
    },
    credentials: {
      async accept(input: unknown) {
        state.attempts.push(input)
        return reply(input, state.attempts.length)
      },
    },
  }
  return {
    state,
    controller,
    options,
    run: (overrides: Partial<typeof options> = {}) =>
      acceptSignallingProof({ ...options, ...overrides }),
  }
}

describe('signalling proof target and transport refusal', () => {
  const valid = proof()
  const withChallenge = (change: Record<string, unknown>) => ({
    ...valid,
    challenge: { ...valid.challenge, ...change },
  })
  const without = (key: keyof typeof valid) => {
    const copy: Record<string, unknown> = { ...valid }
    delete copy[key]
    return copy
  }

  it.each<[string, unknown]>([
    ['no request', undefined],
    ['a null request', null],
    ['a serialized request', JSON.stringify(valid)],
    ['a missing token', without('token')],
    ['an empty token', { ...valid, token: '' }],
    ['an oversized token', { ...valid, token: 'x'.repeat(8_193) }],
    ['a missing target agent', without('agentId')],
    ['a missing farm', without('farmId')],
    ['a missing session', without('connectionId')],
    ['a missing challenge', without('challenge')],
    ['a missing signature', without('signature')],
    ['a malformed signature', { ...valid, signature: 'A'.repeat(85) }],
    ['a non-canonical target', { ...valid, agentId: uuid('A1').toUpperCase() }],
    [
      'a non-canonical challenge session',
      withChallenge({ connection_id: 'x' }),
    ],
    [
      'a telemetry-purpose challenge',
      withChallenge({ purpose: 'telemetry-ingestion' }),
    ],
    ['an unknown purpose', withChallenge({ purpose: 'command' })],
    ['an empty challenge lifetime', withChallenge({ expires_at: 1_000 })],
    ['an overlong challenge lifetime', withChallenge({ expires_at: 61_001 })],
    ['an HTTP transport hint', { ...valid, transport: 'http' }],
    ['a relay hint', { ...valid, turn: 'turn:relay.example' }],
    ['a relay hint in the challenge', withChallenge({ fallback: 'turn' })],
    [
      'a non-HTTPS remote origin',
      withChallenge({ origin: 'http://farm.example' }),
    ],
  ])('denies %s without consulting credential storage', async (_, request) => {
    const h = harness()
    await expect(h.run({ request })).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(0)
    expect(h.state.waits).toEqual([])
  })

  it('forwards a mismatched target and session unrewritten and keeps the refusal final', async () => {
    const request = {
      ...proof(),
      agentId: uuid('a2'),
      farmId: uuid('f2'),
      connectionId: uuid('c2'),
    }
    const h = harness(() => denied)
    await expect(h.run({ request })).resolves.toEqual(denied)
    expect(h.state.attempts).toEqual([request])
    expect(h.state.waits).toEqual([])
  })
})

describe('signalling proof replay and retry identity', () => {
  it('keeps no accepted decision of its own, so a replay gets the storage refusal once', async () => {
    const consumed = new Set<string>()
    const h = harness((input) => {
      const { nonce } = (input as ReturnType<typeof proof>).challenge
      if (consumed.has(nonce)) return denied
      consumed.add(nonce)
      return accepted
    })
    await expect(h.run()).resolves.toEqual(accepted)
    await expect(h.run()).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(2)
    expect(h.state.waits).toEqual([])
  })

  it.each(['denied', 'invalid-input', 'storage-unavailable'] as const)(
    'stops at a %s answer that follows a busy one',
    async (reason) => {
      const h = harness((_, attempt) =>
        attempt === 1 ? busy(1_000) : { ok: false, reason },
      )
      await expect(h.run()).resolves.toEqual({ ok: false, reason })
      expect(h.state.attempts).toHaveLength(2)
      expect(h.state.waits).toEqual([1_000])
    },
  )

  it('does not repeat a commit that throws after a busy answer', async () => {
    const h = harness((_, attempt) => {
      if (attempt === 1) return busy(1_000)
      throw new Error('synthetic commit uncertainty')
    })
    await expect(h.run()).resolves.toEqual({
      ok: false,
      reason: 'storage-unavailable',
    })
    expect(h.state.attempts).toHaveLength(2)
    expect(h.state.waits).toEqual([1_000])
  })

  it('retries the original proof even if the caller or storage tries to change it', async () => {
    const request = proof()
    const original = structuredClone(request)
    const h = harness((input, attempt) => {
      const seen = input as ReturnType<typeof proof>
      expect(seen).toEqual(original)
      expect(() => {
        seen.connectionId = uuid('c3')
      }).toThrow(TypeError)
      expect(() => {
        seen.challenge.nonce = digest('replacement')
      }).toThrow(TypeError)
      if (attempt > 1) return accepted
      request.token = 'replaced-token'
      request.connectionId = uuid('c2')
      request.challenge.connection_id = uuid('c2')
      request.challenge.expires_at = 60_000
      request.signature = Buffer.alloc(64, 2).toString('base64url')
      return busy(1_000)
    })
    await expect(h.run({ request })).resolves.toEqual(accepted)
    expect(h.state.attempts).toHaveLength(2)
    expect(h.state.attempts[1]).toBe(h.state.attempts[0])
  })
})

describe('signalling proof deadline and cancellation', () => {
  it.each<[string, number, number]>([
    ['at the deadline', 8_000, 8_000],
    ['past the deadline', 8_001, 8_000],
    ['with an unbounded deadline', 0, Number.POSITIVE_INFINITY],
    ['with an unreadable deadline', 0, Number.NaN],
    ['with an unreadable clock', Number.NaN, 8_000],
    ['with an unbounded clock', Number.NEGATIVE_INFINITY, 8_000],
  ])('never attempts completion %s', async (_, now, deadline) => {
    const h = harness()
    h.state.now = now
    await expect(h.run({ deadline })).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(0)
  })

  it('never attempts completion for an already aborted session', async () => {
    const h = harness()
    h.controller.abort()
    await expect(h.run()).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(0)
  })

  it.each<[string, (h: ReturnType<typeof harness>) => void]>([
    ['the session aborts', (h) => h.controller.abort()],
    ['the clock runs backwards', (h) => (h.state.now = 99)],
    ['the clock becomes unreadable', (h) => (h.state.now = Number.NaN)],
  ])(
    'discards an acceptance or busy answer when %s during completion',
    async (_, disturb) => {
      for (const answer of [accepted, busy(1_000)]) {
        const h: ReturnType<typeof harness> = harness(() => {
          disturb(h)
          return answer
        })
        h.state.now = 100
        await expect(h.run()).resolves.toEqual(denied)
        expect(h.state.attempts).toHaveLength(1)
        expect(h.state.waits).toEqual([])
      }
    },
  )

  it.each<[string, number]>([
    ['the deadline passes', 8_000],
    ['the clock runs backwards', -1],
  ])('does not retry when %s during the wait', async (_, wokeAt) => {
    const h = harness(() => busy(1_000))
    await expect(
      h.run({
        timers: {
          after(_milliseconds, callback) {
            queueMicrotask(() => {
              h.state.now = wokeAt
              callback()
            })
            return () => {}
          },
        },
      }),
    ).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(1)
  })

  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    8_000,
    8_001,
  ])('arms no timer for a retry delay of %s', async (retryAfterMs) => {
    const h = harness(() => busy(retryAfterMs))
    await expect(h.run()).resolves.toEqual(denied)
    expect(h.state.attempts).toHaveLength(1)
    expect(h.state.waits).toEqual([])
  })

  it('allows a delay that ends inside the deadline and cancels its timer', async () => {
    const h = harness((_, attempt) => (attempt === 1 ? busy(7_999) : accepted))
    await expect(h.run()).resolves.toEqual(accepted)
    expect(h.state.waits).toEqual([7_999])
    expect(h.state.cancelled).toBe(1)
  })

  it('cancels the timer when the session aborts while it is being armed', async () => {
    const h = harness(() => busy(1_000))
    let cancelled = 0
    await expect(
      h.run({
        timers: {
          after() {
            h.controller.abort()
            return () => {
              cancelled++
            }
          },
        },
      }),
    ).resolves.toEqual(denied)
    expect(cancelled).toBe(1)
    expect(h.state.attempts).toHaveLength(1)
  })

  it('fails closed without another attempt when no timer can be armed', async () => {
    const h = harness(() => busy(1_000))
    await expect(
      h.run({
        timers: {
          after() {
            throw new Error('synthetic timer exhaustion')
          },
        },
      }),
    ).resolves.toEqual({ ok: false, reason: 'storage-unavailable' })
    expect(h.state.attempts).toHaveLength(1)
  })
})
