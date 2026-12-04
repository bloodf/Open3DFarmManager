import { describe, expect, test, vi } from 'vitest'
import {
  completePasswordReset,
  requestPasswordReset,
  resetTokenDigest,
  type PasswordResetStore,
} from '../../apps/farm/server/services/password-reset.ts'
import { verifyPassword } from '../../apps/farm/server/utils/auth/password.ts'

// Unit doubles only. Expiry, single use, account matching and session
// revocation are enforced by the store and are not proven here.

const token = 'A'.repeat(43)
// SHA-256 of 43 "A" characters, computed outside the code under test.
const tokenDigest =
  '0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a'
const password = 'synthetic-password'
const input = { username: 'synthetic_user', token, password }

function doubles(accepted = true) {
  return {
    store: {
      issue: vi.fn<PasswordResetStore['issue']>(async () => true),
      consume: vi.fn<PasswordResetStore['consume']>(async () => accepted),
    },
    hash: vi.fn(async (_password: string) => 'synthetic-hash'),
  }
}

const malformedTokens: [string, string][] = [
  ['empty', ''],
  ['one short', 'A'.repeat(42)],
  ['one long', 'A'.repeat(44)],
  ['padded', 'A'.repeat(42) + '='],
  ['base64 plus', 'A'.repeat(42) + '+'],
  ['base64 slash', 'A'.repeat(42) + '/'],
  ['leading space', ' ' + 'A'.repeat(42)],
  ['trailing newline', token + '\n'],
  ['second line', token + '\n' + token],
  ['embedded NUL', 'A'.repeat(42) + '\0'],
  ['non-ASCII look-alike', 'A'.repeat(42) + 'Α'],
]
const malformedUsernames: [string, string][] = [
  ['empty', ''],
  ['two characters', 'ab'],
  ['65 characters', 'a'.repeat(65)],
  ['uppercase', 'Synthetic_user'],
  ['trailing newline', 'synthetic_user\n'],
  ['leading space', ' synthetic_user'],
  ['reset limit prefix', 'reset:synthetic_user'],
  ['non-ASCII look-alike', 'synthetic_usеr'],
]

describe('reset token digest', () => {
  test('is the SHA-256 hex of the exact token', () => {
    expect(resetTokenDigest(token)).toBe(tokenDigest)
    expect(resetTokenDigest('A'.repeat(42) + 'B')).not.toBe(tokenDigest)
  })

  test.each(malformedTokens)('refuses a %s token', (_name, candidate) => {
    expect(() => resetTokenDigest(candidate)).toThrow(
      // Fixed message: the refused proof is never echoed.
      /^Invalid reset token$/,
    )
  })
})

describe('refused completion', () => {
  test.each(malformedTokens)(
    'a %s token reaches neither KDF nor storage',
    async (_name, candidate) => {
      const { store, hash } = doubles()
      await expect(
        completePasswordReset({ ...input, token: candidate }, store, hash),
      ).resolves.toBe(false)
      expect(hash).not.toHaveBeenCalled()
      expect(store.consume).not.toHaveBeenCalled()
      expect(store.issue).not.toHaveBeenCalled()
    },
  )

  test.each(malformedUsernames)(
    'a %s username reaches neither KDF nor storage',
    async (_name, username) => {
      const { store, hash } = doubles()
      await expect(
        completePasswordReset({ ...input, username }, store, hash),
      ).resolves.toBe(false)
      expect(hash).not.toHaveBeenCalled()
      expect(store.consume).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['11 characters', 'x'.repeat(11)],
    // 12 UTF-16 units but only 6 characters.
    ['6 astral characters', '🔑'.repeat(6)],
    // 342 characters but 1026 UTF-8 bytes.
    ['multibyte over 1024 bytes', '€'.repeat(342)],
  ])('a password of %s does not spend the proof', async (_name, candidate) => {
    const { store, hash } = doubles()
    await expect(
      completePasswordReset({ ...input, password: candidate }, store, hash),
    ).resolves.toBe(false)
    expect(hash).not.toHaveBeenCalled()
    expect(store.consume).not.toHaveBeenCalled()
  })

  test('a KDF failure leaves the proof unspent', async () => {
    const { store } = doubles()
    const failure = new Error('synthetic KDF failure')
    const hash = vi.fn(async () => {
      throw failure
    })
    await expect(completePasswordReset(input, store, hash)).rejects.toBe(
      failure,
    )
    expect(hash).toHaveBeenCalledTimes(1)
    expect(store.consume).not.toHaveBeenCalled()
  })

  test('an uncertain storage outcome is surfaced without retry', async () => {
    const { store, hash } = doubles()
    const failure = new Error('synthetic storage failure')
    store.consume.mockRejectedValue(failure)
    await expect(completePasswordReset(input, store, hash)).rejects.toBe(
      failure,
    )
    expect(store.consume).toHaveBeenCalledTimes(1)
  })

  test('a store refusal stays refused after a single attempt', async () => {
    // Stands for expired, reused, replaced or other-account proof.
    const { store, hash } = doubles(false)
    await expect(completePasswordReset(input, store, hash)).resolves.toBe(false)
    expect(store.consume).toHaveBeenCalledTimes(1)
    expect(store.issue).not.toHaveBeenCalled()
  })
})

