// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  prunePrinterCodes,
  readPrinterCodes,
  savePrinterCode,
  writePrinterCodes,
} from '../../../packages/shared/src/orca-spooler/spooler-printer-codes'

describe('spooler printer code reconciliation', () => {
  it('reads scalar values and handles absent, malformed, and non-object documents', () => {
    expect(
      readPrinterCodes({
        kind: 'text',
        text: '{"a:one":"abc","b:two":true,"b:three":null}',
      }),
    ).toEqual({
      kind: 'ok',
      codes: [
        ['a:one', 'abc'],
        ['b:two', 'True'],
        ['b:three', 'None'],
      ],
    })
    expect(
      readPrinterCodes({ kind: 'text', text: '{"10":"first","2":"second"}' }),
    ).toEqual({
      kind: 'ok',
      codes: [
        ['10', 'first'],
        ['2', 'second'],
      ],
    })
    expect(readPrinterCodes({ kind: 'missing' })).toEqual({
      kind: 'ok',
      codes: [],
    })
    expect(readPrinterCodes({ kind: 'text', text: '{' })).toEqual({
      kind: 'ok',
      codes: [],
    })
    expect(readPrinterCodes({ kind: 'text', text: '[]' })).toEqual({
      kind: 'ok',
      codes: [],
    })
    expect(readPrinterCodes({ kind: 'text', text: '{"a":1.0}' })).toEqual({
      kind: 'refused',
      reason: 'unsupported-value',
    })
    expect(readPrinterCodes({ kind: 'text', text: '{"a":[]}' })).toEqual({
      kind: 'ok',
      codes: [['a', '[]']],
    })
    expect(
      readPrinterCodes({
        kind: 'text',
        text: '{"n":42,"nested":[true,null,"hello",{"key":-2}]}',
      }),
    ).toEqual({
      kind: 'ok',
      codes: [
        ['n', '42'],
        ['nested', "[True, None, 'hello', {'key': -2}]"],
      ],
    })
    expect(
      readPrinterCodes({ kind: 'text', text: '{"a":{"2":true,"1":false}}' }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readPrinterCodes({ kind: 'text', text: '{"a":9007199254740992}' }),
    ).toEqual({ kind: 'refused', reason: 'unsupported-value' })
    expect(
      readPrinterCodes({ kind: 'text', text: ' '.repeat(262145) }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large' })
  })
  it('sets and deletes only a configured printer code using its source rules', () => {
    const codes = [
      ['other:p', 'keep'],
      ['local:p', 'old'],
    ] as const
    expect(
      savePrinterCode({
        codes,
        source: 'local',
        printers: [{ id: 'p' }],
        printerId: 'p',
        code: ' a b\nc ',
      }),
    ).toEqual({
      kind: 'updated',
      codes: [
        ['other:p', 'keep'],
        ['local:p', 'abc'],
      ],
    })
    expect(
      savePrinterCode({
        codes,
        source: 'local',
        printers: [{ id: 'p', type: 'prusalink' }],
        printerId: 'p',
        code: ' a b\n ',
      }),
    ).toEqual({
      kind: 'updated',
      codes: [
        ['other:p', 'keep'],
        ['local:p', 'a b'],
      ],
    })
    expect(
      savePrinterCode({
        codes,
        source: 'local',
        printers: [{ id: 'p' }],
        printerId: 'p',
        code: ' \n',
      }),
    ).toEqual({ kind: 'updated', codes: [['other:p', 'keep']] })
    expect(
      savePrinterCode({
        codes,
        source: 'local',
        printers: [],
        printerId: 'p',
        code: 'new',
      }),
    ).toEqual({ kind: 'unknown-printer', codes })
    expect(
      savePrinterCode({
        codes: [],
        source: 'local',
        printers: [{ id: 'p' }],
        printerId: 'p',
        code: 'x'.repeat(33),
      }),
    ).toEqual({ kind: 'updated', codes: [['local:p', 'x'.repeat(32)]] })
  })
  it('prunes only the current source and retains unread automatic discoveries', () => {
    const codes = [
      ['else:old', '1'],
      ['home:online', '2'],
      ['home:offline', '3'],
      ['home:auto-new', '4'],
    ] as const
    const printers = [{ id: 'online', ip: '127.0.0.1' }, { id: 'offline' }]
    expect(
      prunePrinterCodes({
        codes,
        source: 'home',
        printers,
        autoPrintersRead: false,
      }),
    ).toEqual({
      kind: 'updated',
      codes: [
        ['else:old', '1'],
        ['home:online', '2'],
        ['home:auto-new', '4'],
      ],
    })
    expect(
      prunePrinterCodes({
        codes,
        source: 'home',
        printers,
        autoPrintersRead: true,
      }),
    ).toEqual({
      kind: 'updated',
      codes: [
        ['else:old', '1'],
        ['home:online', '2'],
      ],
    })
  })
  it('serializes ordered entries and refuses ambiguous duplicates', () => {
    expect(
      writePrinterCodes([
        ['z:p', 'a"b'],
        ['a:p', 'x'],
      ]),
    ).toEqual({ kind: 'ok', json: '{"z:p":"a\\"b","a:p":"x"}' })
    expect(
      writePrinterCodes([
        ['a', '1'],
        ['a', '2'],
      ]),
    ).toEqual({ kind: 'refused', reason: 'duplicate-key' })
  })
})
