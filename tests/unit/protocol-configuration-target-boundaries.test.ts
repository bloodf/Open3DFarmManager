import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  CONFIGURATION_DOMAINS,
  CONFIGURATION_PROTOCOL,
  configurationDigest,
  configurationHash,
} from '../../packages/farm-protocol/src/configuration-common.ts'
import {
  AnycubicConfigurationTarget,
  ConfigurationImmutableTarget,
  ConfigurationIpv4,
  ConfigurationMoonrakerOrigin,
  ConfigurationObservedDevice,
  ConfigurationTarget,
  KobraClientCertificateInput,
  configurationTargetHash,
  withoutKobraClientCertificate,
} from '../../packages/farm-protocol/src/configuration-target.ts'

/**
 * Boundary coverage for the config-v1 target contract: one printer, named
 * explicitly, hashed the same way by the browser and by the Connector, and
 * never silently replaced by a default endpoint or a second identity.
 */

const kobraTarget = {
  v: 1,
  protocol: CONFIGURATION_PROTOCOL,
  backend: 'kobra-x',
  model: { family: 'anycubic-kobra-x', provisional: true },
  endpoint: { ipv4: '192.168.1.50', port: 7125 },
} as const

const anycubicTarget = {
  v: 1,
  protocol: CONFIGURATION_PROTOCOL,
  backend: 'anycubic',
  model: { family: 'anycubic-lan', provisional: true },
  host: '192.168.1.61',
  modelId: 'AC-K1',
  deviceId: 'K1-0001',
} as const

const moonrakerTarget = {
  v: 1,
  protocol: CONFIGURATION_PROTOCOL,
  backend: 'moonraker',
  model: { family: 'klipper-moonraker', provisional: true },
  origin: 'https://printer.local/',
} as const

const spoolmanTarget = {
  v: 1,
  protocol: CONFIGURATION_PROTOCOL,
  backend: 'spoolman',
  model: { family: 'spoolman', provisional: true },
  origin: 'https://spoolman.local/',
} as const

describe('configuration target identity', () => {
  it('hashes one target the same way whatever order its keys arrive in', async () => {
    const baseline = await configurationTargetHash(kobraTarget)
    const reordered = {
      endpoint: kobraTarget.endpoint,
      model: kobraTarget.model,
      backend: kobraTarget.backend,
      protocol: kobraTarget.protocol,
      v: kobraTarget.v,
    }
    expect(await configurationTargetHash(reordered)).toBe(baseline)
    expect(
      await configurationTargetHash(JSON.parse(JSON.stringify(kobraTarget))),
    ).toBe(baseline)
  })

  it('reads an explicitly undefined optional field as the absent field on the wire', async () => {
    // `undefined` cannot be carried by JSON, so the browser and the Connector
    // must not disagree about the identity of the same printer because one of
    // them left an optional field unset in memory.
    const baseline = await configurationTargetHash(kobraTarget)
    expect(
      await configurationTargetHash({ ...kobraTarget, device_id: undefined }),
    ).toBe(baseline)

    const withCertificate = {
      ...kobraTarget,
      client_certificate: {
        kind: 'inline',
        format: 'pem',
        certificate_pem: 'CERT',
        key_pem: 'KEY',
      },
    }
    const certificateBaseline = await configurationTargetHash(withCertificate)
    expect(
      await configurationTargetHash({
        ...withCertificate,
        client_certificate: {
          ...withCertificate.client_certificate,
          passphrase: undefined,
        },
      }),
    ).toBe(certificateBaseline)
  })

  it('lets the schema default fill one printer in instead of forking its identity', async () => {
    const baseline = await configurationTargetHash(anycubicTarget)
    const defaultPort = AnycubicConfigurationTarget.parse(anycubicTarget).port
    expect(
      await configurationTargetHash({ ...anycubicTarget, port: undefined }),
    ).toBe(baseline)
    expect(
      await configurationTargetHash({ ...anycubicTarget, port: defaultPort }),
    ).toBe(baseline)
    expect(
      await configurationTargetHash({
        ...anycubicTarget,
        port: defaultPort + 1,
      }),
    ).not.toBe(baseline)
  })

  it('binds the expected device identity so a mismatch cannot pass unnoticed', async () => {
    const unnamed = await configurationTargetHash(kobraTarget)
    const named = await configurationTargetHash({
      ...kobraTarget,
      device_id: 'kobra-x-0001',
    })
    const other = await configurationTargetHash({
      ...kobraTarget,
      device_id: 'kobra-x-0002',
    })
    expect(named).not.toBe(unnamed)
    expect(other).not.toBe(named)
    // The digest has to be usable as the `target_sha256` carried on the wire.
    expect(configurationDigest.safeParse(named).success).toBe(true)
  })

  it('never lets a target hash stand in for another config-v1 proof', async () => {
    const body = canonicalize(ConfigurationTarget.parse(kobraTarget))
    const targetDigest = await configurationTargetHash(kobraTarget)
    for (const domain of [
      CONFIGURATION_DOMAINS.receipt,
      CONFIGURATION_DOMAINS.receiptHash,
      CONFIGURATION_DOMAINS.bindingHash,
      CONFIGURATION_DOMAINS.capability,
    ])
      expect(await configurationHash(domain, body)).not.toBe(targetDigest)
  })

  it('strips the client certificate without touching the rest of the target', async () => {
    const target = {
      ...kobraTarget,
      device_id: 'kobra-x-0001',
      client_certificate: {
        kind: 'inline',
        format: 'pem',
        certificate_pem: 'CERT',
        key_pem: 'KEY',
      },
    } as const
    const safe = withoutKobraClientCertificate(target)
    expect('client_certificate' in safe).toBe(false)
    expect(safe).toMatchObject({
      backend: 'kobra-x',
      device_id: 'kobra-x-0001',
      endpoint: kobraTarget.endpoint,
    })
    expect('client_certificate' in target).toBe(true)
    expect(ConfigurationTarget.safeParse(safe).success).toBe(true)
    // Redaction must not re-point the operation: the credentialed target keeps
    // its own identity.
    expect(await configurationTargetHash(safe)).not.toBe(
      await configurationTargetHash(target),
    )
  })
})

