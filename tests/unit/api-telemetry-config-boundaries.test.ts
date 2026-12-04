import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createTelemetryRuntimeLifecycle } from '../../apps/farm/server/services/telemetry-runtime-bootstrap.ts'
import { parseTelemetryRuntimeConfig } from '../../apps/farm/server/services/telemetry-runtime-config.ts'

const pool = vi.hoisted(() => ({
  open: vi.fn(),
  end: vi.fn(async () => {}),
}))
// No driver, socket or database: only records whether a pool was requested.
vi.mock('postgres', () => ({
  default: (...args: unknown[]) => {
    pool.open(...args)
    return { end: pool.end }
  },
}))

const valid = {
  enabled: true,
  databaseUrl: 'postgres://fixture:synthetic@db.invalid/fixture',
  origin: 'https://farm.example',
  issuer: 'https://farm.example',
  audience: 'open3dfarmmanager:connector',
  publicKeyRegistryPath: '/synthetic/keys.json',
  tokenTtlSeconds: 300,
  proofTtlMs: 30000,
  bodyTimeoutMs: 5000,
}
const kindOf = (change: Record<string, unknown>) =>
  parseTelemetryRuntimeConfig({ ...valid, ...change }).kind

describe('telemetry runtime config boundaries', () => {
  test('only the boolean true activates; anything else is disabled', () => {
    for (const enabled of [undefined, null, false, 0, 1, '', 'true', 'false'])
      expect(
        parseTelemetryRuntimeConfig({ ...valid, enabled }),
        String(enabled),
      ).toStrictEqual({ kind: 'disabled' })
    for (const input of [undefined, null, true, 0, '', 'enabled', []])
      expect(parseTelemetryRuntimeConfig(input)).toStrictEqual({
        kind: 'disabled',
      })
  })

  test('digit strings become numbers at the inclusive limits', () => {
    for (const [tokenTtlSeconds, proofTtlMs, bodyTimeoutMs] of [
      [1, 1, 1],
      [3600, 60000, 60000],
    ])
      expect(
        parseTelemetryRuntimeConfig({
          ...valid,
          tokenTtlSeconds: String(tokenTtlSeconds),
          proofTtlMs: String(proofTtlMs),
          bodyTimeoutMs: String(bodyTimeoutMs),
        }),
      ).toStrictEqual({
        kind: 'enabled',
        config: { ...valid, tokenTtlSeconds, proofTtlMs, bodyTimeoutMs },
      })
  })

  test.each([
    ['tokenTtlSeconds', 3600],
    ['proofTtlMs', 60000],
    ['bodyTimeoutMs', 60000],
  ])('%s refuses malformed and out-of-range values', (field, max) => {
    for (const value of [
      '',
      ' 5',
      '5 ',
      '+5',
      '-5',
      '1.5',
      '1e2',
      '0x10',
      '5s',
      '0',
      String(max + 1),
      '9'.repeat(400),
      0,
      -1,
      1.5,
      max + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      true,
      null,
    ])
      expect(kindOf({ [field]: value }), String(value)).toBe('invalid')
  })

  test('database URL must name a postgres host, credentials and database', () => {
    expect(kindOf({ databaseUrl: 'postgresql://u:p@db.invalid/farm' })).toBe(
      'enabled',
    )
    for (const databaseUrl of [
      '',
      'not a url',
      'mysql://u:p@db.invalid/farm',
      'https://u:p@db.invalid/farm',
      'postgres://:p@db.invalid/farm',
      'postgres:///farm',
      'postgres://u:p@db.invalid',
      'postgres://u:p@db.invalid/',
      'postgres://u:p@db.invalid/farm#fragment',
      'postgres://u:p@db.invalid/' + 'a'.repeat(2048),
    ])
      expect(kindOf({ databaseUrl }), databaseUrl).toBe('invalid')
  })

  test('trust fields are explicit, bounded and HTTPS even on loopback', () => {
    // The shared proof origin allows loopback HTTP; telemetry must not.
    for (const origin of [
      '',
      'http://localhost',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'https://farm.example/',
      'https://farm.example/app',
      'https://user:synthetic@farm.example',
    ])
      expect(kindOf({ origin }), origin).toBe('invalid')
    for (const field of ['issuer', 'audience']) {
      expect(kindOf({ [field]: 'a'.repeat(256) })).toBe('enabled')
      for (const value of ['', 'a'.repeat(257), 7, null])
        expect(kindOf({ [field]: value }), field).toBe('invalid')
    }
    for (const publicKeyRegistryPath of [
      '',
      './keys.json',
      '~/keys.json',
      '/' + 'a'.repeat(2048),
    ])
      expect(kindOf({ publicKeyRegistryPath })).toBe('invalid')
  })
})

describe('refusal happens before telemetry bootstrap', () => {
  beforeEach(() => {
    pool.open.mockClear()
    pool.end.mockClear()
  })
  const dependencies = () => ({
    activate: vi.fn(async () => {}),
    onFailure: vi.fn(),
  })

  test.each([
    ['disabled', { ...valid, enabled: 'true' }],
    ['invalid', { ...valid, origin: 'http://localhost' }],
    ['invalid', { ...valid, proofTtlMs: '' }],
    ['invalid', { ...valid, publicKeyRegistryPath: 'synthetic-secret-path' }],
    ['invalid', { ...valid, unknownSetting: 'synthetic-secret-value' }],
  ] as const)(
    'config refused as %s opens no pool and echoes no input',
    async (kind, input) => {
      // The whole result is the kind: no values, issues or error text.
      expect(parseTelemetryRuntimeConfig(input)).toStrictEqual({ kind })
      const deps = dependencies()
      const lifecycle = createTelemetryRuntimeLifecycle(deps)
      try {
        // Resolves at once: a refused config must not enter the retry loop.
        expect(await lifecycle.startUntilAvailable(input)).toBe(kind)
      } finally {
        await lifecycle.close()
      }
      expect(pool.open).not.toHaveBeenCalled()
      expect(deps.activate).not.toHaveBeenCalled()
      expect(deps.onFailure).not.toHaveBeenCalled()
    },
  )

  test('an accepted config is the only path that opens a pool', async () => {
    const deps = dependencies()
    // The injected activation installs no handler.
    const lifecycle = createTelemetryRuntimeLifecycle(deps)
    try {
      expect(await lifecycle.start(valid)).toBe('enabled')
    } finally {
      await lifecycle.close()
    }
    expect(pool.open).toHaveBeenCalledTimes(1)
    expect(deps.activate).toHaveBeenCalledTimes(1)
    expect(pool.end).toHaveBeenCalledTimes(1)
  })
})
