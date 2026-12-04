// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  parseU1Strings,
  serializeU1Strings,
  withU1Pipeline,
} from '../../../packages/shared/src/orca-u1/u1-string-settings.ts'

describe('U1 string settings', () => {
  it('serializes source quoting and escaping in order', () => {
    expect(
      serializeU1Strings([
        'plain',
        'two words',
        'a;b',
        'a"b',
        'a\\b',
        'a\nb',
        'a\rb',
        'a\tb',
        '',
      ]),
    ).toEqual({
      kind: 'ok',
      value: 'plain;"two words";"a;b";"a\\"b";"a\\\\b";"a\\nb";"a\\rb";"a\tb";',
    })
    expect(serializeU1Strings([''])).toEqual({ kind: 'ok', value: '""' })
    expect(serializeU1Strings([])).toEqual({ kind: 'ok', value: '' })
  })

  it('parses quoted, unquoted, unknown escapes and empty entries', () => {
    expect(
      parseU1Strings(
        'plain;"two words";"a;b";"a\\"b";"a\\\\b";"a\\nb";"a\\rb";"a\\qb";',
      ),
    ).toEqual({
      kind: 'ok',
      value: [
        'plain',
        'two words',
        'a;b',
        'a"b',
        'a\\b',
        'a\nb',
        'a\rb',
        'aqb',
        '',
      ],
    })
    expect(parseU1Strings('""')).toEqual({ kind: 'ok', value: [''] })
    expect(parseU1Strings('  ')).toEqual({ kind: 'ok', value: [] })
    expect(parseU1Strings(null)).toEqual({ kind: 'ok', value: [] })
    expect(parseU1Strings(['b', '', 'a'])).toEqual({
      kind: 'ok',
      value: ['b', '', 'a'],
    })
  })

  it('reports malformed quoted values', () => {
    expect(parseU1Strings('"unfinished')).toEqual({
      kind: 'refused',
      reason: 'unterminated quote',
    })
    expect(parseU1Strings('"unfinished\\')).toEqual({
      kind: 'refused',
      reason: 'unterminated escape',
    })
  })

  it('adds only an explicit pipeline and preserves existing identity', () => {
    expect(withU1Pipeline('first;;"other plugin"')).toEqual({
      kind: 'ok',
      value: 'first;"other plugin";"U1 print setup"',
    })
    expect(withU1Pipeline('"U1 print setup";first')).toEqual({
      kind: 'ok',
      value: null,
    })
    expect(withU1Pipeline(undefined, 'custom')).toEqual({
      kind: 'ok',
      value: 'custom',
    })
    expect(withU1Pipeline('"broken')).toEqual({
      kind: 'refused',
      reason: 'unterminated quote',
    })
  })

  it('refuses oversized input, output, and lists', () => {
    expect(parseU1Strings('x'.repeat(1_000_001))).toEqual({
      kind: 'refused',
      reason: 'string value exceeds limit',
    })
    expect(serializeU1Strings(['\\'.repeat(500_000)])).toEqual({
      kind: 'refused',
      reason: 'serialized value exceeds limit',
    })
    expect(parseU1Strings(Array(20_001).fill(''))).toEqual({
      kind: 'refused',
      reason: 'string list exceeds limits or is invalid',
    })
    expect(parseU1Strings('x'.repeat(1_000_000)).kind).toBe('ok')
  })
})
