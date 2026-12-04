// Legacy v1 command frames: validation refuses instead of normalising, so a
// frame can never mean more (or something else) than its exact bytes say.
// These checks cover shape and encoding only; v1 signatures are not verified.
import { describe, expect, test } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  decodeCommand,
  encodeCommand,
  SignedCommand,
  UnsignedCommand,
} from '../../packages/farm-protocol/src/command.ts'

const uuid = (n: number) => `0000000a-0000-4000-8000-00000000000${n}`
const unsigned = {
  v: 1 as const,
  cmd_id: uuid(1),
  farm_id: uuid(2),
  agent_id: uuid(3),
  printer_id: uuid(4),
  user_id: uuid(5),
  key_id: uuid(6),
  session_id: uuid(7),
  action: 'pause' as const,
  args: {},
  issued_at: 1000,
  expires_at: 61000,
  nonce: 'A'.repeat(22),
}
const signed = { ...unsigned, sig: 'A'.repeat(86) }
const wire = encodeCommand(signed)

// Replaces one exact fragment and proves the frame really changed, so a
// rejection can never come from an edit that silently matched nothing.
function edit(fragment: string, replacement: string): string {
  expect(wire).toContain(fragment)
  return wire.replace(fragment, () => replacement)
}

test('the canonical frame decodes to exactly the signed fields', () => {
  expect(decodeCommand(wire)).toEqual(signed)
  expect(encodeCommand(decodeCommand(wire))).toBe(wire)
})

describe('ambiguous wire representations are refused', () => {
  test.each([
    [
      'a second, stronger action before the signed one',
      () => edit('"action":"pause"', '"action":"cancel","action":"pause"'),
    ],
    [
      'a second, stronger action after the signed one',
      () => edit('"action":"pause"', '"action":"pause","action":"cancel"'),
    ],
    [
      'a duplicate key spelled with an escape',
      () =>
        edit('"action":"pause"', '"action":"pause","\\u0061ction":"cancel"'),
    ],
    ['a prototype member', () => edit('{', '{"__proto__":{"x":1},')],
    [
      'a prototype member inside args',
      () => edit('"args":{}', '"args":{"__proto__":{"script":"M112"}}'),
    ],
    ['surrounding whitespace', () => `${wire}\n`],
    ['inner whitespace', () => edit('"v":1', '"v": 1')],
    ['members in another order', () => JSON.stringify(signed)],
    ['an escaped string', () => edit('"pause"', '"p\\u0061use"')],
    [
      'an exponent timestamp',
      () => edit('"issued_at":1000', '"issued_at":1e3'),
    ],
    [
      'a decimal timestamp',
      () => edit('"issued_at":1000', '"issued_at":1000.0'),
    ],
    ['a decimal version', () => edit('"v":1', '"v":1.0')],
  ])('%s', (_, frame) => {
    expect(() => decodeCommand(frame())).toThrow()
  })

  // -0 satisfies the field rules, so only the canonical comparison refuses it.
  test('a negative zero timestamp', () => {
    const atZero = { ...signed, issued_at: 0, expires_at: 60000 }
    const frame = encodeCommand(atZero)
    expect(decodeCommand(frame)).toEqual(atZero)
    expect(() =>
      decodeCommand(frame.replace('"issued_at":0', '"issued_at":-0')),
    ).toThrow('Command frame is not canonical JSON')
  })
})

describe('invalid values are refused, never coerced or repaired', () => {
  test.each<[string, Record<string, unknown>]>([
    ['version as text', { v: '1' }],
    ['another version', { v: 2 }],
    ['issue time as text', { issued_at: '1000' }],
    ['expiry as text', { expires_at: '61000' }],
    ['fractional time', { issued_at: 1000.5 }],
    ['negative time', { issued_at: -1, expires_at: 1000 }],
    [
      'time beyond safe integers',
      { issued_at: 2 ** 53, expires_at: 2 ** 53 + 2 },
    ],
    ['expiry before issue', { issued_at: 2000, expires_at: 1000 }],
    ['action in another case', { action: 'PAUSE' }],
    ['action with padding', { action: 'pause ' }],
    ['action list', { action: ['pause'] }],
    ['null args', { args: null }],
    ['array args', { args: [] }],
    ['text args', { args: '{}' }],
    ['padded nonce', { nonce: `${'A'.repeat(22)}==` }],
    ['nonce with unused bits set', { nonce: `${'A'.repeat(21)}B` }],
    ['signature with unused bits set', { sig: `${'A'.repeat(85)}B` }],
    ['an extra authority member', { role: 'owner' }],
  ])('%s', (_, patch) => {
    const invalid = { ...signed, ...patch }
    expect(SignedCommand.safeParse(invalid).success).toBe(false)
    expect(() => encodeCommand(invalid as never)).toThrow()
    // The frame is canonical, so the value alone is at fault.
    expect(() => decodeCommand(canonicalize(invalid))).toThrow()
  })

  test.each([
    'cmd_id',
    'farm_id',
    'agent_id',
    'printer_id',
    'user_id',
    'key_id',
    'session_id',
  ] as const)('%s is not trimmed or lowercased', (field) => {
    for (const value of [
      unsigned[field].toUpperCase(),
      ` ${unsigned[field]}`,
      unsigned[field].replaceAll('-', ''),
    ]) {
      const invalid = { ...signed, [field]: value }
      expect(SignedCommand.safeParse(invalid).success).toBe(false)
      expect(() => encodeCommand(invalid)).toThrow()
    }
  })

  test.each(Object.keys(signed))('no default fills a missing %s', (field) => {
    const invalid: Record<string, unknown> = { ...signed }
    delete invalid[field]
    expect(SignedCommand.safeParse(invalid).success).toBe(false)
    expect(() => encodeCommand(invalid as never)).toThrow()
  })
})

describe('unsigned and signed commands are not interchangeable', () => {
  test('neither shape is accepted as the other', () => {
    expect(UnsignedCommand.parse(unsigned)).toEqual(unsigned)
    expect(UnsignedCommand.safeParse(signed).success).toBe(false)
    expect(SignedCommand.safeParse(unsigned).success).toBe(false)
    expect(() => decodeCommand(canonicalize(unsigned))).toThrow()
  })

  // signCommand validates the unsigned shape before it signs anything.
  test.each([
    { expires_at: 1000 },
    { expires_at: 61001 },
    { args: { script: 'M112' } },
    { action: 'gcode' },
  ])('an unsigned command is held to the same limits: %o', (patch) => {
    expect(UnsignedCommand.safeParse({ ...unsigned, ...patch }).success).toBe(
      false,
    )
  })
})
