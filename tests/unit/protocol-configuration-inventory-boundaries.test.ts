import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import {
  ConfigurationInventoryExpectation,
  configurationInventoryAckPayload,
  decodeConfigurationInventoryAck,
  deriveConfigurationAssignmentIdentity,
  encodeConfigurationInventoryAck,
  signConfigurationInventoryAck,
  verifyConfigurationInventoryAck,
  type ConfigurationInventoryAck,
} from '../../packages/farm-protocol/src/configuration-inventory.ts'

const uuid = '00000000-0000-4000-8000-000000000001'
const otherUuid = '00000000-0000-4000-8000-000000000002'
const digest = 'A'.repeat(43)
const otherDigest = 'B'.repeat(42) + 'A'
const stable = {
  account_id: 'owner',
  farm_id: uuid,
  agent_id: otherUuid,
  bridge_instance_id: 'bridge-1',
  device_id: 'device-1',
}
const claims: ConfigurationInventoryAck = {
  v: 1,
  protocol: 'config-v1',
  purpose: 'configuration-inventory-ack',
  context: {
    account_id: 'owner',
    farm_id: uuid,
    agent_id: uuid,
    key_id: uuid,
    transport_id: uuid,
    browser_thumbprint: digest,
    connector_fingerprint: 'SHA256:' + digest,
    credential_jti: uuid,
    configuration_binding_sha256: digest,
    origin: 'https://farm.example',
    audience: 'https://farm.example',
  },
  kid: 'issuer-1',
  issuer: 'https://farm.example',
  operation_id: uuid,
  committed_receipt_sha256: digest,
  committed_revision: 1,
  assignment_id: uuid,
  printer_key: 'kobra-x-' + digest,
  nonce: digest,
  issued_at: 1_000,
  expires_at: 31_000,
}
const now = 1_001

function expectationOf(value: ConfigurationInventoryAck) {
  const { v, protocol, purpose, nonce, issued_at, expires_at, ...expected } =
    value
  return ConfigurationInventoryExpectation.parse(expected)
}

function keyPair(extractable = false) {
  return crypto.subtle.generateKey('Ed25519', extractable, ['sign', 'verify'])
}

