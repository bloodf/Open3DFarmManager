import { describe, expect, it } from 'vitest'
import { readSmallJsonSnapshot } from '../../../packages/shared/src/orca-calculator/calculator-small-json-snapshot'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('small JSON snapshot', () => {
  it('returns source values and preserves duplicate-key identity and order', () => {
    const result = readSmallJsonSnapshot({
      kind: 'bytes',
      bytes: bytes(
        '{"first":1,"nested":{"z":true,"a":null},"first":2,"last":["á",false]}',
      ),
    })
    expect(result).toEqual({
      kind: 'ok',
      snapshot: { first: 2, nested: { z: true, a: null }, last: ['á', false] },
    })
    if (result.kind === 'ok')
      expect(Object.keys(result.snapshot)).toEqual(['first', 'nested', 'last'])
  })
  it('distinguishes absent and incomplete observations from valid empty objects', () => {
    expect(readSmallJsonSnapshot({ kind: 'missing' })).toEqual({
      kind: 'refused',
      reason: 'missing',
    })
    expect(readSmallJsonSnapshot({ kind: 'unreadable' })).toEqual({
      kind: 'refused',
      reason: 'unreadable',
    })
    expect(readSmallJsonSnapshot({ kind: 'truncated' })).toEqual({
      kind: 'refused',
      reason: 'truncated',
    })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('{}') }),
    ).toEqual({ kind: 'ok', snapshot: {} })
  })
  it('refuses malformed JSON, wrong root, BOM and invalid UTF-8', () => {
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('{"x":') }),
    ).toEqual({ kind: 'refused', reason: 'invalid-json' })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('[]') }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-shape' })
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]),
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-json' })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: new Uint8Array([0xc3]) }),
    ).toEqual({ kind: 'refused', reason: 'invalid-encoding' })
  })
  it('refuses representations that cannot preserve Python identity or ordering', () => {
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes('{"2":"b","1":"a"}'),
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('{"x":1.5}') }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes('{"x":9007199254740992}'),
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('{"x":-0}') }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({ kind: 'bytes', bytes: bytes('{"x":1e0}') }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes('{"nested":{"\\u0031":"a"}}'),
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes('{"x":1.5,"x":2}'),
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes('{"4294967295":"a","01":"b"}'),
      }),
    ).toEqual({ kind: 'ok', snapshot: { '4294967295': 'a', '01': 'b' } })
  })
  it('enforces the source byte cap inclusively', () => {
    const exact = bytes('{"x":"' + 'a'.repeat(5 * 1024 * 1024 - 8) + '"}')
    expect(readSmallJsonSnapshot({ kind: 'bytes', bytes: exact }).kind).toBe(
      'ok',
    )
    expect(
      readSmallJsonSnapshot({
        kind: 'bytes',
        bytes: bytes(' '.repeat(5 * 1024 * 1024 + 1)),
      }),
    ).toEqual({ kind: 'refused', reason: 'too-large' })
  })
})
