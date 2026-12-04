// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  Reply,
  decodeMoonrakerFrame,
} from '../../packages/connector/src/moonraker/frame.ts'

// Pure checks of the shared frame reader and reply envelope: no socket, printer
// or network. UTF-8 validity is enforced by the `ws` receiver, not here.

const decode = (text: string, maxMessageBytes = 256 * 1024): unknown =>
  decodeMoonrakerFrame(Buffer.from(text, 'utf8'), false, maxMessageBytes)

const ok = '{"jsonrpc":"2.0","id":1,"result":null}'
const success = { jsonrpc: '2.0', id: 1, result: null }

describe('decodeMoonrakerFrame', () => {
  it('refuses binary frames and unassembled data even with valid JSON', () => {
    const bytes = Buffer.from(ok)
    expect(() => decodeMoonrakerFrame(bytes, true, 4096)).toThrow(
      'Invalid frame',
    )
    expect(() => decodeMoonrakerFrame([bytes], false, 4096)).toThrow(
      'Invalid frame',
    )
    expect(() =>
      decodeMoonrakerFrame(new ArrayBuffer(bytes.length), false, 4096),
    ).toThrow('Invalid frame')
  })

  it('applies the caller limit to bytes, not characters', () => {
    const text = JSON.stringify({ a: 'é'.repeat(10) })
    const size = Buffer.byteLength(text)
    expect(size).toBeGreaterThan(text.length)
    expect(decode(text, size)).toEqual({ a: 'é'.repeat(10) })
    expect(() => decode(text, size - 1)).toThrow('Invalid frame')
  })

  it.each([
    ['empty', '', 'invalid-json'],
    ['truncated', '{"jsonrpc":"2.0"', 'invalid-json'],
    ['two documents', `${ok}${ok}`, 'invalid-json'],
    ['byte order mark', `﻿${ok}`, 'invalid-json'],
    ['duplicate id', '{"id":1,"id":2}', 'duplicate-key'],
    ['escaped duplicate id', '{"id":1,"\\u0069d":2}', 'duplicate-key'],
    ['lone surrogate escape', '{"a":"\\ud800"}', 'invalid-unicode'],
    ['overflowing number', '{"a":1e999}', 'nonfinite-number'],
  ])('refuses a malformed frame: %s', (_name, text, code) => {
    expect(() => decode(text)).toThrow(expect.objectContaining({ code }))
  })

  it('allows 16 levels of depth and refuses the 17th or a hostile depth', () => {
    // The scalar inside the innermost array counts as one level.
    const nested = (arrays: number) =>
      `${'['.repeat(arrays)}0${']'.repeat(arrays)}`
    expect(decode(nested(15))).toEqual(JSON.parse(nested(15)))
    for (const arrays of [16, 50_000])
      expect(() => decode(nested(arrays))).toThrow(
        expect.objectContaining({ code: 'depth-limit' }),
      )
  })

  it('allows 8192 values, counting the container, and refuses one more', () => {
    const array = (items: number) => JSON.stringify(Array(items).fill(0))
    expect(decode(array(8191))).toHaveLength(8191)
    expect(() => decode(array(8192))).toThrow(
      expect.objectContaining({ code: 'value-limit' }),
    )
  })

  it('bounds string values and member names at 16384 characters', () => {
    const longest = 'x'.repeat(16_384)
    expect(decode(JSON.stringify(longest))).toBe(longest)
    expect(decode(JSON.stringify({ [longest]: 1 }))).toEqual({ [longest]: 1 })
    for (const value of [`${longest}x`, { [`${longest}x`]: 1 }])
      expect(() => decode(JSON.stringify(value))).toThrow(
        expect.objectContaining({ code: 'string-limit' }),
      )
  })
})

describe('Reply envelope', () => {
  it('accepts only positive safe integers as request ids', () => {
    for (const id of [1, Number.MAX_SAFE_INTEGER])
      expect(Reply.safeParse({ ...success, id }).success).toBe(true)
    for (const id of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Infinity,
      '1',
      null,
      undefined,
    ])
      expect(Reply.safeParse({ ...success, id }).success).toBe(false)
  })

  it('requires JSON-RPC 2.0 on an object', () => {
    for (const value of [
      null,
      1,
      'reply',
      [success],
      { id: 1, result: null },
      { ...success, jsonrpc: '1.0' },
      { ...success, jsonrpc: 2 },
    ])
      expect(Reply.safeParse(value).success).toBe(false)
  })

  it('refuses any error member beside a result, even an empty one', () => {
    for (const error of [null, false, 0, '', {}])
      expect(
        Reply.safeParse(decode(JSON.stringify({ ...success, error }))).success,
      ).toBe(false)
  })

  it('keeps falsy results from the wire', () => {
    for (const result of [null, false, 0, '', {}, []])
      expect(
        Reply.parse(decode(JSON.stringify({ ...success, result }))).result,
      ).toEqual(result)
  })

  it('does not take a result or vendor members from a __proto__ member', () => {
    const forged = decode(
      '{"jsonrpc":"2.0","id":1,"__proto__":{"result":"forged"}}',
    )
    expect(Reply.safeParse(forged).success).toBe(false)

    const reply = Reply.parse(
      decode(
        '{"jsonrpc":"2.0","id":1,"result":"own","__proto__":{"cli_time":1}}',
      ),
    )
    expect(reply.result).toBe('own')
    expect(reply.cli_time).toBeUndefined()
    expect(Object.getPrototypeOf(reply)).toBe(Object.prototype)
    expect(Object.prototype).not.toHaveProperty('cli_time')
  })
})
