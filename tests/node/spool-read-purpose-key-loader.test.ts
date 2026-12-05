import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmod,
  link,
  mkdtemp,
  open,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXPANDED_INVENTORY_PURPOSE } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  SpoolReadPurposeKeyError,
  loadSpoolReadPurposeKey,
} from '../../apps/farm/server/utils/spool-read-purpose-key-loader.ts'

async function keyPair() {
  const pair = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const spki = new Uint8Array(
    await crypto.subtle.exportKey('spki', pair.publicKey),
  )
  return {
    privateKeyPkcs8: Buffer.from(
      await crypto.subtle.exportKey('pkcs8', pair.privateKey),
    ).toString('base64url'),
    publicKeySpki: Buffer.from(spki).toString('base64url'),
    fingerprint:
      'SHA256:' +
      Buffer.from(await crypto.subtle.digest('SHA-256', spki)).toString(
        'base64url',
      ),
  }
}

async function provision(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'purpose-key-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const keys = await keyPair()
  const path = join(directory, 'purpose.json')
  const file = {
    version: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'test-issuer',
    kid: 'test-kid',
    privateKeyPkcs8: keys.privateKeyPkcs8,
  }
  await writeFile(path, JSON.stringify(file), { mode: 0o600 })
  await chmod(path, 0o600)
  const config = {
    enabled: true,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    path,
    issuer: 'test-issuer',
    keyId: 'test-kid',
    publicKeySpki: keys.publicKeySpki,
    publicFingerprint: keys.fingerprint,
  }
  return { directory, path, file, config, keys }
}

async function rejectsWith(promise: Promise<unknown>, reason: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof SpoolReadPurposeKeyError)
    assert.equal(error.reason, reason)
    return true
  })
}

test('disabled configuration performs no filesystem or crypto work', async (t) => {
  const subtle = crypto.subtle
  const digest = t.mock.method(subtle, 'digest')
  const importKey = t.mock.method(subtle, 'importKey')
  const result = await loadSpoolReadPurposeKey({ enabled: false })
  assert.deepEqual(result, { status: 'disabled' })
  assert.ok(Object.isFrozen(result))
  assert.equal(digest.mock.callCount(), 0)
  assert.equal(importKey.mock.callCount(), 0)
  // Disabled may not carry a path or any other input; unset is not enabled.
  for (const input of [
    { enabled: false, path: '/nonexistent/purpose.json' },
    {},
    undefined,
    { enabled: 'true' },
  ])
    await rejectsWith(loadSpoolReadPurposeKey(input), 'config')
  assert.equal(digest.mock.callCount(), 0)
})

test('enabled loader returns nonextractable purpose-pinned Ed25519 key', async (t) => {
  const f = await provision(t)
  const result = await loadSpoolReadPurposeKey(f.config)
  assert.equal(result.status, 'loaded')
  if (result.status !== 'loaded') return
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.pin))
  assert.equal(result.signingKey.type, 'private')
  assert.equal(result.signingKey.extractable, false)
  assert.equal(result.signingKey.algorithm.name, 'Ed25519')
  assert.deepEqual(result.signingKey.usages, ['sign'])
  assert.equal(result.pin.purpose, EXPANDED_INVENTORY_PURPOSE)
  assert.equal(result.pin.issuer, 'test-issuer')
  assert.equal(result.pin.key_id, 'test-kid')
  assert.equal(result.pin.publicKey.extractable, false)
  assert.equal(result.publicFingerprint, f.keys.fingerprint)
  await assert.rejects(crypto.subtle.exportKey('pkcs8', result.signingKey))
  const data = new Uint8Array([1, 2, 3])
  const signature = await crypto.subtle.sign('Ed25519', result.signingKey, data)
  assert.ok(
    await crypto.subtle.verify(
      'Ed25519',
      result.pin.publicKey,
      signature,
      data,
    ),
  )
})

test('config rejects missing purpose identity, alternate purpose, relative path and inline secrets', async (t) => {
  const f = await provision(t)
  const { path: _path, ...withoutPath } = f.config
  for (const input of [
    withoutPath,
    { ...f.config, purpose: 'expanded-inventory' },
    { ...f.config, purpose: 'command' },
    { ...f.config, path: 'purpose.json' },
    { ...f.config, path: `${f.path}\0` },
    { ...f.config, privateKeyPkcs8: f.keys.privateKeyPkcs8 },
    { ...f.config, publicKeySpki: `${f.keys.publicKeySpki.slice(0, 58)}B` },
  ])
    await rejectsWith(loadSpoolReadPurposeKey(input), 'config')
})

test('identity mismatch: issuer, kid, public key and fingerprint', async (t) => {
  const f = await provision(t)
  const other = await keyPair()
  await rejectsWith(
    loadSpoolReadPurposeKey({ ...f.config, issuer: 'other-issuer' }),
    'identity',
  )
  await rejectsWith(
    loadSpoolReadPurposeKey({ ...f.config, keyId: 'other-kid' }),
    'identity',
  )
  await rejectsWith(
    loadSpoolReadPurposeKey({
      ...f.config,
      publicFingerprint: other.fingerprint,
    }),
    'identity',
  )
  // Consistent pin for a different key: private key cannot match.
  await rejectsWith(
    loadSpoolReadPurposeKey({
      ...f.config,
      publicKeySpki: other.publicKeySpki,
      publicFingerprint: other.fingerprint,
    }),
    'key',
  )
})