describe('configuration assignment identity boundaries', () => {
  it('derives both identifiers from the whole canonical stable record only', async () => {
    // Persisted identities depend on this exact derivation. Computed here with
    // an independent hash over a hand-written canonical record.
    const hash = createHash('sha256')
      .update(
        'Open3DFarmManager/configuration-assignment-identity/config-v1\0' +
          `{"account_id":"owner","agent_id":"${otherUuid}",` +
          `"bridge_instance_id":"bridge-1","device_id":"device-1",` +
          `"farm_id":"${uuid}"}`,
      )
      .digest()
    const identity = await deriveConfigurationAssignmentIdentity(stable)
    expect(Object.keys(identity).sort()).toEqual([
      'assignment_id',
      'printer_key',
    ])
    expect(identity.printer_key).toBe('kobra-x-' + base64url(hash))
    const bytes = Buffer.from(hash.subarray(0, 16))
    bytes[6] = (bytes[6]! & 0x0f) | 0x80
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    expect(identity.assignment_id.replaceAll('-', '')).toBe(
      bytes.toString('hex'),
    )
  })

  it('never lets one field value stand in for another', async () => {
    const variants = [
      stable,
      { ...stable, farm_id: stable.agent_id, agent_id: stable.farm_id },
      {
        ...stable,
        bridge_instance_id: stable.device_id,
        device_id: stable.bridge_instance_id,
      },
      { ...stable, bridge_instance_id: 'ab', device_id: 'c' },
      { ...stable, bridge_instance_id: 'a', device_id: 'bc' },
      { ...stable, device_id: 'Device-1' },
      { ...stable, account_id: 'Owner' },
    ]
    const identities = await Promise.all(
      variants.map((value) => deriveConfigurationAssignmentIdentity(value)),
    )
    expect(new Set(identities.map((item) => item.assignment_id)).size).toBe(
      variants.length,
    )
    expect(
      new Set(identities.map((item) => item.printer_key.slice(-43))).size,
    ).toBe(variants.length)
  })

  it('names a printer family only from an exact leading bridge prefix', async () => {
    for (const bridge_instance_id of [
      'moonraker',
      'bambu',
      'Moonraker-1',
      'BAMBU-1',
      'moonraker_1',
      'x-moonraker-1',
      'x-bambu-1',
    ]) {
      const { printer_key } = await deriveConfigurationAssignmentIdentity({
        ...stable,
        bridge_instance_id,
      })
      expect(printer_key, bridge_instance_id).toMatch(/^kobra-x-.{43}$/)
    }
    // The observed device identifier is not evidence of the backend family.
    for (const device_id of ['moonraker-1', 'bambu-1']) {
      const { printer_key } = await deriveConfigurationAssignmentIdentity({
        ...stable,
        device_id,
      })
      expect(printer_key, device_id).toMatch(/^kobra-x-.{43}$/)
    }
  })

  it('refuses incomplete or malformed identity input instead of filling it in', async () => {
    for (const field of Object.keys(stable) as (keyof typeof stable)[]) {
      const { [field]: _removed, ...missing } = stable
      await expect(
        deriveConfigurationAssignmentIdentity(missing),
        field,
      ).rejects.toThrow()
      for (const value of [undefined, null, '', ' ', 1, `${stable[field]}\n`])
        await expect(
          deriveConfigurationAssignmentIdentity({ ...stable, [field]: value }),
          `${field}: ${JSON.stringify(value)}`,
        ).rejects.toThrow()
    }
    const hexUuid = 'abcdefab-cdef-4abc-8def-abcdefabcdef'
    for (const patch of [
      { farm_id: hexUuid.toUpperCase() },
      { agent_id: hexUuid.toUpperCase() },
      { account_id: 'a'.repeat(129) },
      { bridge_instance_id: 'a'.repeat(65) },
      { bridge_instance_id: '-leading' },
      { device_id: 'a'.repeat(65) },
      { device_id: '.leading' },
      { device_id: 'path/segment' },
      // Observed printer attributes are not part of the stable identity.
      { serial: 'unknown' },
      { model: 'unknown' },
    ])
      await expect(
        deriveConfigurationAssignmentIdentity({ ...stable, ...patch }),
        JSON.stringify(patch),
      ).rejects.toThrow()
    await expect(
      deriveConfigurationAssignmentIdentity({
        ...stable,
        account_id: 'a'.repeat(128),
        farm_id: hexUuid,
        bridge_instance_id: 'a'.repeat(64),
        device_id: 'a'.repeat(64),
      }),
    ).resolves.toHaveProperty('printer_key')
  })
})

