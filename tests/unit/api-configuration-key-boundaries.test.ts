import { chmod, link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfigurationIssuerKey } from '../../apps/farm/server/utils/configuration/issuer-key.ts'

type Expected = Parameters<typeof loadConfigurationIssuerKey>[1]

const INVALID_FILE = 'Invalid private configuration issuer file'
const METADATA_MISMATCH = 'Configuration issuer metadata mismatch'
const INVALID_ENCODING = 'Invalid configuration issuer encoding'
const KEY_MISMATCH = 'Configuration issuer key mismatch'

// Every key is generated per test and lives only in task-owned temp storage.
async function syntheticPair() {
  const pair = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const encode = async (format: 'pkcs8' | 'spki', key: CryptoKey) =>
    Buffer.from(await crypto.subtle.exportKey(format, key)).toString(
      'base64url',
    )
  return {
    privateKeyPkcs8: await encode('pkcs8', pair.privateKey),
    publicKeySpki: await encode('spki', pair.publicKey),
  }
}

let directory: string
let path: string
let privateKeyPkcs8: string
let expected: Expected
let file: Record<string, unknown>

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'configuration-issuer-test-'))
  path = join(directory, 'issuer.json')
  const pair = await syntheticPair()
  privateKeyPkcs8 = pair.privateKeyPkcs8
  expected = {
    issuer: 'test:configuration',
    kid: 'test-kid',
    publicKeySpki: pair.publicKeySpki,
  }
  file = {
    version: 1,
    issuer: expected.issuer,
    kid: expected.kid,
    privateKeyPkcs8,
  }
  await provision(JSON.stringify(file))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

async function provision(content: string | Uint8Array) {
  await writeFile(path, content, { mode: 0o600 })
}

/** Returns the refusal after proving it carries no private key material. */
async function refusal(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(
    () => {
      throw new Error('expected a refusal')
    },
    (reason: unknown) => reason as Error,
  )
  const exposed =
    inspect(error, { depth: Infinity, showHidden: true }) +
    JSON.stringify(error)
  // The leading characters are the public PKCS#8 header; the tail is the seed.
  expect(exposed).not.toContain(privateKeyPkcs8.slice(22, 34))
  expect(exposed).not.toContain(privateKeyPkcs8.slice(-12))
  return error
}

