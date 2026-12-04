import { expect, test } from 'vitest'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'

/**
 * Boundary contract for the protocol encoding module.
 *
 * The module turns a base64url value into the exact bytes a signature or a
 * key is verified over, so every malformed value must be refused before any
 * payload reaches a verifier. The refusals below are the two documented ones:
 * a value that is not base64url at all is invalid, and a value that is
 * base64url but does not round trip to the expected bytes is noncanonical.
 */

/** Deterministic payload covering a spread of byte values. */
function bytesOf(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let index = 0; index < length; index += 1)
    bytes[index] = (index * 37 + 11) & 0xff
  return bytes
}

/** Signature-sized payload that also carries the alphabet edge bytes. */
function signatureOf(length: number): Uint8Array {
  const bytes = bytesOf(length)
  bytes[0] = 0x00
  bytes[1] = 0xff
  bytes[2] = 0xfb
  return bytes
}

test('a signature round trips through base64url byte for byte', () => {
  const signature = signatureOf(64)
  const encoded = base64url(signature)
  expect(encoded).toHaveLength(86)
  expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
  expect(decodeBase64url(encoded, 64)).toEqual(signature)
})

test('every payload length round trips without padding or lost bytes', () => {
  for (let length = 1; length <= 96; length += 1) {
    const bytes = bytesOf(length)
    const encoded = base64url(bytes)
    expect(encoded).not.toMatch(/[+/=]/)
    expect(decodeBase64url(encoded, length)).toEqual(bytes)
  }
})

test('the URL-safe alphabet replaces the standard base64 alphabet', () => {
  // 0xfb 0xff 0xbf encodes to "+/+/", so its URL-safe spelling is "-_-_".
  expect(base64url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_')
  expect(base64url(new Uint8Array([0xff, 0xff, 0xff]))).toBe('____')
  expect(decodeBase64url('-_-_', 3)).toEqual(new Uint8Array([0xfb, 0xff, 0xbf]))
})

test('malformed encodings are refused as invalid base64url', () => {
  const refused = [
    '', // an empty payload has no accepted spelling
    'A'.repeat(21), // a 4n+1 length cannot encode any payload
    'AQ==', // padding is not part of the base64url spelling
    'AQ==AQ', // interior padding
    'A/B+', // the standard base64 alphabet is not accepted
    'AQ A', // interior whitespace is not trimmed
    ' AQ', // leading whitespace is not trimmed
    'AQ\n', // a trailing newline is not trimmed
    'AQ\t',
  ]
  for (const value of refused)
    expect(() => decodeBase64url(value, 2)).toThrow('Invalid base64url')
})

test('a 4n+1 value is refused on the module contract, not the decoder', () => {
  // A canonical base64url value is never 4n+1 characters long, so such a
  // length can never be a valid encoding. The refusal must stay on the
  // module's own error contract: the platform decoder failure has a
  // different message per runtime and must never escape the module.
  const impossible = ['A', 'A'.repeat(5), 'A'.repeat(33), 'AQ'.repeat(8) + 'A']
  for (const value of impossible) {
    expect(value.length % 4).toBe(1)
    let thrown: unknown
    try {
      decodeBase64url(value, 8)
    } catch (error) {
      thrown = error
    }
    expect((thrown as Error).message).toBe('Invalid base64url')
    expect((thrown as Error).name).toBe('Error')
  }
})

test('a payload that is not exactly the expected size is refused', () => {
  const encoded = base64url(bytesOf(32))
  expect(() => decodeBase64url(encoded, 31)).toThrow('Noncanonical base64url')
  expect(() => decodeBase64url(encoded, 33)).toThrow('Noncanonical base64url')
  expect(() => decodeBase64url(encoded, 0)).toThrow('Noncanonical base64url')
  expect(() => decodeBase64url(encoded, -1)).toThrow('Noncanonical base64url')
  expect(() => decodeBase64url(encoded, Number.NaN)).toThrow(
    'Noncanonical base64url',
  )
})

test('the expected size is never coerced, rounded or defaulted', () => {
  const encoded = base64url(bytesOf(32))
  expect(() => decodeBase64url(encoded, 32.5)).toThrow('Noncanonical base64url')
  expect(() => decodeBase64url(encoded, '32' as unknown as number)).toThrow(
    'Noncanonical base64url',
  )
})

test('a noncanonical spelling of the same bytes is refused', () => {
  // "QQ" is the canonical spelling of 0x41; "QR" carries the same byte with
  // non-zero unused bits and must not decode to a different payload.
  expect(decodeBase64url('QQ', 1)).toEqual(new Uint8Array([0x41]))
  expect(() => decodeBase64url('QR', 1)).toThrow('Noncanonical base64url')
})

test('non-ASCII spellings are refused and never normalised', () => {
  const refused = [
    '\uff21\uff22', // full-width letters
    'AQ\u00a0', // no-break space
    'AQ\u200b', // zero-width space
    'AQ\ufeff', // byte order mark
    'AQ\u2028', // line separator
    'AQ\u2029', // paragraph separator
    'AQ\u0301', // combining acute accent
    'AQ\udc00', // lone low surrogate
    'AQ\u{1f600}', // astral plane character
  ]
  for (const value of refused)
    expect(() => decodeBase64url(value, 2)).toThrow('Invalid base64url')

  // The composed and decomposed spellings of one text are refused the same
  // way, so no normalisation step can let an ambiguous spelling decode.
  for (const value of ['AQ\u00e9', 'AQe\u0301'])
    expect(() => decodeBase64url(value, 2)).toThrow('Invalid base64url')
})

test('an empty payload has no accepted spelling', () => {
  expect(base64url(new Uint8Array(0))).toBe('')
  expect(() => decodeBase64url('', 0)).toThrow('Invalid base64url')
})

test('a single changed byte never decodes to the original payload', () => {
  const signature = signatureOf(64)
  const encoded = base64url(signature)
  for (let index = 0; index < signature.length; index += 1) {
    const mutated = Uint8Array.from(signature)
    mutated[index] = (mutated[index] ?? 0) ^ 0x01
    const mutatedEncoded = base64url(mutated)
    expect(mutatedEncoded).not.toBe(encoded)
    expect(decodeBase64url(mutatedEncoded, 64)).toEqual(mutated)
  }
})
