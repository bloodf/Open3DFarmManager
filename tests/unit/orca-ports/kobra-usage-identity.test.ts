// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import {
  fromDict,
  jobKey,
  key,
  printerIdent,
  toDict,
} from '../../../packages/shared/src/orca-kobra/kobra-usage-identity'

describe('Kobra usage identity', () => {
  it('normalizes source paths and printer addresses', () => {
    expect(jobKey(' /Gcodes/Dir\\Part.GCode/ ')).toBe('dir/part.gcode')
    expect(jobKey('gcodes')).toBe('gcodes')
    expect(jobKey('Gcodes/' + 'X'.repeat(4097))).toBe('x'.repeat(4097))
    expect(printerIdent(' HTTP://Printer:7125/path ')).toBe('printer:7125')
    expect(printerIdent('cloud:ABC')).toBe('cloud:abc')
  })
  it('restores and serializes a job with source defaults and slot boundaries', () => {
    const job = fromDict({
      id: 'j1',
      host: 'HTTP://Host/',
      path: '/GCODEs/Part.GCODE',
      per_slot: { '-1': 9, '0': '1.25', '31': 2, '32': 'bad' },
      bindings: { '0': '42', '99': 8 },
      created: '12.5',
      sending: { '31': '3', '32': 'bad' },
    })
    expect(key(job)).toEqual(['HTTP://Host/', 'part.gcode'])
    expect(job.restored).toBe(true)
    expect(toDict(job)).toEqual({
      id: 'j1',
      host: 'HTTP://Host/',
      path: 'part.gcode',
      per_slot: { '0': 1.25, '31': 2 },
      bindings: { '0': 42, '99': 8 },
      printer_name: '',
      others: [],
      spoolman_url: '',
      report: true,
      created: 12.5,
      armed: false,
      saw_other: false,
      retry_at: null,
      sending: { '31': 3 },
      booking: false,
    })
  })
  it('keeps truthiness and optional values from the source', () => {
    const job = fromDict({
      id: 'a',
      host: 12,
      path: 'x',
      per_slot: null,
      bindings: {},
      created: 0,
      report: 'false',
      armed: [],
      saw_other: [1],
      retry_at: '0',
      others: ['A', 2],
      booking: 1,
    })
    expect(toDict(job)).toEqual({
      id: 'a',
      host: '12',
      path: 'x',
      per_slot: {},
      bindings: null,
      printer_name: '',
      others: ['A', '2'],
      spoolman_url: '',
      report: true,
      created: 0,
      armed: false,
      saw_other: true,
      retry_at: 0,
      sending: {},
      booking: true,
    })
  })
  it('accepts a supplied id factory for an empty restored id', () => {
    const input = { id: '', host: 'h', path: 'p', per_slot: {}, created: 1 }
    expect(fromDict(input, () => 'generated').id).toBe('generated')
    expect(() => fromDict(input)).toThrow()
  })
  it('rejects missing and malformed required values', () => {
    const base = { id: 'a', host: 'h', path: 'p', per_slot: {}, created: 1 }
    expect(() => fromDict({ ...base, per_slot: { x: 1 } })).toThrow()
    expect(() => fromDict({ ...base, per_slot: { '0': 'bad' } })).toThrow()
    expect(() => fromDict({ ...base, bindings: { '0': null } })).toThrow()
    expect(() => fromDict({ ...base, created: null })).toThrow()
    expect(() =>
      fromDict({
        ...base,
        id: undefined,
        host: 'h',
        path: 'p',
        per_slot: {},
        created: 1,
        retry_at: 'bad',
      }),
    ).toThrow()
    expect(() =>
      fromDict({ host: 'h', path: 'p', per_slot: {}, created: 1 }),
    ).toThrow()
  })
})
