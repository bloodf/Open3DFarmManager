// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import {
  decideSettingsRecovery,
  SETTINGS_LOAD_CAP,
  type SettingsFileSnapshot,
  type SettingsRecoveryInput,
} from '../../../packages/shared/src/orca-calculator/calculator-settings-recovery-state'

// Expected values below were produced by running the pinned upstream load_json
// with time.strftime fixed to 20261204-120000 and default {"currency": "BRL", "channels": []}.
const stamp = '20261204-120000'
const defaults = { currency: 'BRL', channels: [] as string[] }
const bytes = (text: string) => new TextEncoder().encode(text)
const decide = (
  current: SettingsFileSnapshot,
  extra: Partial<SettingsRecoveryInput> = {},
) =>
  decideSettingsRecovery({
    fileName: 'settings.json',
    current,
    defaultSnapshot: defaults,
    stamp,
    existingNames: [],
    ...extra,
  })
const corruptAs = (to: string) => ({
  kind: 'success',
  state: 'corrupt',
  settings: { currency: 'BRL', channels: [] },
  effects: [
    {
      kind: 'set-aside',
      status: 'planned',
      from: 'settings.json',
      to,
      onFailure: 'refuse-io',
    },
  ],
})

describe('calculator settings recovery state', () => {
  it('keeps valid settings exactly as upstream parses them', () => {
    expect(
      decide({
        kind: 'present',
        bytes: bytes('{"currency": "USD", "kwh": 0.95}'),
      }),
    ).toEqual({
      kind: 'success',
      state: 'valid',
      settings: { currency: 'USD', kwh: 0.95 },
      effects: [],
    })
    expect(
      decide({ kind: 'present', bytes: bytes(' \n[1, "a", null, true]\r\n') }),
    ).toMatchObject({ state: 'valid', settings: [1, 'a', null, true] })
    expect(decide({ kind: 'present', bytes: bytes('"5"') })).toMatchObject({
      state: 'valid',
      settings: '5',
    })
    expect(
      decide({ kind: 'present', bytes: bytes('{"a": 1, "a": 2}') }),
    ).toMatchObject({ state: 'valid', settings: { a: 2 } })
  })

  it('returns a fresh copy of the default for a missing file', () => {
    const result = decide({ kind: 'missing' })
    expect(result).toEqual({
      kind: 'success',
      state: 'missing',
      settings: { currency: 'BRL', channels: [] },
      effects: [],
    })
    if (result.kind !== 'success') throw new Error('expected success')
    expect(result.settings).not.toBe(defaults)
    expect((result.settings as { channels: unknown }).channels).not.toBe(
      defaults.channels,
    )
  })

  it.each([
    ['malformed', bytes('{"a":'), 'invalid-json'],
    ['empty', bytes(''), 'invalid-json'],
    [
      'invalid UTF-8',
      new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]),
      'invalid-utf8',
    ],
    [
      'UTF-8 BOM',
      new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]),
      'invalid-json',
    ],
    ['raw control character', bytes('{"a": "x\ny"}'), 'invalid-json'],
  ] as const)('plans to set aside a %s file', (_label, data, cause) => {
    const result = decide({ kind: 'present', bytes: data })
    expect(result).toMatchObject({
      ...corruptAs('settings.json.corrupt-20261204-120000'),
      cause,
      originalByteLength: data.byteLength,
    })
  })

  it('picks the first free suffix in upstream order', () => {
    expect(
      decide(
        { kind: 'present', bytes: bytes('nope') },
        {
          existingNames: [
            'settings.json.corrupt-20261204-120000-1',
            'settings.json.corrupt-20261204-120000',
          ],
        },
      ),
    ).toMatchObject(corruptAs('settings.json.corrupt-20261204-120000-2'))
  })

  it('reads up to the load cap and sets aside anything larger', () => {
    const atCap = new Uint8Array(SETTINGS_LOAD_CAP).fill(0x61)
    atCap[0] = 0x22
    atCap[SETTINGS_LOAD_CAP - 1] = 0x22
    const ok = decide({ kind: 'present', bytes: atCap })
    expect(ok.kind === 'success' && ok.state).toBe('valid')
    expect(ok.kind === 'success' && (ok.settings as string).length).toBe(
      33554430,
    )
    expect(
      decide({ kind: 'oversized', byteLength: SETTINGS_LOAD_CAP + 1 }),
    ).toMatchObject({
      ...corruptAs('settings.json.corrupt-20261204-120000'),
      cause: 'too-large',
      originalByteLength: 33554433,
    })
  })

  it('refuses unreadable files without falling back, like CoreError', () => {
    expect(decide({ kind: 'unreadable', cause: 'denied' })).toEqual({
      kind: 'refused',
      reason: 'unreadable-denied',
      message:
        'Não foi possível ler as configurações: permissão negada. Nada foi alterado.',
    })
    expect(decide({ kind: 'unreadable', cause: 'io' })).toMatchObject({
      reason: 'unreadable-io',
    })
  })

  // Upstream accepts these as Python values; the port refuses instead of losing exactness.
  it.each([
    '{"a": NaN, "b": -Infinity}',
    '{"id": 12345678901234567890}',
    '[1e400]',
  ])('refuses %s that upstream keeps but JavaScript cannot', (text) => {
    expect(decide({ kind: 'present', bytes: bytes(text) })).toMatchObject({
      kind: 'refused',
      reason: 'unsupported-value',
    })
  })

  it('still sets aside invalid tokens that upstream also rejects', () => {
    expect(decide({ kind: 'present', bytes: bytes('[-NaN]') })).toMatchObject({
      state: 'corrupt',
      cause: 'invalid-json',
    })
  })

  it('refuses nesting past the adapter limit without planning a set-aside', () => {
    // Upstream parses 600 levels and quarantines 100000; both refuse here.
    for (const depth of [600, 100000])
      expect(
        decide({
          kind: 'present',
          bytes: bytes('['.repeat(depth) + ']'.repeat(depth)),
        }),
      ).toMatchObject({ kind: 'refused', reason: 'parse-limit' })
  })

  it('validates request shape and keeps values and paths out of messages', () => {
    const secret = '/home/someone/private/settings.json'
    const cases: [Partial<SettingsRecoveryInput>, string][] = [
      [{ fileName: secret }, 'invalid-file-name'],
      [{ fileName: '..' }, 'invalid-file-name'],
      [{ stamp: '2026-12-04' }, 'invalid-stamp'],
      [{ existingNames: [secret] }, 'invalid-existing-names'],
      [
        { existingNames: Array.from({ length: 1025 }, (_, i) => `n${i}`) },
        'invalid-existing-names',
      ],
      [{ defaultSnapshot: { when: new Date(0) } }, 'invalid-default'],
      [{ defaultSnapshot: { price: Number.NaN } }, 'invalid-default'],
    ]
    for (const [extra, reason] of cases) {
      const result = decide({ kind: 'missing' }, extra)
      expect(result).toMatchObject({ kind: 'refused', reason })
      expect(JSON.stringify(result)).not.toContain('private')
    }
    expect(
      decide({ kind: 'oversized', byteLength: SETTINGS_LOAD_CAP }),
    ).toMatchObject({ reason: 'invalid-request' })
    expect(
      decideSettingsRecovery(null as unknown as SettingsRecoveryInput),
    ).toMatchObject({ reason: 'invalid-request' })
  })

  it('leaves supplied bytes, default and names unchanged', () => {
    const data = bytes('{"a":')
    const names = ['settings.json.corrupt-20261204-120000']
    const result = decide(
      { kind: 'present', bytes: data },
      { existingNames: names },
    )
    expect(Array.from(data)).toEqual([123, 34, 97, 34, 58])
    expect(names).toEqual(['settings.json.corrupt-20261204-120000'])
    expect(defaults).toEqual({ currency: 'BRL', channels: [] })
    if (result.kind !== 'success') throw new Error('expected success')
    expect(result.settings).not.toBe(defaults)
  })
})
