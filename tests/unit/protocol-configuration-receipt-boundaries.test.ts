import { describe, expect, it } from 'vitest'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { connectorFingerprintFromSpki } from '../../packages/farm-protocol/src/configuration-binding.ts'
import { CONFIGURATION_DOMAINS } from '../../packages/farm-protocol/src/configuration-common.ts'
import {
  ConfigurationReceiptClaims,
  SignedConfigurationReceipt,
  configurationReceiptHash,
  configurationReceiptMatchesContext,
  decodeConfigurationReceipt,
  encodeConfigurationReceipt,
  signConfigurationReceipt,
  verifyConfigurationReceipt,
} from '../../packages/farm-protocol/src/configuration-receipt.ts'

// Synthetic, in-process identifiers and keys only.
const ids = {
  receipt: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  otherReceipt: 'abababab-abab-4bab-8bab-abababababab',
  farm: '22222222-2222-4222-8222-222222222222',
  agent: '33333333-3333-4333-8333-333333333333',
  operation: '88888888-8888-4888-8888-888888888888',
}
const digest = (seed: number) => base64url(new Uint8Array(32).fill(seed))
const TARGET = digest(3)
const PRIOR = digest(7)
type Phase =
  'prepared' | 'local-committed' | 'inventory-confirmed' | 'recovery-required'

async function connector() {
  const keys = (await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
  )
  return { ...keys, fingerprint: await connectorFingerprintFromSpki(spki) }
}
type Connector = Awaited<ReturnType<typeof connector>>

function claims(
  c: Connector,
  phase: Phase,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const committed =
    phase === 'local-committed' || phase === 'inventory-confirmed'
  return {
    v: 1,
    purpose: 'configuration-receipt',
    protocol: 'config-v1',
    receipt_id: ids.receipt,
    account_id: 'account_1',
    farm_id: ids.farm,
    agent_id: ids.agent,
    connector_fingerprint: c.fingerprint,
    operation_id: ids.operation,
    phase,
    target: {
      target_sha256: TARGET,
      device_id: 'kobra-x-0001',
      bridge_instance_id: 'bridge-managed-1',
    },
    observed: {
      device_id: 'kobra-x-0001',
      model: 'Kobra X',
      firmware: { status: 'unknown' },
      support: 'unqualified',
    },
    expected_revision: 4,
    committed_revision: committed ? 5 : null,
    recovery_reason: phase === 'recovery-required' ? 'commit-incomplete' : null,
    prior_receipt_sha256: phase === 'prepared' ? null : PRIOR,
    issued_at: 1_800_000_000_000,
    ...overrides,
  }
}

/** Signs arbitrary bytes in the receipt domain, bypassing claim validation. */
async function rawSign(c: Connector, body: Record<string, unknown>) {
  return base64url(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: 'Ed25519' },
        c.privateKey,
        new TextEncoder().encode(
          CONFIGURATION_DOMAINS.receipt + canonicalize(body),
        ),
      ),
    ),
  )
}