describe('configuration target refusals', () => {
  it('refuses any target that does not name one printer explicitly', () => {
    expect(ConfigurationTarget.safeParse({}).success).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        v: 1,
        protocol: CONFIGURATION_PROTOCOL,
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...kobraTarget,
        backend: 'printer',
      }).success,
    ).toBe(false)
    // Each backend carries its own endpoint; none is defaulted.
    expect(
      ConfigurationTarget.safeParse({
        ...kobraTarget,
        endpoint: undefined,
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        v: 1,
        protocol: CONFIGURATION_PROTOCOL,
        backend: 'creality',
        model: { family: 'creality-native', provisional: true },
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...anycubicTarget,
        modelId: undefined,
      }).success,
    ).toBe(false)
    // No implicit bridge, no foreign field.
    expect(
      ConfigurationTarget.safeParse({
        ...kobraTarget,
        bridge: { kind: 'connector-managed' },
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({ ...kobraTarget, extra: true }).success,
    ).toBe(false)
    // The backend and its model family cannot be mixed.
    expect(
      ConfigurationTarget.safeParse({
        v: 1,
        protocol: CONFIGURATION_PROTOCOL,
        backend: 'bambu',
        model: { family: 'creality-native', provisional: true },
        ipv4: '192.168.1.60',
        serial: '01S00C123456780',
        control: false,
      }).success,
    ).toBe(false)
  })

  it('refuses a bridge selection that names no instance or two', () => {
    const legacy = { ...kobraTarget, backend: 'kobralink-anycubic' } as const
    expect(ConfigurationTarget.safeParse(legacy).success).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...legacy,
        bridge: { kind: 'existing' },
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...legacy,
        bridge: { kind: 'connector-managed', bridge_instance_id: 'bridge-1' },
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...legacy,
        bridge: { kind: 'existing', bridge_instance_id: 'bridge-1' },
      }).success,
    ).toBe(true)
  })

  it('refuses a target that mixes two credential methods', () => {
    expect(ConfigurationTarget.safeParse(moonrakerTarget).success).toBe(true)
    expect(
      ConfigurationTarget.safeParse({
        ...moonrakerTarget,
        username: 'operator',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...moonrakerTarget,
        password: 'secret',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationTarget.safeParse({
        ...moonrakerTarget,
        username: 'operator',
        password: 'secret',
      }).success,
    ).toBe(true)
    expect(
      ConfigurationTarget.safeParse({
        ...moonrakerTarget,
        api_key: 'aabbcc',
        username: 'operator',
        password: 'secret',
      }).success,
    ).toBe(false)

    expect(ConfigurationTarget.safeParse(spoolmanTarget).success).toBe(true)
    expect(
      ConfigurationTarget.safeParse({
        ...spoolmanTarget,
        token: 'bearer-token',
      }).success,
    ).toBe(true)
    expect(
      ConfigurationTarget.safeParse({
        ...spoolmanTarget,
        token: 'bearer-token',
        username: 'operator',
        password: 'secret',
      }).success,
    ).toBe(false)
  })

  it('refuses client certificate material that mixes or misses a format', () => {
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pem',
        certificate_pem: 'CERT',
        key_pem: 'KEY',
      }).success,
    ).toBe(true)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pem',
        certificate_pem: 'CERT',
      }).success,
    ).toBe(false)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pem',
        certificate_pem: 'CERT',
        key_pem: 'KEY',
        pkcs12_base64: 'UEsDBA',
      }).success,
    ).toBe(false)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pkcs12',
        pkcs12_base64: 'UEsDBA',
      }).success,
    ).toBe(true)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pkcs12',
      }).success,
    ).toBe(false)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'inline',
        format: 'pkcs12',
        pkcs12_base64: 'UEsDBA',
        certificate_pem: 'CERT',
      }).success,
    ).toBe(false)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'install-path',
        path: '/etc/kobra/client.p12',
      }).success,
    ).toBe(true)
    expect(
      KobraClientCertificateInput.safeParse({
        kind: 'install-path',
        path: '',
      }).success,
    ).toBe(false)
  })

  it('refuses an origin that could hide credentials, a path or a query', () => {
    expect(
      ConfigurationMoonrakerOrigin.safeParse('https://printer.local/').success,
    ).toBe(true)
    expect(
      ConfigurationMoonrakerOrigin.safeParse('http://printer.local:7125/')
        .success,
    ).toBe(true)
    for (const origin of [
      'https://operator:secret@printer.local/',
      'https://printer.local/klipper',
      'https://printer.local/?token=1',
      'https://printer.local/#anchor',
      'ftp://printer.local/',
    ])
      expect(
        ConfigurationMoonrakerOrigin.safeParse(origin).success,
        origin,
      ).toBe(false)
    // The operator's origin is kept verbatim: a silent rewrite would change
    // the identity of the printer without anybody asking.
    expect(ConfigurationMoonrakerOrigin.parse('https://printer.local')).toBe(
      'https://printer.local',
    )
  })

  it('carries LAN addresses as data but refuses a non-canonical or non-unicast IPv4', () => {
    for (const address of [
      '192.168.1.50',
      '10.0.0.1',
      '127.0.0.1',
      '169.254.1.1',
    ])
      expect(ConfigurationIpv4.safeParse(address).success, address).toBe(true)
    for (const address of [
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '192.168.001.050',
      '192.168.1',
      '192.168.1.1.1',
      '192.168.1.256',
      'printer.local',
      '192.168.1.50 ',
    ])
      expect(ConfigurationIpv4.safeParse(address).success, address).toBe(false)
  })
})