describe('configuration inventory acknowledgement boundaries', () => {
  it('binds the signature to every claim, even when expectations follow the change', async () => {
    const keys = await keyPair()
    const ack = await signConfigurationInventoryAck(claims, keys.privateKey)
    expect(
      await verifyConfigurationInventoryAck(
        ack,
        keys.publicKey,
        expectationOf(claims),
        now,
      ),
    ).toBe(true)
    const context: ConfigurationInventoryAck['context'] = {
      account_id: 'intruder',
      farm_id: otherUuid,
      agent_id: otherUuid,
      key_id: otherUuid,
      transport_id: otherUuid,
      browser_thumbprint: otherDigest,
      connector_fingerprint: 'SHA256:' + otherDigest,
      credential_jti: otherUuid,
      configuration_binding_sha256: otherDigest,
      origin: 'https://other.example',
      audience: 'https://other.example',
    }
    const replacements = {
      kid: 'issuer-2',
      issuer: 'https://other.example',
      operation_id: otherUuid,
      committed_receipt_sha256: otherDigest,
      committed_revision: 2,
      assignment_id: otherUuid,
      printer_key: 'moonraker-' + digest,
      nonce: otherDigest,
      issued_at: 1_001,
      expires_at: 30_999,
    }
    const changed: [string, ConfigurationInventoryAck][] = [
      ...Object.entries(replacements).map(
        ([field, value]): [string, ConfigurationInventoryAck] => [
          field,
          { ...claims, [field]: value },
        ],
      ),
      ...Object.entries(context).map(
        ([field, value]): [string, ConfigurationInventoryAck] => [
          `context.${field}`,
          { ...claims, context: { ...claims.context, [field]: value } },
        ],
      ),
    ]
    expect(Object.keys(context).sort()).toEqual(
      Object.keys(claims.context).sort(),
    )
    for (const [field, value] of changed) {
      const expected = expectationOf(value)
      expect(
        await verifyConfigurationInventoryAck(
          { ...value, signature: ack.signature },
          keys.publicKey,
          expected,
          now,
        ),
        field,
      ).toBe(false)
      // Control: the changed claims are otherwise acceptable once signed.
      expect(
        await verifyConfigurationInventoryAck(
          await signConfigurationInventoryAck(value, keys.privateKey),
          keys.publicKey,
          expected,
          now,
        ),
        field,
      ).toBe(true)
    }
  })

  it('treats neither missing nor extra observed values as matching evidence', async () => {
    const keys = await keyPair()
    const ack = await signConfigurationInventoryAck(claims, keys.privateKey)
    const expected = expectationOf(claims)
    const verify = (input: unknown, expectation: unknown) =>
      verifyConfigurationInventoryAck(
        input,
        keys.publicKey,
        expectation as ConfigurationInventoryExpectation,
        now,
      )
    expect(await verify(ack, expected)).toBe(true)
    for (const field of Object.keys(expected)) {
      const partial: Record<string, unknown> = { ...expected }
      delete partial[field]
      expect(await verify(ack, partial), field).toBe(false)
    }
    for (const field of Object.keys(expected.context)) {
      const partial: Record<string, unknown> = { ...expected.context }
      delete partial[field]
      expect(
        await verify(ack, { ...expected, context: partial }),
        `context.${field}`,
      ).toBe(false)
    }
    for (const [input, expectation] of [
      [{ ...ack, serial: 'unknown' }, expected],
      [{ ...ack, context: { ...ack.context, serial: 'unknown' } }, expected],
      [ack, { ...expected, serial: 'unknown' }],
      [
        ack,
        { ...expected, context: { ...expected.context, serial: 'unknown' } },
      ],
      [claims, expected],
      [null, expected],
      [ack, null],
    ])
      expect(await verify(input, expectation)).toBe(false)
  })

  it('refuses out-of-range targets before signing', async () => {
    const keys = await keyPair()
    for (const patch of [
      { committed_revision: 0 },
      { committed_revision: 1.5 },
      { committed_revision: 2_147_483_647 },
      { printer_key: 'unknown-' + digest },
      { printer_key: 'kobra-x-' + 'A'.repeat(42) },
      { printer_key: 'kobra-x-' + 'A'.repeat(42) + 'B' },
      { printer_key: 'kobra-x-' + digest + 'A' },
      { assignment_id: 'unknown' },
      { operation_id: null },
      { committed_receipt_sha256: '' },
    ]) {
      await expect(
        signConfigurationInventoryAck({ ...claims, ...patch }, keys.privateKey),
        JSON.stringify(patch),
      ).rejects.toThrow()
      expect(() =>
        configurationInventoryAckPayload({ ...claims, ...patch }),
      ).toThrow()
    }
    await expect(
      signConfigurationInventoryAck(
        { ...claims, committed_revision: 2_147_483_646 },
        keys.privateKey,
      ),
    ).resolves.toHaveProperty('committed_revision', 2_147_483_646)
  })

  it('accepts only the intended issuer key types', async () => {
    const keys = await keyPair()
    const extractable = await keyPair(true)
    const ecdsa = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    )
    for (const key of [
      extractable.privateKey,
      keys.publicKey,
      ecdsa.privateKey,
    ])
      await expect(signConfigurationInventoryAck(claims, key)).rejects.toThrow(
        'nonextractable Ed25519',
      )
    const ack = await signConfigurationInventoryAck(claims, keys.privateKey)
    for (const key of [keys.privateKey, ecdsa.publicKey])
      expect(
        await verifyConfigurationInventoryAck(
          ack,
          key,
          expectationOf(claims),
          now,
        ),
      ).toBe(false)
  })

  it('decodes only the single canonical wire form', async () => {
    const keys = await keyPair()
    const ack = await signConfigurationInventoryAck(claims, keys.privateKey)
    const wire = encodeConfigurationInventoryAck(ack)
    expect(decodeConfigurationInventoryAck(wire)).toEqual(ack)
    const { v, ...rest } = JSON.parse(wire) as Record<string, unknown>
    for (const input of [
      ' ' + wire,
      wire + '\n',
      JSON.stringify({ v, ...rest }),
      wire.slice(0, -1) + `,"printer_key":"${ack.printer_key}"}`,
      ack,
      new TextEncoder().encode(wire),
    ])
      expect(() => decodeConfigurationInventoryAck(input)).toThrow()
  })
})