test('rejects reuse of a key pinned for another purpose before reading the file', async (t) => {
  const f = await provision(t)
  const other = await keyPair()
  await rejectsWith(
    loadSpoolReadPurposeKey({
      ...f.config,
      path: join(f.directory, 'missing.json'),
      otherPurposeFingerprints: [other.fingerprint, f.keys.fingerprint],
    }),
    'reuse',
  )
  const ok = await loadSpoolReadPurposeKey({
    ...f.config,
    otherPurposeFingerprints: [other.fingerprint],
  })
  assert.equal(ok.status, 'loaded')
})

test('file for another purpose, malformed or overbudget content is rejected', async (t) => {
  const f = await provision(t)
  for (const bytes of [
    Buffer.from(JSON.stringify({ ...f.file, purpose: 'configuration' })),
    Buffer.from(JSON.stringify({ ...f.file, extra: 'x' })),
    Buffer.from(JSON.stringify({ ...f.file, version: 2 })),
    Buffer.from(JSON.stringify({ ...f.file, privateKeyPkcs8: 'A'.repeat(64) })),
    Buffer.from([0xff, 0xff]),
    Buffer.from('{"version":1'),
  ]) {
    await writeFile(f.path, bytes)
    await assert.rejects(
      loadSpoolReadPurposeKey(f.config),
      (error: unknown) => {
        assert.ok(error instanceof SpoolReadPurposeKeyError)
        assert.ok(['format', 'key'].includes(error.reason))
        return true
      },
    )
  }
  await writeFile(f.path, Buffer.alloc(4097, 32))
  await rejectsWith(loadSpoolReadPurposeKey(f.config), 'file')
})

test('private file rejects missing, symlink, hardlink, directory and group/other mode', async (t) => {
  const f = await provision(t)
  await rejectsWith(
    loadSpoolReadPurposeKey({ ...f.config, path: join(f.directory, 'none') }),
    'file',
  )
  const symbolic = join(f.directory, 'symbolic')
  await symlink(f.path, symbolic)
  await rejectsWith(
    loadSpoolReadPurposeKey({ ...f.config, path: symbolic }),
    'file',
  )
  const hard = join(f.directory, 'hard')
  await link(f.path, hard)
  await rejectsWith(loadSpoolReadPurposeKey(f.config), 'file')
  await rm(hard)
  await rejectsWith(
    loadSpoolReadPurposeKey({ ...f.config, path: f.directory }),
    'file',
  )
  for (const mode of [0o640, 0o604, 0o644]) {
    await chmod(f.path, mode)
    await rejectsWith(loadSpoolReadPurposeKey(f.config), 'file')
  }
  await chmod(f.path, 0o600)
  assert.equal((await loadSpoolReadPurposeKey(f.config)).status, 'loaded')
})

test('mutation during read is rejected', async (t) => {
  const f = await provision(t)
  const probe = await open(f.path, 'r')
  const proto = Object.getPrototypeOf(probe) as {
    read: (...args: unknown[]) => Promise<unknown>
  }
  await probe.close()
  const original = proto.read
  let mutated = false
  t.mock.method(
    proto,
    'read',
    async function (this: unknown, ...args: unknown[]) {
      const result = await original.apply(this, args)
      if (!mutated) {
        mutated = true
        const later = new Date(Date.now() + 5000)
        await utimes(f.path, later, later)
      }
      return result
    },
  )
  await rejectsWith(loadSpoolReadPurposeKey(f.config), 'changed')
  assert.ok(mutated)
})

test('closed scope stops before I/O and discards a load closed mid-flight', async (t) => {
  const f = await provision(t)
  const closed = new AbortController()
  closed.abort()
  const digest = t.mock.method(crypto.subtle, 'digest')
  await rejectsWith(
    loadSpoolReadPurposeKey(f.config, { signal: closed.signal }),
    'closed',
  )
  assert.equal(digest.mock.callCount(), 0)
  digest.mock.restore()
  const scope = new AbortController()
  const importKey = t.mock.method(
    crypto.subtle,
    'importKey',
    async function (this: SubtleCrypto, ...args: unknown[]) {
      scope.abort()
      return (
        SubtleCrypto.prototype.importKey as (...a: unknown[]) => unknown
      ).apply(this, args)
    },
  )
  await rejectsWith(
    loadSpoolReadPurposeKey(f.config, { signal: scope.signal }),
    'closed',
  )
  assert.ok(importKey.mock.callCount() > 0)
})

test('errors never expose path or key material', async (t) => {
  const f = await provision(t)
  const cases = [
    { ...f.config, path: join(f.directory, 'none') },
    { ...f.config, keyId: 'other-kid' },
  ]
  for (const input of cases) {
    try {
      await loadSpoolReadPurposeKey(input)
      assert.fail('expected rejection')
    } catch (error) {
      const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`
      assert.ok(!text.includes(f.directory))
      assert.ok(!text.includes(f.keys.privateKeyPkcs8))
      assert.equal((error as Error).cause, undefined)
    }
  }
})
