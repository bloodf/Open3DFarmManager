// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { signExpandedInventoryServiceProof } from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import {
  createInventoryServiceChallengeManager,
  consumeInventoryServiceProof,
  type InventoryServiceAdmission,
} from '../../apps/farm/server/utils/inventory-service-challenge-manager.ts'
const hash = 'A'.repeat(43)
async function fixture(
  mutate?: (admission: InventoryServiceAdmission) => void,
) {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const farmId = randomUUID(),
    agentId = randomUUID(),
    assignmentId = randomUUID()
  const assignments = [{ assignmentId, agentId, printerKey: 'printer-one' }]
  const set = await assignmentSetDigest({ farmId, agentId }, assignments)
  const browserKeys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', browserKeys.publicKey)
  const browser = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const binding = RtcSessionBindingV2.parse({
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'account-one',
    key_id: randomUUID(),
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
    ),
    connector_fingerprint:
      'SHA256:' +
      base64url(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new Uint8Array(
              await crypto.subtle.exportKey('spki', keys.publicKey),
            ),
          ),
        ),
      ),
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'https://farm.example',
    browser_nonce: hash,
    connector_nonce: hash,
    issued_at: 1000,
    expires_at: 31_000,
    commands_enabled: false,
    offer_sha256: hash,
    answer_sha256: hash,
    browser_dtls: Array(32).fill('AB').join(':'),
    connector_dtls: Array(32).fill('CD').join(':'),
    assignment_count: set.count,
    assignment_digest: set.digest,
  })

  const {
    v,
    purpose,
    transport_id,
    browser_nonce,
    connector_nonce,
    issued_at,
    expires_at,
    commands_enabled,
    offer_sha256,
    answer_sha256,
    browser_dtls,
    connector_dtls,
    ...authority
  } = binding
  void [
    v,
    purpose,
    transport_id,
    browser_nonce,
    connector_nonce,
    issued_at,
    expires_at,
    commands_enabled,
    offer_sha256,
    answer_sha256,
    browser_dtls,
    connector_dtls,
  ]
  const admission: InventoryServiceAdmission = {
    binding,
    assignments,
    selectedAssignment: assignments[0]!,
    scope: {
      sessionRecordId: 'session-one',
      farmId,
      agentId,
      keyId: binding.key_id,
    },
    authority: {
      ...authority,
      browser_public_key: (
        await validateBrowserDevicePublicKey(
          JSON.parse(JSON.stringify(browser.publicKey)),
        )
      ).publicKey,
      validUntil: 31000,
    },
    budget: { observedAt: 1000, validUntil: 31000, monotonicDeadline: 30050 },
    anchor: { wall: 1000, monotonic: 50 },
    deadline: 31000,
    deadlineMono: 30050,
  }
  mutate?.(admission)
  let context: InventoryServiceAdmission | null = admission
  const sample = { wall: 1000, monotonic: 50 }
  const manager = createInventoryServiceChallengeManager({
    current: () => context,
    clock: { sample: () => sample },
    supportHint: 'expanded-inventory-current-service-v1',
  })
  async function wire(
    challenge: NonNullable<Awaited<ReturnType<typeof manager.challenge>>>,
    overrides = {},
  ) {
    return signExpandedInventoryServiceProof(
      {
        ...challenge,
        current_service_id: randomUUID(),
        service_epoch: randomUUID(),
        configuration_revision: 1,
        ...overrides,
      },
      keys.privateKey,
    )
  }
  return {
    manager,
    admission,
    sample,
    wire,
    setContext(c: typeof context) {
      context = c
    },
  }
}
describe('admission browser JWK value matching', () => {
  it('admits independently parsed verified keys and keeps proofs single-use', async () => {
    const f = await fixture()
    expect(f.admission.authority.browser_public_key).not.toBe(
      f.admission.binding.browser_public_key,
    )
    expect(f.admission.authority.browser_public_key).toEqual(
      f.admission.binding.browser_public_key,
    )
    const challenge = await f.manager.challenge()
    expect(challenge).not.toBeNull()
    const wire = await f.wire(challenge!)
    const token = await f.manager.verify(wire)
    expect(token?.isCurrent()).toBe(true)
    expect(consumeInventoryServiceProof(token!)?.challenge_id).toBe(
      challenge!.challenge_id,
    )
    expect(consumeInventoryServiceProof(token!)).toBeNull()
    expect(await f.manager.verify(wire)).toBeNull()
  })
  it.each(['kty', 'crv', 'x', 'y'])(
    'refuses a differing %s key field before admission',
    async (field) => {
      const f = await fixture((admission) => {
        // Invalid literal variants also model untrusted runtime input without weakening the type.
        Reflect.set(
          admission.authority.browser_public_key,
          field,
          field === 'kty'
            ? 'RSA'
            : field === 'crv'
              ? 'P-384'
              : 'B' + 'A'.repeat(42),
        )
      })
      expect(await f.manager.challenge()).toBeNull()
      expect(await f.manager.challenge()).toBeNull()
    },
  )
  it('refuses a foreign principal even with the identical verified public key', async () => {
    const f = await fixture((admission) => {
      admission.authority.account_id = 'foreign-account'
    })
    expect(await f.manager.challenge()).toBeNull()
  })
  it.each(['wall', 'monotonic'] as const)(
    'expires the separately parsed key proof at its %s deadline',
    async (clock) => {
      const f = await fixture()
      const challenge = (await f.manager.challenge())!
      const token = (await f.manager.verify(await f.wire(challenge)))!
      f.sample[clock] = clock === 'wall' ? challenge.expires_at : 10050
      expect(token.isCurrent()).toBe(false)
      expect(consumeInventoryServiceProof(token)).toBeNull()
      expect(consumeInventoryServiceProof(token)).toBeNull()
    },
  )
})
