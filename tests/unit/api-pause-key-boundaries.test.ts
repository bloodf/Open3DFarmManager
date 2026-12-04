import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { loadPauseIssuerKey } from '../../apps/farm/server/utils/pause-authority/issuer-key.ts'

// Every key here is generated per test and written only to an owned temp directory.
let directory: string
let path: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pause-key-boundaries-'))
  path = join(directory, 'issuer.json')
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function keyPair(algorithm: 'Ed25519' | 'X25519' = 'Ed25519') {
  const pair = (await crypto.subtle.generateKey(
    algorithm,
    true,
    algorithm === 'Ed25519' ? ['sign', 'verify'] : ['deriveBits'],
  )) as CryptoKeyPair
  const encode = async (format: 'pkcs8' | 'spki', key: CryptoKey) =>
    Buffer.from(await crypto.subtle.exportKey(format, key)).toString(
      'base64url',
    )
  return {
    privateKeyPkcs8: await encode('pkcs8', pair.privateKey),
    publicKeySpki: await encode('spki', pair.publicKey),
  }
}

async function provision(algorithm?: 'Ed25519' | 'X25519') {
  const { privateKeyPkcs8, publicKeySpki } = await keyPair(algorithm)
  const file = {
    version: 1,
    issuer: 'test:issuer',
    kid: 'test-kid',
    privateKeyPkcs8,
  }
  await writeFile(path, JSON.stringify(file), { mode: 0o600 })
  return {
    file,
    expected: { issuer: file.issuer, kid: file.kid, publicKeySpki },
  }
}

describe('pause issuer key boundaries', () => {
  it('refuses an issuer that differs from the configured one even when the key pair matches', async () => {
    const { file, expected } = await provision()

    await expect(
      loadPauseIssuerKey(path, { ...expected, issuer: 'test:other' }),
    ).rejects.toThrow('Pause issuer metadata mismatch')

    await writeFile(path, JSON.stringify({ ...file, issuer: 'test:other' }))
    await expect(loadPauseIssuerKey(path, expected)).rejects.toThrow(
      'Pause issuer metadata mismatch',
    )
  })

  it('refuses a non-canonical spelling of the correct public pin', async () => {
    const { expected } = await provision()
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const alias =
      expected.publicKeySpki.slice(0, -1) +
      alphabet[alphabet.indexOf(expected.publicKeySpki.at(-1)!) + 1]
    expect(Buffer.from(alias, 'base64url')).toEqual(
      Buffer.from(expected.publicKeySpki, 'base64url'),
    )

    await expect(
      loadPauseIssuerKey(path, { ...expected, publicKeySpki: alias }),
    ).rejects.toThrow('Invalid pause issuer encoding')
  })

  it('refuses malformed expected metadata before looking for the key file', async () => {
    const { expected } = await provision()
    const absent = join(directory, 'absent.json')

    for (const malformed of [
      { ...expected, issuer: 'test issuer' },
      { ...expected, kid: 'test/kid' },
      { ...expected, publicKeySpki: `${expected.publicKeySpki}=` },
      { ...expected, publicKeySpki: expected.publicKeySpki.slice(0, -1) },
      { ...expected, privateKeyPkcs8: 'caller' },
    ])
      await expect(loadPauseIssuerKey(absent, malformed)).rejects.toMatchObject(
        {
          name: 'ZodError',
        },
      )
  })

  it('refuses a repeated member instead of letting the last value win', async () => {
    const { file, expected } = await provision()
    await writeFile(
      path,
      JSON.stringify(file).replace('"kid":', '"kid":"other-kid","kid":'),
    )

    await expect(loadPauseIssuerKey(path, expected)).rejects.toMatchObject({
      code: 'duplicate-key',
    })
  })

  it('refuses an unknown file version carrying an otherwise valid key', async () => {
    const { file, expected } = await provision()
    await writeFile(path, JSON.stringify({ ...file, version: 2 }))

    await expect(loadPauseIssuerKey(path, expected)).rejects.toMatchObject({
      name: 'ZodError',
    })
  })

  it('refuses a key pair of another algorithm with the same encoded lengths', async () => {
    const { expected } = await provision('X25519')

    // A load that reached signing would report a mismatch; import must refuse first.
    await expect(loadPauseIssuerKey(path, expected)).rejects.toMatchObject({
      name: 'DataError',
    })
  })

  it('accepts a key file of exactly 4096 bytes', async () => {
    const { file, expected } = await provision()
    await writeFile(path, JSON.stringify(file).padEnd(4096, ' '))

    const keys = await loadPauseIssuerKey(path, expected)

    expect(keys.signingKey.usages).toEqual(['sign'])
    expect(keys.verificationKey.usages).toEqual(['verify'])
  })
})
