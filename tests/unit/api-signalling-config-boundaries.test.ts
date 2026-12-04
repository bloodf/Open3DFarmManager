import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { parseSignallingRuntimeConfig } from '../../apps/farm/server/services/signalling-runtime-config.ts'

const SECRET = 'synthetic-password-marker'
const readerUrl = `postgres://reader:${SECRET}@db.example/fixture`
const proofUrl = `postgres://proof:${SECRET}@db.example/fixture`
const config = {
  enabled: true,
  origin: 'https://farm.example',
  issuer: 'independent-signalling-fixture',
  audience: 'fixture',
  readerDatabaseUrl: readerUrl,
  proofDatabaseUrl: proofUrl,
  publicKeyRegistryPath: '/synthetic/signalling-public-keys.json',
  tokenTtlSeconds: 60,
  proofTtlMs: 8000,
}
const pools = ['readerDatabaseUrl', 'proofDatabaseUrl'] as const

function refusal(input: unknown): unknown {
  try {
    parseSignallingRuntimeConfig(input)
  } catch (error) {
    return error
  }
  throw new Error('Expected the configuration to be refused')
}
/** Everything a logger could print, including non-message error properties. */
const printed = (error: unknown) => inspect(error, { depth: Infinity })

describe('signalling runtime configuration refusals', () => {
  it.each([
    ['out-of-range port', `postgres://role:${SECRET}@db.example:65536/fixture`],
    ['unterminated IPv6 host', `postgres://role:${SECRET}@[::1/fixture`],
    ['space in host', `postgres://role:${SECRET}@db example/fixture`],
  ])('never echoes a database URL with an %s', (_, malformed) => {
    for (const pool of pools) {
      const error = refusal({ ...config, [pool]: malformed })
      expect(printed(error)).toContain(pool)
      expect(printed(error)).not.toContain(SECRET)
    }
  })

  it('refuses each missing value without printing a database password', () => {
    for (const key of Object.keys(config)) {
      // An absent opt-in means disabled, not an incomplete enabled config.
      if (key === 'enabled') continue
      const error = refusal({ ...config, [key]: undefined })
      expect(printed(error)).toContain(key)
      expect(printed(error)).not.toContain(SECRET)
    }
  })

  // The Postgres client lets these query parameters replace the URL endpoint.
  it.each([
    'host=other.example',
    'port=6543',
    'database=other',
    'database=',
    'host=db.example&host=other.example',
  ])('refuses one pool redirected by ?%s', (query) => {
    for (const pool of pools) {
      const error = refusal({ ...config, [pool]: `${config[pool]}?${query}` })
      expect(printed(error)).toContain('same dedicated database endpoint')
      expect(printed(error)).not.toContain(SECRET)
    }
  })

  it.each([
    ['the same redirect on both pools', 'host=other.example', true],
    ['a redundant override on one pool', 'port=5432&database=fixture', false],
    ['an empty host override', 'host=', false],
    ['a non-endpoint option', 'sslmode=require', false],
  ])('keeps accepting %s', (_, query, both) => {
    const input = {
      ...config,
      readerDatabaseUrl: `${readerUrl}?${query}`,
      proofDatabaseUrl: both ? `${proofUrl}?${query}` : proofUrl,
    }
    expect(parseSignallingRuntimeConfig(input)).toEqual(input)
  })

  it('does not let matching overrides hide different URL endpoints', () => {
    const error = refusal({
      ...config,
      readerDatabaseUrl: `${readerUrl}?host=shared.example`,
      proofDatabaseUrl: `postgres://proof:${SECRET}@elsewhere.example/fixture?host=shared.example`,
    })
    expect(printed(error)).toContain('same dedicated database endpoint')
  })
})