describe('configuration observation honesty', () => {
  it('never lets an observation claim more than the wire can prove', () => {
    const observed = {
      device_id: 'kobra-x-0001',
      model: null,
      firmware: { status: 'unknown' },
      support: 'unqualified',
    } as const
    expect(ConfigurationObservedDevice.safeParse(observed).success).toBe(true)
    expect(
      ConfigurationObservedDevice.safeParse({
        ...observed,
        support: 'qualified',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationObservedDevice.safeParse({
        ...observed,
        device_id: 'kobra x 0001',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationObservedDevice.safeParse({
        ...observed,
        firmware: { status: 'observed', version: '1.2.3' },
      }).success,
    ).toBe(true)
  })

  it('requires the immutable target to pin the device and the bridge', async () => {
    const target_sha256 = await configurationTargetHash(kobraTarget)
    expect(
      ConfigurationImmutableTarget.safeParse({
        target_sha256,
        device_id: 'kobra-x-0001',
        bridge_instance_id: 'bridge-1',
      }).success,
    ).toBe(true)
    expect(
      ConfigurationImmutableTarget.safeParse({
        target_sha256,
        device_id: 'kobra-x-0001',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationImmutableTarget.safeParse({
        target_sha256,
        bridge_instance_id: 'bridge-1',
      }).success,
    ).toBe(false)
    expect(
      ConfigurationImmutableTarget.safeParse({
        target_sha256: 'not-a-digest',
        device_id: 'kobra-x-0001',
        bridge_instance_id: 'bridge-1',
      }).success,
    ).toBe(false)
  })
})