describe('configuration receipt cross-field refusal', () => {
  it('refuses phase/revision/recovery/chain combinations the contract test does not pin', async () => {
    const c = await connector()
    const refused: Array<[Phase, Record<string, unknown>]> = [
      // recovery-required never carries an applied revision
      ['recovery-required', { committed_revision: 5 }],
      // inventory confirmation needs exactly expected + 1
      ['inventory-confirmed', { committed_revision: null }],
      ['inventory-confirmed', { committed_revision: 6 }],
      ['inventory-confirmed', { committed_revision: 4 }],
      // committed and confirmed phases never carry a recovery reason
      ['local-committed', { recovery_reason: 'inventory-mismatch' }],
      ['inventory-confirmed', { recovery_reason: 'journal-inconsistent' }],
      // every phase after prepare chains to a prior receipt
      ['local-committed', { prior_receipt_sha256: null }],
      ['inventory-confirmed', { prior_receipt_sha256: null }],
      ['recovery-required', { prior_receipt_sha256: null }],
      // observed identity must match the immutable target device
      [
        'local-committed',
        {
          target: {
            target_sha256: TARGET,
            device_id: 'kobra-x-0002',
            bridge_instance_id: 'bridge-managed-1',
          },
        },
      ],
    ]
    for (const [phase, patch] of refused) {
      expect(
        ConfigurationReceiptClaims.safeParse(claims(c, phase, patch)).success,
        `${phase} ${JSON.stringify(patch)}`,
      ).toBe(false)
      await expect(
        signConfigurationReceipt(claims(c, phase, patch), c.privateKey),
      ).rejects.toThrow()
    }
  })

  it('refuses a committed revision past the revision ceiling instead of wrapping', async () => {
    const c = await connector()
    const ceiling = 2_147_483_646
    for (const phase of ['local-committed', 'inventory-confirmed'] as const) {
      await expect(
        signConfigurationReceipt(
          claims(c, phase, {
            expected_revision: ceiling,
            committed_revision: ceiling + 1,
          }),
          c.privateKey,
        ),
      ).rejects.toThrow()
      const below = await signConfigurationReceipt(
        claims(c, phase, {
          expected_revision: ceiling - 1,
          committed_revision: ceiling,
        }),
        c.privateKey,
      )
      expect(below.committed_revision).toBe(ceiling)
    }
    // A prepared receipt may still record the ceiling as expectation.
    const prepared = await signConfigurationReceipt(
      claims(c, 'prepared', { expected_revision: ceiling }),
      c.privateKey,
    )
    expect(prepared.committed_revision).toBeNull()
  })

  it('refuses malformed revision, phase and time fields', async () => {
    const c = await connector()
    const refused: Array<[Phase, Record<string, unknown>]> = [
      ['prepared', { expected_revision: '4' }],
      ['prepared', { expected_revision: 4.5 }],
      ['prepared', { expected_revision: -1 }],
      ['prepared', { expected_revision: Number.NaN }],
      ['local-committed', { committed_revision: '5' }],
      ['local-committed', { committed_revision: 5.0000001 }],
      ['local-committed', { phase: 'applied' }],
      ['local-committed', { phase: 'committed' }],
      ['local-committed', { phase: 'LOCAL-COMMITTED' }],
      ['recovery-required', { recovery_reason: 'unknown' }],
      ['prepared', { issued_at: -1 }],
      ['prepared', { issued_at: '1800000000000' }],
      ['prepared', { receipt_id: 'not-a-uuid' }],
      ['prepared', { operation_id: null }],
      ['prepared', { prior_receipt_sha256: '' }],
      ['local-committed', { prior_receipt_sha256: 'x'.repeat(43) + '!' }],
      ['prepared', { connector_fingerprint: digest(1) }],
    ]
    for (const [phase, patch] of refused)
      await expect(
        signConfigurationReceipt(claims(c, phase, patch), c.privateKey),
        `${phase} ${JSON.stringify(patch)}`,
      ).rejects.toThrow()
    // Missing required fields are refused, not defaulted.
    for (const field of [
      'committed_revision',
      'recovery_reason',
      'prior_receipt_sha256',
      'observed',
      'target',
    ]) {
      const { [field]: _dropped, ...partial } = claims(c, 'local-committed')
      await expect(
        signConfigurationReceipt(partial, c.privateKey),
        field,
      ).rejects.toThrow()
    }
  })
})