describe('loadConfigurationIssuerKey', () => {
  it('returns a frozen, non-extractable, single-purpose key pair', async () => {
    const keys = await loadConfigurationIssuerKey(path, expected)

    expect(Object.isFrozen(keys)).toBe(true)
    expect(keys.signingKey.extractable).toBe(false)
    expect(keys.signingKey.usages).toEqual(['sign'])
    expect(keys.verificationKey.usages).toEqual(['verify'])
    await expect(
      crypto.subtle.exportKey('pkcs8', keys.signingKey),
    ).rejects.toThrow()
    const payload = new TextEncoder().encode('synthetic')
    const signature = await crypto.subtle.sign(
      'Ed25519',
      keys.signingKey,
      payload,
    )
    expect(
      await crypto.subtle.verify(
        'Ed25519',
        keys.verificationKey,
        signature,
        payload,
      ),
    ).toBe(true)
  })

  it.each([
    ['issuer', { issuer: 'test:other' }],
    ['kid', { kid: 'other-kid' }],
  ])('refuses a file whose %s differs from the pin', async (_, change) => {
    const error = await refusal(
      loadConfigurationIssuerKey(path, { ...expected, ...change }),
    )
    expect(error.message).toBe(METADATA_MISMATCH)
  })

  it('refuses a private key that does not match the public pin', async () => {
    const other = await syntheticPair()
    const error = await refusal(
      loadConfigurationIssuerKey(path, {
        ...expected,
        publicKeySpki: other.publicKeySpki,
      }),
    )
    expect(error.message).toBe(KEY_MISMATCH)
  })

  it('refuses a non-canonical alias of the correct public pin', async () => {
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    // The last of 59 characters carries two unused bits.
    const last = alphabet.indexOf(expected.publicKeySpki.at(-1)!)
    const alias = expected.publicKeySpki.slice(0, -1) + alphabet[last | 1]
    expect(alias).not.toBe(expected.publicKeySpki)
    expect(Buffer.from(alias, 'base64url')).toEqual(
      Buffer.from(expected.publicKeySpki, 'base64url'),
    )

    const error = await refusal(
      loadConfigurationIssuerKey(path, { ...expected, publicKeySpki: alias }),
    )
    expect(error.message).toBe(INVALID_ENCODING)
  })

  it.each([
    ['an issuer with a space', { issuer: 'test configuration' }],
    ['a kid with a slash', { kid: 'test/kid' }],
    ['a truncated public pin', { publicKeySpki: 'A'.repeat(58) }],
    ['an extra field', { privateKeyPkcs8: 'caller-supplied' }],
  ])('refuses expected metadata with %s before any read', async (_, change) => {
    const error = await refusal(
      loadConfigurationIssuerKey(join(directory, 'absent'), {
        ...expected,
        ...change,
      }),
    )
    // A schema refusal, not ENOENT: the absent path was never touched.
    expect(error.name).toBe('ZodError')
  })

  it.each([
    ['relative', 'issuer.json'],
    ['NUL-bearing', '/synthetic\0issuer.json'],
    ['overlong', '/' + 'a'.repeat(2048)],
  ])('refuses a %s path', async (_, candidate) => {
    const error = await refusal(loadConfigurationIssuerKey(candidate, expected))
    expect(error.message).toBe('Invalid configuration issuer path')
  })

  it.each([
    ['another version', () => JSON.stringify({ ...file, version: 2 })],
    ['an extra field', () => JSON.stringify({ ...file, extra: 'value' })],
    ['a missing kid', () => JSON.stringify({ ...file, kid: undefined })],
    [
      'a short private key',
      () =>
        JSON.stringify({
          ...file,
          privateKeyPkcs8: privateKeyPkcs8.slice(0, -1),
        }),
    ],
    [
      'a duplicated private key member',
      () =>
        JSON.stringify(file).slice(0, -1) +
        `,"privateKeyPkcs8":"${privateKeyPkcs8}"}`,
    ],
    ['truncated JSON', () => JSON.stringify(file).slice(0, -1)],
    ['invalid UTF-8', () => new Uint8Array([0xff, 0xff])],
  ])('refuses a file with %s without echoing it', async (_, content) => {
    await provision(content())
    await refusal(loadConfigurationIssuerKey(path, expected))
  })

  it('refuses well-shaped bytes that are not an Ed25519 key', async () => {
    await provision(
      JSON.stringify({ ...file, privateKeyPkcs8: 'A'.repeat(64) }),
    )
    await refusal(loadConfigurationIssuerKey(path, expected))
  })

  it('accepts 4096 bytes and refuses 4097', async () => {
    const json = JSON.stringify(file)

    await provision(json.padEnd(4096, ' '))
    await expect(
      loadConfigurationIssuerKey(path, expected),
    ).resolves.toBeDefined()

    await provision(json.padEnd(4097, ' '))
    const error = await refusal(loadConfigurationIssuerKey(path, expected))
    expect(error.message).toBe(INVALID_FILE)
  })

  it.each([0o640, 0o604, 0o620])('refuses file mode %i', async (mode) => {
    await chmod(path, mode)
    const error = await refusal(loadConfigurationIssuerKey(path, expected))
    expect(error.message).toBe(INVALID_FILE)
  })

  it('refuses symbolic links, hard links and directories', async () => {
    const symbolic = join(directory, 'symbolic')
    await symlink(path, symbolic)
    expect(
      (await refusal(loadConfigurationIssuerKey(symbolic, expected))).message,
    ).toBe(INVALID_FILE)
    expect(
      (await refusal(loadConfigurationIssuerKey(directory, expected))).message,
    ).toBe(INVALID_FILE)

    await link(path, join(directory, 'hard'))
    expect(
      (await refusal(loadConfigurationIssuerKey(path, expected))).message,
    ).toBe(INVALID_FILE)
  })

  it('refuses a file owned by another user', async () => {
    const uid = process.getuid!()
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
    const error = await refusal(loadConfigurationIssuerKey(path, expected))
    expect(error.message).toBe(INVALID_FILE)
  })

  it.each([
    ['success', true],
    ['a public pin mismatch', false],
  ])('wipes the private key bytes after %s', async (_, matches) => {
    const other = await syntheticPair()
    const importKey = vi.spyOn(crypto.subtle, 'importKey')

    const loading = loadConfigurationIssuerKey(path, {
      ...expected,
      publicKeySpki: matches ? expected.publicKeySpki : other.publicKeySpki,
    })
    if (matches) await loading
    else await refusal(loading)

    const call = importKey.mock.calls.find(([format]) => format === 'pkcs8')
    expect(call?.[1]).toEqual(new Uint8Array(48))
  })
})
