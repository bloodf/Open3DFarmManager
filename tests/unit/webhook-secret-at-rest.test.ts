import { createHmac, timingSafeEqual } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { PostgresWebhooks } from '../../apps/farm/server/storage/webhook-postgres.ts'
import { credentialKeyring } from '../../apps/farm/server/utils/sealed-credential-key.ts'
import {
  openWebhookSecret,
  sealWebhookSecret,
} from '../../apps/farm/server/utils/webhooks/secret.ts'

describe('webhook signing secret at rest', () => {
  it('opens retained legacy and key-id payloads and rejects tampering and wrong keys', () => {
    const legacyKey = 'l'.repeat(32)
    const previousKey = 'p'.repeat(32)
    const currentKey = 'c'.repeat(32)
    const previous = credentialKeyring({
      credentialEncryptionKey: previousKey,
      sessionSecret: legacyKey,
    })
    const rotated = credentialKeyring({
      credentialEncryptionKey: currentKey,
      credentialEncryptionPreviousKey: previousKey,
      sessionSecret: legacyKey,
    })
    const wrong = credentialKeyring({
      credentialEncryptionKey: 'w'.repeat(32),
      sessionSecret: 'z'.repeat(32),
    })
    for (const master of [legacyKey, previous, rotated]) {
      // A short secret also covers legacy payloads shorter than the key-id header.
      const sealed = sealWebhookSecret('key', master)
      expect(openWebhookSecret(sealed, rotated)).toEqual({
        secret: 'key',
        legacy: false,
      })
      expect(() => openWebhookSecret(sealed, wrong)).toThrow()
      const packed = Buffer.from(sealed.slice('O3W1.'.length), 'base64url')
      for (const offset of [packed.length - 17, packed.length - 1]) {
        const corrupt = Buffer.from(packed)
        corrupt[offset] = corrupt[offset]! ^ 1
        expect(() =>
          openWebhookSecret('O3W1.' + corrupt.toString('base64url'), rotated),
        ).toThrow()
      }
      const headerLength = master === legacyKey ? 0 : 20
      const truncated = packed.subarray(0, headerLength + 27)
      expect(() =>
        openWebhookSecret('O3W1.' + truncated.toString('base64url'), rotated),
      ).toThrow('invalid sealed webhook secret')
    }
    expect(openWebhookSecret('retained-plaintext', rotated)).toEqual({
      secret: 'retained-plaintext',
      legacy: true,
    })
  })

  it('stores an encrypted secret and returns the usable key only for delivery', async () => {
    const secret = 'webhook-secret-that-must-not-be-stored'
    const statements: unknown[][] = []
    const sql = Object.assign(
      vi.fn(async (...args: unknown[]) => {
        statements.push(args)
        return [{ allowed: true, full: false }]
      }),
      {
        begin: async (fn: (tx: typeof sql) => unknown) => fn(sql),
        json: (value: unknown) => value,
      },
    )
    const master = credentialKeyring({
      credentialEncryptionKey: 'x'.repeat(32),
      sessionSecret: 'y'.repeat(32),
    })
    const store = new PostgresWebhooks(sql as never, master)
    const created = await store.create('app-id', {
      url: 'https://example.com',
      events: [],
    })
    if (typeof created === 'string') throw new Error(created)
    const returnedSecret = created.signingSecret
    expect(returnedSecret).toBeTruthy()
    const insert = statements.find((statement) =>
      String(statement[0]).includes('INSERT INTO farm.integration_webhooks'),
    )
    expect(insert).toBeDefined()
    expect(JSON.stringify(insert)).not.toContain(returnedSecret)
    expect(String(insert![0])).toContain('signing_secret')
    const secretBinding = insert!
      .slice(1)
      .find((value) => typeof value === 'string' && value.startsWith('O3W1.'))
    expect(secretBinding).toBeTypeOf('string')
    const persistedDelivery = openWebhookSecret(String(secretBinding), master)
    expect(persistedDelivery.secret).toBe(returnedSecret)

    const sealed = sealWebhookSecret(returnedSecret, master)
    expect(sealed).not.toContain(returnedSecret)
    const delivery = openWebhookSecret(sealed, master)
    expect(delivery.secret).toBe(returnedSecret)
    const timestamp = '123'
    const body = '{}'
    const expected = createHmac('sha256', returnedSecret)
      .update(`${timestamp}.${body}`)
      .digest('hex')
    const actual = createHmac('sha256', delivery.secret)
      .update(`${timestamp}.${body}`)
      .digest('hex')
    expect(timingSafeEqual(Buffer.from(expected), Buffer.from(actual))).toBe(
      true,
    )
    const persistedActual = createHmac('sha256', persistedDelivery.secret)
      .update(`${timestamp}.${body}`)
      .digest('hex')
    expect(
      timingSafeEqual(Buffer.from(expected), Buffer.from(persistedActual)),
    ).toBe(true)
  })
})
