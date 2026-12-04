import { describe, expect, test } from 'vitest'
import {
  checkMutationOrigin,
  configuredAuthOrigin,
} from '../../apps/farm/server/utils/auth/boundary.ts'

// Made-up values only; nothing here is read from configuration or the network.
const origin = 'https://farm.example.invalid'
const refusal = 'Invalid authentication origin configuration'
/** A well-formed HTTPS origin of an exact length, so only the limit can refuse it. */
const originOfLength = (length: number) =>
  'https://' + 'a'.repeat(length - 'https://'.length)

function thrownBy(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
  }
  throw new Error('expected the boundary to throw an Error')
}

describe('a refused trusted origin does not leak its value', () => {
  test.each<[string, string]>([
    [
      'unparseable URL with userinfo',
      'https://synthetic-user:synthetic-secret@[synthetic-host',
    ],
    [
      'parsed URL with only a password',
      'https://:synthetic-secret@farm.example.invalid',
    ],
    [
      'parsed URL with a query',
      'https://farm.example.invalid/?k=synthetic-secret',
    ],
  ])('%s yields only the generic error', (_name, value) => {
    for (const run of [
      () => configuredAuthOrigin(value),
      () => checkMutationOrigin(origin, value),
    ]) {
      const error = thrownBy(run)
      expect(error.message).toBe(refusal)
      // No cause, URL `input` or other property may carry the rejected value.
      expect(error.cause).toBeUndefined()
      expect(Object.getOwnPropertyNames(error).sort()).toEqual([
        'message',
        'stack',
      ])
      expect(error.stack).not.toContain('synthetic-')
    }
  })

  test.each<[string, unknown]>([
    ['absent', undefined],
    ['unparseable', 'https://['],
    ['plain HTTP', 'http://farm.example.invalid'],
  ])(
    'broken configuration (origin header %s) throws, not a decision',
    (_name, header) => {
      expect(() =>
        checkMutationOrigin(header, 'http://farm.example.invalid'),
      ).toThrow(refusal)
    },
  )
})

describe('length limits apply to otherwise well-formed origins', () => {
  test('a trusted origin is accepted at 2048 characters and refused beyond', () => {
    const longest = originOfLength(2048)
    expect(configuredAuthOrigin(longest)).toBe(longest)
    expect(() => configuredAuthOrigin(originOfLength(2049))).toThrow(refusal)
  })

  test('an oversized Origin header is invalid rather than merely cross-origin', () => {
    expect(checkMutationOrigin(originOfLength(2048), origin)).toEqual({
      ok: false,
      reason: 'cross-origin',
    })
    expect(checkMutationOrigin(originOfLength(2049), origin)).toEqual({
      ok: false,
      reason: 'invalid-origin',
    })
  })
})

test('configuration is normalised to the browser form, the header is not', () => {
  const configured = 'https://FARM.example.invalid:443/'
  expect(configuredAuthOrigin(configured)).toBe(origin)
  expect(checkMutationOrigin(origin, configured)).toEqual({ ok: true })
  expect(checkMutationOrigin(origin + ':443', configured)).toEqual({
    ok: false,
    reason: 'invalid-origin',
  })
})
