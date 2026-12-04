// SPDX-License-Identifier: AGPL-3.0-or-later
// Fail-closed boundaries of evaluateSession not covered by session-contract.test.ts.
// Every record here is synthetic.
import { describe, expect, test } from 'vitest'
import {
  evaluateSession,
  type AccountSessionState,
  type SessionRecord,
} from '../../apps/farm/server/utils/auth/session-contract.ts'

const session: SessionRecord = {
  id: 'synthetic-session',
  accountId: 'synthetic-account',
  accountVersion: 2,
  createdAt: 100,
  lastSeenAt: 200,
  absoluteExpiresAt: 1000,
  revokedAt: null,
}
const account: AccountSessionState = {
  id: session.accountId,
  sessionVersion: 2,
  disabled: false,
}
const policy = { idleTimeoutMs: 300 }
const invalid = { ok: false, reason: 'invalid-state' }

/** Longest identifier first, then values no identifier column may hold. */
const longest = 'a'.repeat(128)
const malformed: unknown[] = [
  '',
  'a'.repeat(129),
  'synthetic session',
  'synthetic.session',
  'synthetic-session\n',
  42,
  null,
  undefined,
]

describe('presented session id', () => {
  // Storage adapters pre-check an id with null rows before issuing any query.
  test('a malformed id is invalid state, never merely missing', () => {
    for (const id of malformed)
      expect(evaluateSession(id as string, null, null, 300, policy)).toEqual(
        invalid,
      )
  })

  test('a malformed id is refused even when the record carries the same id', () => {
    for (const id of malformed)
      expect(
        evaluateSession(
          id as string,
          { ...session, id: id as string },
          account,
          300,
          policy,
        ),
      ).toEqual(invalid)
  })

  test('the longest identifier is still accepted', () => {
    expect(evaluateSession(longest, null, null, 300, policy)).toEqual({
      ok: false,
      reason: 'missing',
    })
    expect(
      evaluateSession(
        longest,
        { ...session, id: longest },
        account,
        300,
        policy,
      ).ok,
    ).toBe(true)
  })
})

describe('stored account identity', () => {
  test('agreeing session and account rows cannot yield a malformed account id', () => {
    for (const id of malformed)
      expect(
        evaluateSession(
          session.id,
          { ...session, accountId: id as string },
          { ...account, id: id as string },
          300,
          policy,
        ),
      ).toEqual(invalid)
  })
})

describe('decision precedence and first instants', () => {
  // An adapter records revocation on 'expired', so a session that is already
  // revoked must keep reporting 'revoked' after its deadlines pass.
  test('revocation outranks idle and absolute expiry', () => {
    const revoked = { ok: false, reason: 'revoked' }
    for (const now of [500, 1000, 5000]) {
      expect(
        evaluateSession(
          session.id,
          { ...session, revokedAt: 250 },
          account,
          now,
          policy,
        ),
      ).toEqual(revoked)
      expect(
        evaluateSession(
          session.id,
          session,
          { ...account, disabled: true },
          now,
          policy,
        ),
      ).toEqual(revoked)
      expect(
        evaluateSession(
          session.id,
          session,
          { ...account, sessionVersion: 3 },
          now,
          policy,
        ),
      ).toEqual(revoked)
    }
  })

  test('a session is usable, and revocable, in the instant it was created', () => {
    const fresh = { ...session, createdAt: 200, lastSeenAt: 200 }
    expect(evaluateSession(session.id, fresh, account, 200, policy)).toEqual({
      ok: true,
      accountId: account.id,
      touchAt: 200,
    })
    expect(
      evaluateSession(
        session.id,
        { ...fresh, revokedAt: 200 },
        account,
        200,
        policy,
      ),
    ).toEqual({ ok: false, reason: 'revoked' })
  })
})
