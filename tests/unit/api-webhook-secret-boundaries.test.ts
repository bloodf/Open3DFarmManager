import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { credentialKeyring } from '../../apps/farm/server/utils/sealed-credential-key.ts'
import {
  openWebhookSecret,
  sealWebhookSecret,
} from '../../apps/farm/server/utils/webhooks/secret.ts'

// Made-up fixtures only.
const plain = 'fixture-webhook-signing-secret'
const master = 'm'.repeat(32)

function failure(operation: () => unknown): Error {
  try {
    operation()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected the operation to fail')
}

describe('webhook secret failure boundaries', () => {
  it.each([
    ['an empty key', '', 'webhook encryption key unavailable'],
    [
      'a 31-character key',
      'k'.repeat(31),
      'webhook encryption key unavailable',
    ],
    [
      'a keyring without a dedicated key',
      credentialKeyring({ sessionSecret: master }),
      'credential encryption key unavailable',
    ],
    [
      'a keyring with a short dedicated key',
      credentialKeyring({
        credentialEncryptionKey: 'k'.repeat(31),
        sessionSecret: master,
      }),
      'credential encryption key unavailable',
    ],
    [
      'a keyring reusing the session secret',
      credentialKeyring({
        credentialEncryptionKey: master,
        sessionSecret: master,
      }),
      'credential encryption key unavailable',
    ],
  ])('refuses to seal with %s', (_name, unusable, message) => {
    expect(failure(() => sealWebhookSecret(plain, unusable)).message).toBe(
      message,
    )
  })

  it('refuses to open a sealed value with a short key', () => {
    const sealed = sealWebhookSecret(plain, master)
    expect(
      failure(() => openWebhookSecret(sealed, 'k'.repeat(31))).message,
    ).toBe('webhook encryption key unavailable')
  })

  it('fails authentication without disclosing the secret, key or payload', () => {
    const sealed = sealWebhookSecret(plain, master)
    const corrupt = Buffer.from(sealed.slice('O3W1.'.length), 'base64url')
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1
    const tampered = 'O3W1.' + corrupt.toString('base64url')
    const wrong = 'w'.repeat(32)

    for (const [value, key] of [
      // The ciphertext is intact here, so only the tag check can refuse it.
      [tampered, master],
      [sealed, wrong],
    ] as const) {
      const exposed = inspect(failure(() => openWebhookSecret(value, key)))
      for (const sensitive of [plain, key, value.slice('O3W1.'.length)])
        expect(exposed).not.toContain(sensitive)
    }
  })
})
