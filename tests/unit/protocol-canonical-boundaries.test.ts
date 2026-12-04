import { describe, expect, test } from 'vitest'
import { canonicalize } from '@open3dfarmmanager/farm-protocol'

// Canonical bytes are what gets signed and compared, so two values that differ
// must never share bytes: anything that cannot be encoded has to be refused.

const hide = <T extends object>(target: T, key: string, value: unknown): T =>
  Object.defineProperty(target, key, {
    value,
    enumerable: false,
    writable: true,
    configurable: true,
  })

function withExtraBehindHiddenIndex(): unknown[] {
  // One hidden index and one extra name keep the enumerable key count equal
  // to the array length.
  const value: unknown[] = [1]
  hide(value, '1', 2)
  return Object.assign(value, { extra: 'dropped' })
}

describe('own properties are never silently left out of the bytes', () => {
  test.each([
    ['an object field', () => hide({ action: 'pause' }, 'target', 'other')],
    ['a nested field', () => ({ args: hide({ bed: 60 }, 'nozzle', 250) })],
    ['an own __proto__ field', () => hide({ a: 1 }, '__proto__', { b: 2 })],
    ['an array extension', () => hide([1, 2], 'extra', 3)],
    ['an extension behind a hidden index', withExtraBehindHiddenIndex],
  ])('refuses %s that is not enumerable', (_label, make) => {
    expect(() => canonicalize(make())).toThrow('Hidden JSON property')
  })

  test('refuses a hidden accessor without invoking it', () => {
    let reads = 0
    const value = Object.defineProperty({ a: 1 }, 'b', { get: () => ++reads })
    expect(() => canonicalize(value)).toThrow('Accessor')
    expect(reads).toBe(0)
  })

  test('refuses an undefined or function field instead of dropping it', () => {
    for (const field of [undefined, () => 1])
      expect(() => canonicalize({ a: 1, b: field })).toThrow('Unsupported')
    // A toJSON hook must not be able to substitute different signed content.
    expect(() => canonicalize({ a: 1, toJSON: () => ({ a: 2 }) })).toThrow(
      'Unsupported',
    )
  })

  test('keeps a parsed __proto__ member as data', () => {
    const wire = '{"__proto__":{"admin":true},"a":1}'
    expect(canonicalize(JSON.parse(wire))).toBe(wire)
    expect(Object.hasOwn(Object.prototype, 'admin')).toBe(false)
  })
})

describe('determinism', () => {
  test('insertion order and a null prototype do not change the bytes', () => {
    // Engines enumerate integer-like names numerically; the bytes must not.
    const entries: [string, unknown][] = [
      ['2', 'two'],
      ['10', 'ten'],
      ['b', { y: [{ d: 4, c: 3 }], x: 1 }],
      ['a', null],
    ]
    const expected =
      '{"10":"ten","2":"two","a":null,"b":{"x":1,"y":[{"c":3,"d":4}]}}'
    expect(canonicalize(Object.fromEntries(entries))).toBe(expected)
    expect(canonicalize(Object.fromEntries([...entries].reverse()))).toBe(
      expected,
    )
    expect(
      canonicalize(
        Object.assign(Object.create(null), Object.fromEntries(entries)),
      ),
    ).toBe(expected)
  })

  test('encoding leaves frozen input untouched and allows shared members', () => {
    const shared = Object.freeze({ b: 2, a: 1 })
    const list = Object.freeze([shared, shared])
    const value = Object.freeze({ z: list, a: shared })
    const expected = '{"a":{"a":1,"b":2},"z":[{"a":1,"b":2},{"a":1,"b":2}]}'
    expect(canonicalize(value)).toBe(expected)
    expect(canonicalize(value)).toBe(expected)
    expect(Object.keys(value)).toEqual(['z', 'a'])
    expect(Object.keys(shared)).toEqual(['b', 'a'])
  })
})

describe('Unicode boundaries', () => {
  test('does not normalize canonically equivalent text', () => {
    const composed = 'é'
    const decomposed = 'é'
    expect(canonicalize(composed)).not.toBe(canonicalize(decomposed))
    expect(canonicalize({ [composed]: 1, [decomposed]: 2 })).toBe(
      `{"${decomposed}":2,"${composed}":1}`,
    )
  })

  test('escapes only what RFC 8785 requires', () => {
    expect(canonicalize('\u0000\u001f\b\t\n\f\r"\\')).toBe(
      '"\\u0000\\u001f\\b\\t\\n\\f\\r\\"\\\\"',
    )
    const literal = '/\u007f  ﻿￿\u{10ffff}'
    expect(canonicalize(literal)).toBe(`"${literal}"`)
  })

  test.each(['\ud800a', 'a\ud800', '\udc00\ud800', '\ud800𐀀', '𐀀\udc00'])(
    'refuses unpaired surrogates in names and values (%j)',
    (text) => {
      expect(() => canonicalize({ a: text })).toThrow('surrogate')
      expect(() => canonicalize({ [text]: 1 })).toThrow('surrogate')
    },
  )
})

describe('numeric and complexity boundaries', () => {
  test.each([
    [Number.MAX_SAFE_INTEGER, '9007199254740991'],
    [-Number.MAX_SAFE_INTEGER, '-9007199254740991'],
    [1e20, '100000000000000000000'],
    [1e21, '1e+21'],
    [1e-6, '0.000001'],
    [1e-7, '1e-7'],
    [Number.MIN_VALUE, '5e-324'],
    [-Number.MAX_VALUE, '-1.7976931348623157e+308'],
    [0.1 + 0.2, '0.30000000000000004'],
  ])('encodes %d exactly', (value, wire) => {
    expect(canonicalize(value)).toBe(wire)
  })

  test('refuses negative infinity and boxed primitives', () => {
    for (const value of [-Infinity, Object(1), Object('a'), Object(true)])
      expect(() => canonicalize({ a: value })).toThrow()
  })

  test('refuses over-complex input as a whole rather than truncating', () => {
    const nested = (levels: number) => {
      let value: unknown = 0
      for (let index = 0; index < levels; index++) value = [value]
      return value
    }
    expect(canonicalize(nested(64))).toBe('['.repeat(64) + '0' + ']'.repeat(64))
    expect(() => canonicalize(nested(65))).toThrow('complexity')

    // The container itself counts toward the work limit.
    const wide = Array<number>(9_999).fill(0)
    expect(JSON.parse(canonicalize(wide))).toHaveLength(9_999)
    expect(() => canonicalize([...wide, 0])).toThrow('complexity')
    // A refusal leaves no state behind for the next call.
    expect(canonicalize([0])).toBe('[0]')
  })
})
