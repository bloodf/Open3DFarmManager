import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SpoolmanCredential,
  readSpoolmanAuthorization,
  spoolmanAuthorization,
} from '../../packages/connector/src/spoolman/credential.ts'

const ORIGIN = 'http://spoolman.invalid:7912'
const SECRET = 'synthetic-secret-5c1e'

const directory = realpathSync(
  mkdtempSync(join(tmpdir(), 'spoolman-credential-bounds-')),
)
test.after(() => rmSync(directory, { recursive: true, force: true }))

let files = 0
function privateFile(contents: string, mode = 0o600) {
  const path = join(directory, `credential-${++files}.json`)
  writeFileSync(path, contents)
  chmodSync(path, mode)
  return path
}
const stored = (value: object, mode?: number) =>
  privateFile(JSON.stringify(value), mode)

const posixOnly = { skip: process.platform === 'win32' }

test('the record refuses missing, empty, oversized and unknown input', () => {
  const longest = 'a'.repeat(256)
  assert.equal(
    SpoolmanCredential.safeParse({
      origin: 'o'.repeat(2048),
      token: longest,
      username: longest,
      password: longest,
    }).success,
    true,
  )
  const refused: unknown[] = [
    undefined,
    null,
    [],
    {},
    { token: SECRET },
    { origin: '' },
    { origin: 'o'.repeat(2049), token: SECRET },
    { origin: ORIGIN, extra: SECRET },
  ]
  for (const key of ['token', 'username', 'password'])
    for (const value of ['', SECRET.padEnd(257, 'a'), 42, null, [SECRET]])
      refused.push({ origin: ORIGIN, [key]: value })
  for (const input of refused) {
    const result = SpoolmanCredential.safeParse(input)
    assert.equal(result.success, false)
    assert.equal(String(result.error).includes(SECRET), false)
  }
})

test('incomplete credentials produce no header', () => {
  for (const credential of [
    {},
    { token: '' },
    { username: 'ana' },
    { password: SECRET },
    { username: '', password: SECRET },
    { username: 'ana', password: '' },
  ])
    assert.equal(spoolmanAuthorization(credential), undefined)
})

test('a token takes precedence and Basic encodes UTF-8', () => {
  assert.equal(
    spoolmanAuthorization({
      token: SECRET,
      username: 'ana',
      password: 'outra',
    }),
    `Bearer ${SECRET}`,
  )
  assert.equal(
    spoolmanAuthorization({ username: 'joão', password: 'senha€\r\n' }),
    `Basic ${Buffer.from('joão:senha€\r\n', 'utf8').toString('base64')}`,
  )
})

// fetch quotes a refused header value in its TypeError, so such a value must
// never leave this module.
const unsendable = [
  `${SECRET}\r\nx-injected: 1`,
  `${SECRET}\nsecond-line`,
  `${SECRET}\rsecond-line`,
  `${SECRET}\u0000tail`,
  `${SECRET}€`,
]

// A configured token is never dropped: that would send the request
// anonymously. The refusal is fixed text with no cause.
function refusedSafely(error: unknown) {
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'Invalid Spoolman token')
  assert.equal(error.cause, undefined)
  assert.equal(String(error.stack).includes(SECRET), false)
  return true
}

test('a token that cannot be an HTTP header value is refused', () => {
  for (const token of unsendable) {
    assert.throws(() => spoolmanAuthorization({ token }), refusedSafely)
    // No silent downgrade to the other credential in the same record.
    assert.throws(
      () =>
        spoolmanAuthorization({ token, username: 'ana', password: 'outra' }),
      refusedSafely,
    )
    assert.throws(
      () =>
        readSpoolmanAuthorization(stored({ origin: ORIGIN, token }), ORIGIN),
      refusedSafely,
    )
    // A record for another origin still yields no header without reading it.
    assert.equal(
      readSpoolmanAuthorization(
        stored({ origin: ORIGIN, token }),
        'http://spoolman.invalid:7913',
      ),
      undefined,
    )
  }
})

test('tokens fetch can send keep their exact header value', () => {
  // A trailing newline from a hand-edited file is trimmed by fetch itself.
  for (const token of [SECRET, `${SECRET} b`, `${SECRET}\n`, `${SECRET}á`]) {
    const header = spoolmanAuthorization({ token })
    assert.equal(header, `Bearer ${token}`)
    assert.doesNotThrow(() => new Headers({ authorization: header! }))
  }
})

test('a private file yields a header only for its exact origin', () => {
  const path = stored({ origin: ORIGIN, token: SECRET })
  assert.equal(readSpoolmanAuthorization(path, ORIGIN), `Bearer ${SECRET}`)
  for (const origin of [
    '',
    `${ORIGIN}/`,
    ORIGIN.toUpperCase(),
    'https://spoolman.invalid:7912',
    'http://spoolman.invalid:7913',
    'http://spoolman.invalid.example:7912',
  ])
    assert.equal(readSpoolmanAuthorization(path, origin), undefined)
})

test('a missing or malformed file yields no header and does not throw', () => {
  const valid = JSON.stringify({ origin: ORIGIN, token: SECRET })
  for (const path of [
    undefined,
    '',
    join(directory, `absent-${SECRET}.json`),
    directory,
    privateFile(''),
    privateFile(SECRET),
    privateFile(valid.slice(0, -1)),
    privateFile(`[${valid}]`),
    privateFile(`﻿${valid}`),
    // Valid JSON and record, but past the 4096-byte read bound.
    privateFile(valid.padEnd(4097, ' ')),
    stored({ origin: ORIGIN, token: SECRET, extra: true }),
    stored({ origin: ORIGIN, username: 'ana' }),
    stored({ origin: ORIGIN }),
  ])
    assert.equal(readSpoolmanAuthorization(path, ORIGIN), undefined)
  assert.equal(
    readSpoolmanAuthorization(privateFile(valid.padEnd(4096, ' ')), ORIGIN),
    `Bearer ${SECRET}`,
  )
})

test('an unsafe file yields no header', posixOnly, () => {
  const record = { origin: ORIGIN, token: SECRET }
  for (const mode of [0o640, 0o604, 0o620, 0o602])
    assert.equal(
      readSpoolmanAuthorization(stored(record, mode), ORIGIN),
      undefined,
    )

  const target = stored(record)
  const symlink = join(directory, 'symlink.json')
  symlinkSync(target, symlink)
  assert.equal(readSpoolmanAuthorization(symlink, ORIGIN), undefined)

  linkSync(target, join(directory, 'hardlink.json'))
  assert.equal(readSpoolmanAuthorization(target, ORIGIN), undefined)
})
