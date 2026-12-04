import { describe, expect, it } from 'vitest'
import {
  sanitizeUnhandledErrorPath,
  splitLegacyPath,
} from '../../apps/farm/server/utils/spool-library/legacy-path.ts'

// Synthetic, never issued: the shape is all the path splitter looks at.
const ID = '0123456789abcdef0123456789abcdef'
const SECRET = 'Ab_-'.repeat(10) + 'xyz'
const TOKEN = `sl1.${ID}.${SECRET}`
const MOUNT = `/spoolman/${TOKEN}`

const split = (rest: string) => splitLegacyPath(`${MOUNT}${rest}`)
const refused = { ok: false }

describe('splitLegacyPath mount boundaries', () => {
  it('splits the credential from the API path', () => {
    expect(split('/api/v1/spool/1')).toEqual({
      ok: true,
      token: TOKEN,
      parsed: {
        credentialId: '01234567-89ab-cdef-0123-456789abcdef',
        secret: SECRET,
      },
      apiPath: '/api/v1/spool/1',
    })
    for (const rest of ['', '/'])
      expect(split(rest)).toMatchObject({ ok: true, apiPath: '/' })
  })

  it('refuses anything that is not exactly under the mount', () => {
    for (const path of [
      '',
      '/',
      '/spoolman',
      '/spoolman/',
      `/spoolman${TOKEN}`,
      `/spoolmanx/${TOKEN}/api/v1/info`,
      `/Spoolman/${TOKEN}/api/v1/info`,
      `//spoolman/${TOKEN}/api/v1/info`,
      `/spoolman//${TOKEN}/api/v1/info`,
      `/prefix/spoolman/${TOKEN}/api/v1/info`,
      `spoolman/${TOKEN}/api/v1/info`,
      '/spoolman/api/v1/info',
    ])
      expect(splitLegacyPath(path), path).toEqual(refused)
    expect(splitLegacyPath(undefined as unknown as string)).toEqual(refused)
  })

  it('bounds the request path to 512 characters', () => {
    const rest = `/${'a'.repeat(512 - MOUNT.length - 1)}`
    expect(split(rest).ok).toBe(true)
    expect(split(`${rest}a`)).toEqual(refused)
  })
})

describe('splitLegacyPath credential handling', () => {
  it('never percent-decodes the token', () => {
    for (const token of [
      TOKEN.replace('s', '%73'),
      TOKEN.replace('.', '%2e'),
      TOKEN.replace('a', '%61'),
      `${TOKEN}%00`,
      `${TOKEN}%2Fapi`,
      `${TOKEN}\n`,
      `${TOKEN}x`,
      TOKEN.slice(0, -1),
    ])
      expect(
        splitLegacyPath(`/spoolman/${token}/api/v1/info`),
        JSON.stringify(token),
      ).toEqual(refused)
  })

  it('does not echo the credential in a refusal', () => {
    const result = split('/api/v1/%2e%2e')
    expect(result).toEqual(refused)
    expect(JSON.stringify(result)).not.toContain(SECRET)
  })
})

describe('splitLegacyPath API path decoding', () => {
  it('decodes exactly once', () => {
    for (const [raw, decoded] of [
      ['Shelf%20A', 'Shelf A'],
      ['Esta%C3%A7%C3%A3o', 'Estação'],
      ['100%25', '100%'],
      ['%252e%252e', '%2e%2e'],
      ['a%252Fb', 'a%2Fb'],
      ['a%255Cb', 'a%5Cb'],
      ['a%2500', 'a%00'],
    ])
      expect(split(`/api/v1/location/${raw}`), raw).toMatchObject({
        ok: true,
        apiPath: `/api/v1/location/${decoded}`,
      })
  })

  it('refuses encoded dot, slash, backslash and NUL in either case', () => {
    for (const escape of ['%2e', '%2E', '%2f', '%2F', '%5c', '%5C', '%00'])
      expect(split(`/api/v1/location/a${escape}b`), escape).toEqual(refused)
  })

  it('refuses traversal, empty segments and a literal NUL', () => {
    for (const rest of [
      '/..',
      '/api/v1/../info',
      '/api/v1/location/a..b',
      '//api/v1/info',
      '/api//v1/info',
      '/api/v1/location/a\0b',
    ])
      expect(split(rest), JSON.stringify(rest)).toEqual(refused)
  })

  it('refuses malformed percent encoding without throwing', () => {
    for (const bad of [
      '%',
      '%2',
      '%zz',
      '%FF',
      '%C3',
      '%C0%AF',
      '%C0%AE',
      '%ED%A0%80',
    ])
      expect(split(`/api/v1/location/${bad}`), bad).toEqual(refused)
  })
})

describe('sanitizeUnhandledErrorPath', () => {
  it('redacts the credential segment and drops the query', () => {
    expect(
      sanitizeUnhandledErrorPath(`${MOUNT}/api/v1/info?token=${SECRET}`),
    ).toBe('/spoolman/<redacted>/api/v1/info')
    expect(sanitizeUnhandledErrorPath(MOUNT)).toBe('/spoolman/<redacted>')
    // A malformed or encoded credential is just as secret.
    expect(
      sanitizeUnhandledErrorPath(`/spoolman/%73${TOKEN.slice(1)}/api`),
    ).toBe('/spoolman/<redacted>/api')
  })

  it('redacts the credential behind repeated slashes', () => {
    // Refused by the splitter, but still a real token a client can send, for
    // example from a server URL joined with a doubled slash.
    for (const path of [
      `/spoolman//${TOKEN}/api/v1/info`,
      `/spoolman///${TOKEN}`,
      `//spoolman/${TOKEN}/api/v1/info`,
      `//spoolman//${TOKEN}?x=1`,
    ]) {
      const safe = sanitizeUnhandledErrorPath(path)
      expect(safe, 'credential left in a loggable path').not.toContain(SECRET)
      expect(safe).toContain('<redacted>')
    }
  })

  it('leaves other paths alone apart from the query', () => {
    expect(sanitizeUnhandledErrorPath('/api/v1/health?a=1')).toBe(
      '/api/v1/health',
    )
    expect(sanitizeUnhandledErrorPath('/spoolman')).toBe('/spoolman')
    expect(sanitizeUnhandledErrorPath('/spoolmanx/a')).toBe('/spoolmanx/a')
    expect(sanitizeUnhandledErrorPath(undefined)).toBe('')
    expect(sanitizeUnhandledErrorPath(null)).toBe('')
  })
})
