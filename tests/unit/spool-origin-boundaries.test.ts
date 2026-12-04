// Boundaries of the Spoolman-compatible origin guard (issues #576 and #668).
// Pure unit tests of the exported rule: no server, database or browser.
import { describe, expect, it } from 'vitest'
import {
  isTrustedOrigin,
  UNTRUSTED_ORIGIN_MESSAGE,
} from '../../apps/farm/server/utils/spool-library/origin-guard.ts'

const host = 'farm.example.invalid'

describe('requests without an Origin (non-browser clients)', () => {
  it.each([undefined, null, '', '   '])('trusts Origin %j', (origin) => {
    expect(isTrustedOrigin(origin, host)).toBe(true)
    expect(isTrustedOrigin(origin, null, null)).toBe(true)
  })
})

describe('same host and port', () => {
  it.each([
    ['http://farm.example.invalid', host],
    ['https://farm.example.invalid', host],
    ['https://farm.example.invalid/', host],
    ['https://farm.example.invalid///', host],
    ['  HTTPS://Farm.Example.INVALID  ', ' FARM.example.invalid '],
    ['http://farm.example.invalid:80', host],
    ['https://farm.example.invalid:443', host],
    ['http://farm.example.invalid', `${host}:80`],
    ['https://farm.example.invalid', `${host}:443`],
    // As upstream, `:80` and `:443` are dropped from Host whatever the scheme.
    ['http://farm.example.invalid', `${host}:443`],
    ['https://farm.example.invalid', `${host}:80`],
    ['http://farm.example.invalid:7912', `${host}:7912`],
    ['http://[::1]:7912', '[::1]:7912'],
  ])('trusts Origin %j for Host %j', (origin, requestHost) => {
    expect(isTrustedOrigin(origin, requestHost)).toBe(true)
  })

  it.each([
    ['http://farm.example.invalid:443', host],
    ['https://farm.example.invalid:80', host],
    ['http://farm.example.invalid:7912', host],
    ['http://farm.example.invalid', `${host}:7912`],
    ['http://farm.example.invalid:7913', `${host}:7912`],
    ['http://farm.example.invalid:8080', `${host}:80`],
    ['http://evil.example.invalid', host],
    ['http://sub.farm.example.invalid', host],
    ['http://farm.example.invalid.evil.invalid', host],
    ['http://farm.example.invalid.', host],
    ['http://farm.example.invalid@evil.invalid', host],
    ['http://evil.invalid@farm.example.invalid', host],
    ['http://evil.invalid/farm.example.invalid', host],
    ['http://evil.invalid?farm.example.invalid', host],
    ['http://evil.invalid#farm.example.invalid', host],
  ])('refuses Origin %j for Host %j', (origin, requestHost) => {
    expect(isTrustedOrigin(origin, requestHost)).toBe(false)
  })
})

describe('X-Forwarded-Host', () => {
  const origin = 'https://public.example.invalid'
  const internal = 'farm.internal:3000'

  it.each([
    'public.example.invalid',
    'public.example.invalid:443',
    ' Public.Example.Invalid , proxy.internal',
  ])('trusts the first entry of %j', (forwarded) => {
    expect(isTrustedOrigin(origin, internal, forwarded)).toBe(true)
  })

  it.each([
    'proxy.internal, public.example.invalid',
    ', public.example.invalid',
    'other.example.invalid',
    '',
  ])('does not trust the origin through %j', (forwarded) => {
    expect(isTrustedOrigin(origin, internal, forwarded)).toBe(false)
  })

  it('keeps trusting the request Host when a proxy names another host', () => {
    expect(
      isTrustedOrigin(`http://${internal}`, internal, 'public.example.invalid'),
    ).toBe(true)
  })
})

describe('malformed origins', () => {
  it.each([
    'null',
    'NULL',
    ' null ',
    'null/',
    'not a url',
    host,
    `//${host}`,
    `http:${host}`,
    `http:/${host}`,
    `http:///${host}`,
    'http://',
    'http:////',
    '://',
    '/',
  ])('refuses Origin %j', (origin) => {
    expect(isTrustedOrigin(origin, host, host)).toBe(false)
  })

  it('never matches an empty authority against a missing host', () => {
    for (const missing of [undefined, null, '', ' ']) {
      expect(isTrustedOrigin('http://', missing, missing)).toBe(false)
      expect(isTrustedOrigin(`http://${host}`, missing, missing)).toBe(false)
    }
  })

  // The guard runs before authentication, so its cost must stay linear. The
  // input is far above any header limit to keep the bound clear of machine load.
  it('refuses a long run of slashes without backtracking', () => {
    const origin = `${'/'.repeat(100_000)}x`
    const started = performance.now()
    expect(isTrustedOrigin(origin, host)).toBe(false)
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})

it('keeps the upstream refusal message', () => {
  expect(UNTRUSTED_ORIGIN_MESSAGE).toBe(
    'Request refused: it came from an origin this Spoolman instance does not trust. Set SPOOLMAN_CORS_ORIGIN if this origin should be allowed.',
  )
})
