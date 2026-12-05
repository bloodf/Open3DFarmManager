// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { EXPANDED_INVENTORY_PURPOSE } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
  MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES,
  MAX_EXPANDED_INVENTORY_KEY_VALIDITY_MS,
  decodeExpandedInventoryKeyMetadata,
  encodeExpandedInventoryKeyMetadata,
  importExpandedInventoryKeyMetadata,
  isExpandedInventoryKeyMetadataCurrent,
} from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'

// Synthetic Ed25519 SPKI: fixed prefix and 32 repeated bytes. Not a real key.
const syntheticSpki =
  'MCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE'
const base = {
  schema: EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
  v: 1,
  purpose: EXPANDED_INVENTORY_PURPOSE,
  issuer: 'issuer-one',
  key_id: 'purpose-key-1',
  public_key_spki: syntheticSpki,
  not_before: 1_000,
  not_after: 61_000,
}
const wire = (value: unknown) => canonicalize(value)

describe('expanded inventory purpose key metadata', () => {
  it('pins exact literals', () => {
    expect(EXPANDED_INVENTORY_KEY_METADATA_SCHEMA).toBe(
      'open3dfarmmanager.expanded-inventory-purpose-key-metadata',
    )
    expect(EXPANDED_INVENTORY_PURPOSE).toBe('expanded-inventory-current-role')
    expect(MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES).toBe(2048)
    expect(syntheticSpki).toHaveLength(59)
  })

  it('decodes canonical synthetic metadata as a frozen DTO', () => {
    const encoded = encodeExpandedInventoryKeyMetadata(base)
    expect(encoded).toBe(
      '{"issuer":"issuer-one","key_id":"purpose-key-1","not_after":61000,' +
        '"not_before":1000,"public_key_spki":"' +
        syntheticSpki +
        '","purpose":"expanded-inventory-current-role",' +
        '"schema":"open3dfarmmanager.expanded-inventory-purpose-key-metadata","v":1}',
    )
    const decoded = decodeExpandedInventoryKeyMetadata(encoded)
    expect(decoded).toEqual(base)
    expect(Object.isFrozen(decoded)).toBe(true)
  })

  it('refuses wrong, reflected or legacy purposes and schemas', () => {
    for (const purpose of [
      'expanded-current-inventory-read',
      'trusted-key-set',
      'read-only-rtc',
      'EXPANDED-INVENTORY-CURRENT-ROLE',
    ])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, purpose })),
      ).toThrow()
    expect(() =>
      decodeExpandedInventoryKeyMetadata(
        wire({ ...base, schema: 'trusted-key-set' }),
      ),
    ).toThrow()
    expect(() =>
      decodeExpandedInventoryKeyMetadata(wire({ ...base, v: 2 })),
    ).toThrow()
  })

  it('refuses unknown fields including authority and private material', () => {
    for (const extra of [
      { commands_enabled: false },
      { farm_role: 'owner' },
      { private_key: 'x' },
      { d: 'x' },
      { trust_from_browser: true },
      { issuer_keys: [] },
      { kid: 'purpose-key-1' },
    ])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, ...extra })),
      ).toThrow()
  })

  it('refuses missing fields, legacy key-set entries and arrays', () => {
    const missing: Record<string, unknown> = { ...base }
    delete missing.key_id
    expect(() => decodeExpandedInventoryKeyMetadata(wire(missing))).toThrow()
    // A legacy TrustedIssuerKey entry is not purpose metadata.
    expect(() =>
      decodeExpandedInventoryKeyMetadata(
        wire({
          issuer: 'issuer-one',
          kid: 'purpose-key-1',
          public_key_spki: syntheticSpki,
        }),
      ),
    ).toThrow()
    expect(() => decodeExpandedInventoryKeyMetadata(wire([base]))).toThrow()
  })

  it('refuses duplicate, noncanonical and non-string wire', () => {
    const canonical = wire(base)
    expect(() =>
      decodeExpandedInventoryKeyMetadata(canonical.replace('{', '{"v":1,')),
    ).toThrow(/duplicate-key/)
    expect(() =>
      decodeExpandedInventoryKeyMetadata(JSON.stringify(base)),
    ).toThrow(/Canonical/)
    expect(() => decodeExpandedInventoryKeyMetadata(` ${canonical}`)).toThrow()
    expect(() => decodeExpandedInventoryKeyMetadata(base)).toThrow()
    expect(() =>
      decodeExpandedInventoryKeyMetadata(canonical.replace('1000', '1e3')),
    ).toThrow()
  })

  it('refuses oversize wire before JSON parsing', () => {
    const oversize = ' '.repeat(MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES + 1)
    expect(() => decodeExpandedInventoryKeyMetadata(oversize)).toThrow(
      /byte limit/,
    )
    const multibyte = 'é'.repeat(1025)
    expect(() => decodeExpandedInventoryKeyMetadata(multibyte)).toThrow(
      /byte limit/,
    )
  })

  it('enforces issuer and key id bounds', () => {
    for (const issuer of ['', 'a'.repeat(129), 'https://issuer', 'a b'])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, issuer })),
      ).toThrow()
    for (const key_id of ['', 'k'.repeat(129), 'key.1'])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, key_id })),
      ).toThrow()
    expect(
      decodeExpandedInventoryKeyMetadata(
        wire({ ...base, issuer: 'a'.repeat(128), key_id: 'k'.repeat(128) }),
      ).issuer,
    ).toHaveLength(128)
  })

  it('requires a canonical Ed25519 SPKI', () => {
    const wrongOidPrefix = 'MCowBQYDK2VxAyEA' + syntheticSpki.slice(16)
    for (const public_key_spki of [
      wrongOidPrefix,
      syntheticSpki.slice(0, 58),
      syntheticSpki + 'E',
      syntheticSpki.slice(0, 58) + 'F',
      syntheticSpki.replace('MC', 'mc'),
    ])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, public_key_spki })),
      ).toThrow()
  })

  it('requires finite bounded validity and integer timestamps', () => {
    for (const times of [
      { not_before: 1_000, not_after: 1_000 },
      { not_before: 2_000, not_after: 1_000 },
      { not_before: 0, not_after: MAX_EXPANDED_INVENTORY_KEY_VALIDITY_MS + 1 },
      { not_before: -1, not_after: 1_000 },
      { not_before: 1.5, not_after: 1_000 },
      { not_before: 0, not_after: Number.MAX_SAFE_INTEGER + 1 },
    ])
      expect(() =>
        decodeExpandedInventoryKeyMetadata(wire({ ...base, ...times })),
      ).toThrow()
    expect(() =>
      decodeExpandedInventoryKeyMetadata(
        wire({ ...base, not_before: 0, not_after: null }),
      ),
    ).toThrow()
    expect(
      decodeExpandedInventoryKeyMetadata(
        wire({
          ...base,
          not_before: 0,
          not_after: MAX_EXPANDED_INVENTORY_KEY_VALIDITY_MS,
        }),
      ).not_after,
    ).toBe(7_776_000_000)
  })

  it('reports current only inside [not_before, not_after)', () => {
    const metadata = decodeExpandedInventoryKeyMetadata(wire(base))
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, 999)).toBe(false)
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, 1_000)).toBe(true)
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, 60_999)).toBe(true)
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, 61_000)).toBe(false)
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, Number.NaN)).toBe(
      false,
    )
    expect(isExpandedInventoryKeyMetadataCurrent(metadata, 1_000.5)).toBe(false)
  })

  it('imports a verify-only public key after decoding', async () => {
    // Test-only ephemeral key; never persisted or trusted.
    const keys = await crypto.subtle.generateKey('Ed25519', true, [
      'sign',
      'verify',
    ])
    const spki = base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
    )
    const imported = await importExpandedInventoryKeyMetadata(
      wire({ ...base, public_key_spki: spki }),
    )
    expect(imported.publicKey.type).toBe('public')
    expect(imported.publicKey.algorithm.name).toBe('Ed25519')
    expect(imported.publicKey.usages).toEqual(['verify'])
    const message = new TextEncoder().encode('synthetic')
    const signature = await crypto.subtle.sign(
      'Ed25519',
      keys.privateKey,
      message,
    )
    expect(
      await crypto.subtle.verify(
        'Ed25519',
        imported.publicKey,
        signature,
        message,
      ),
    ).toBe(true)
    await expect(
      importExpandedInventoryKeyMetadata(
        ' '.repeat(MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES + 1),
      ),
    ).rejects.toThrow(/byte limit/)
    await expect(
      importExpandedInventoryKeyMetadata(
        wire({ ...base, purpose: 'trusted-key-set' }),
      ),
    ).rejects.toThrow()
  })
})