describe('accepted completion', () => {
  test.each([
    ['shortest username', { username: 'a_-' }],
    ['longest username', { username: 'a'.repeat(64) }],
    ['12-character password', { password: 'x'.repeat(12) }],
    ['12 astral characters', { password: '🔑'.repeat(12) }],
    ['1024-byte password', { password: 'x'.repeat(1024) }],
    ['untrimmed password', { password: '  spaced password  ' }],
    // Decomposed accent: must not be normalized before hashing.
    ['unnormalized password', { password: 'senha-nova-é' }],
  ])('passes the exact values for the %s', async (_name, change) => {
    const accepted = { ...input, ...change }
    const { store, hash } = doubles()
    await expect(completePasswordReset(accepted, store, hash)).resolves.toBe(
      true,
    )
    expect(hash.mock.calls).toEqual([[accepted.password]])
    // The result is a bare boolean: no session or further scope is returned.
    expect(store.consume.mock.calls).toEqual([
      [accepted.username, tokenDigest, 'synthetic-hash'],
    ])
    expect(store.issue).not.toHaveBeenCalled()
  })

  test('the default KDF stores a verifiable hash, never the password', async () => {
    const { store } = doubles()
    await expect(completePasswordReset(input, store)).resolves.toBe(true)
    const stored = store.consume.mock.calls[0]?.[2] ?? ''
    expect(stored).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$/)
    expect(stored).not.toContain(password)
    await expect(verifyPassword(stored, password)).resolves.toBe(true)
    await expect(verifyPassword(stored, password + 'x')).resolves.toBe(false)
  })
})

describe('reset request', () => {
  const username = 'synthetic_user'
  function delivery() {
    return {
      deliver: vi.fn(
        async (_username: string, _token: string, _signal: AbortSignal) => {},
      ),
    }
  }

  test.each(malformedUsernames)(
    'a %s username issues and delivers nothing',
    async (_name, candidate) => {
      const { store } = doubles()
      const trusted = delivery()
      await expect(
        requestPasswordReset(candidate, store, trusted),
      ).rejects.toThrow(/^Invalid username$/)
      expect(store.issue).not.toHaveBeenCalled()
      expect(trusted.deliver).not.toHaveBeenCalled()
    },
  )

  test('each delivered proof completes against its own issued digest', async () => {
    const { store, hash } = doubles()
    const trusted = delivery()
    const { signal } = new AbortController()
    await requestPasswordReset(username, store, trusted, signal)
    await requestPasswordReset(username, store, trusted, signal)

    const [first, second] = trusted.deliver.mock.calls.map((call) => call[1])
    expect(first).not.toBe(second)
    for (const [index, call] of trusted.deliver.mock.calls.entries()) {
      expect(call[0]).toBe(username)
      expect(call[2]).toBe(signal)
      await completePasswordReset(
        { username, token: call[1], password },
        store,
        hash,
      )
      expect(store.consume.mock.calls[index]?.[1]).toBe(
        store.issue.mock.calls[index]?.[1],
      )
    }
    expect(store.consume).toHaveBeenCalledTimes(2)
  })

  test('an already aborted request issues no proof', async () => {
    const { store } = doubles()
    const trusted = delivery()
    await requestPasswordReset(username, store, trusted, AbortSignal.abort())
    expect(store.issue).not.toHaveBeenCalled()
    expect(trusted.deliver).not.toHaveBeenCalled()
  })

  test('an abort during issuance prevents delivery', async () => {
    const { store } = doubles()
    const trusted = delivery()
    const controller = new AbortController()
    store.issue.mockImplementation(async () => {
      controller.abort()
      return true
    })
    await requestPasswordReset(username, store, trusted, controller.signal)
    expect(store.issue).toHaveBeenCalledTimes(1)
    expect(trusted.deliver).not.toHaveBeenCalled()
  })

  test('a failed issuance delivers nothing and is not retried', async () => {
    const { store } = doubles()
    const trusted = delivery()
    const failure = new Error('synthetic storage failure')
    store.issue.mockRejectedValue(failure)
    await expect(requestPasswordReset(username, store, trusted)).rejects.toBe(
      failure,
    )
    expect(store.issue).toHaveBeenCalledTimes(1)
    expect(trusted.deliver).not.toHaveBeenCalled()
  })

  test('an uncertain delivery is surfaced without resending', async () => {
    const { store } = doubles()
    const trusted = delivery()
    const failure = new Error('synthetic delivery failure')
    trusted.deliver.mockRejectedValue(failure)
    await expect(requestPasswordReset(username, store, trusted)).rejects.toBe(
      failure,
    )
    expect(store.issue).toHaveBeenCalledTimes(1)
    expect(trusted.deliver).toHaveBeenCalledTimes(1)
    expect(store.consume).not.toHaveBeenCalled()
  })
})