describe('configuration receipt wire and signature identity', () => {
  it('never accepts a validly signed but inconsistent applied claim', async () => {
    const c = await connector()
    // A prepared receipt relabelled as committed, signed directly in the
    // receipt domain so only claim validation can stop it.
    const forged = {
      ...claims(c, 'prepared'),
      phase: 'local-committed',
      committed_revision: 5,
    }
    const signature = await rawSign(c, forged)
    expect(
      await verifyConfigurationReceipt({ ...forged, signature }, c.publicKey),
    ).toBe(false)
    expect(() =>
      decodeConfigurationReceipt(canonicalize({ ...forged, signature })),
    ).toThrow()
    await expect(
      configurationReceiptHash({ ...forged, signature }),
    ).rejects.toThrow()
    // Same for a recovery receipt claiming an applied revision.
    const recovery = {
      ...claims(c, 'recovery-required'),
      committed_revision: 5,
    }
    expect(
      await verifyConfigurationReceipt(
        { ...recovery, signature: await rawSign(c, recovery) },
        c.publicKey,
      ),
    ).toBe(false)
  })

  it('refuses duplicate, extra and non-canonical wire fields', async () => {
    const c = await connector()
    const prepared = await signConfigurationReceipt(
      claims(c, 'prepared'),
      c.privateKey,
    )
    const wire = encodeConfigurationReceipt(prepared)
    expect(decodeConfigurationReceipt(wire)).toEqual(prepared)
    // A trailing duplicate key must not upgrade the phase or revision.
    for (const duplicate of [
      '"phase":"local-committed"',
      '"committed_revision":5',
      '"receipt_id":"' + ids.otherReceipt + '"',
      '"signature":"' + prepared.signature + '"',
    ])
      expect(
        () =>
          decodeConfigurationReceipt(
            wire.replace(/\}$/, ',' + duplicate + '}'),
          ),
        duplicate,
      ).toThrow()
    expect(() =>
      decodeConfigurationReceipt(
        wire.replace(/^\{/, '{"phase":"inventory-confirmed",'),
      ),
    ).toThrow()
    // Extra fields that could pose as an applied result are refused.
    for (const extra of [
      { applied: true },
      { state: 'local-committed' },
      { result: 'ok' },
    ]) {
      expect(() =>
        decodeConfigurationReceipt(canonicalize({ ...prepared, ...extra })),
      ).toThrow()
      expect(
        await verifyConfigurationReceipt(
          { ...prepared, ...extra },
          c.publicKey,
        ),
      ).toBe(false)
    }
    expect(() =>
      decodeConfigurationReceipt(
        canonicalize({
          ...prepared,
          target: { ...prepared.target, applied: true },
        }),
      ),
    ).toThrow()
    // Unsigned or truncated receipts are not receipts.
    const { signature: _s, ...unsigned } = prepared
    expect(() => decodeConfigurationReceipt(canonicalize(unsigned))).toThrow()
    expect(SignedConfigurationReceipt.safeParse(unsigned).success).toBe(false)
    expect(() => decodeConfigurationReceipt(wire.slice(0, -1))).toThrow()
    expect(() => decodeConfigurationReceipt(JSON.parse(wire))).toThrow()
  })

  it('binds the signature to receipt, target and revision identity', async () => {
    const c = await connector()
    const committed = await signConfigurationReceipt(
      claims(c, 'local-committed'),
      c.privateKey,
    )
    expect(await verifyConfigurationReceipt(committed, c.publicKey)).toBe(true)
    // Each patch keeps the claims internally consistent, so only the
    // signature binding can refuse it.
    for (const patch of [
      { receipt_id: ids.otherReceipt },
      { operation_id: ids.otherReceipt },
      { target: { ...committed.target, target_sha256: digest(9) } },
      {
        target: { ...committed.target, device_id: 'kobra-x-0002' },
        observed: { ...committed.observed, device_id: 'kobra-x-0002' },
      },
      { expected_revision: 5, committed_revision: 6 },
      { prior_receipt_sha256: digest(8) },
      { issued_at: committed.issued_at + 1 },
      { observed: { ...committed.observed, model: null } },
    ]) {
      const altered = { ...committed, ...patch }
      expect(
        SignedConfigurationReceipt.safeParse(altered).success,
        JSON.stringify(patch),
      ).toBe(true)
      expect(
        await verifyConfigurationReceipt(altered, c.publicKey),
        JSON.stringify(patch),
      ).toBe(false)
      expect(await configurationReceiptHash(altered)).not.toBe(
        await configurationReceiptHash(committed),
      )
    }
    // A signature from another receipt of the same Connector does not transfer.
    const other = await signConfigurationReceipt(
      claims(c, 'local-committed', { receipt_id: ids.otherReceipt }),
      c.privateKey,
    )
    expect(
      await verifyConfigurationReceipt(
        { ...committed, signature: other.signature },
        c.publicKey,
      ),
    ).toBe(false)
    // Malformed signatures are refused rather than thrown.
    for (const signature of [
      '',
      committed.signature.slice(0, -1),
      committed.signature + 'A',
      committed.signature.replace(/.$/, 'B'),
      'A'.repeat(86),
    ])
      expect(
        await verifyConfigurationReceipt(
          { ...committed, signature },
          c.publicKey,
        ),
      ).toBe(false)
    for (const input of [null, undefined, 'x', [], {}])
      expect(await verifyConfigurationReceipt(input, c.publicKey)).toBe(false)
  })

  it('matches context on the receipt identity only, never on a phase upgrade', async () => {
    const c = await connector()
    const context = {
      account_id: 'account_1',
      farm_id: ids.farm,
      agent_id: ids.agent,
      operation_id: ids.operation,
      target_sha256: TARGET,
      device_id: 'kobra-x-0001',
      expected_revision: 4,
    }
    const prepared = await signConfigurationReceipt(
      claims(c, 'prepared'),
      c.privateKey,
    )
    const committed = await signConfigurationReceipt(
      claims(c, 'local-committed', {
        prior_receipt_sha256: await configurationReceiptHash(prepared),
      }),
      c.privateKey,
    )
    expect(configurationReceiptMatchesContext(prepared, context)).toBe(true)
    expect(configurationReceiptMatchesContext(committed, context)).toBe(true)
    // Context equality says nothing about phase: a prepared receipt stays
    // prepared with no applied revision, and the chain hash differs.
    expect(prepared.phase).toBe('prepared')
    expect(prepared.committed_revision).toBeNull()
    expect(committed.prior_receipt_sha256).toBe(
      await configurationReceiptHash(prepared),
    )
    expect(await configurationReceiptHash(committed)).not.toBe(
      committed.prior_receipt_sha256,
    )
    // Off-by-one and type-confused context values never match.
    for (const patch of [
      { expected_revision: 5 },
      { expected_revision: 3 },
      { expected_revision: '4' as unknown as number },
      { device_id: 'KOBRA-X-0001' },
      { target_sha256: TARGET + ' ' },
      { account_id: 'account_1 ' },
    ])
      expect(
        configurationReceiptMatchesContext(committed, { ...context, ...patch }),
        JSON.stringify(patch),
      ).toBe(false)
  })
})
