// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  acknowledge,
  jobKey,
  jobOptions,
  printerIdent,
  unconfirmedUse,
} from '../../../packages/shared/src/orca-kobra/kobra-usage-ack'

describe('Kobra usage acknowledgement parity', () => {
  it('normalizes paths and Kobra printer identities', () => {
    expect(jobKey(' /Gcodes\\Dir/Part.GCode/ ')).toBe('dir/part.gcode')
    expect(jobKey('gcodes')).toBe('gcodes')
    expect(jobKey('')).toBe('')
    expect(() => jobKey('x'.repeat(4097))).toThrow(RangeError)
    expect(printerIdent(' HTTP://Printer:80/path ')).toBe('printer:80')
    expect(printerIdent('cloud:ABC')).toBe('cloud:abc')
  })
  it('caps uncertain and acknowledged records, and refuses unknown or unsaved acknowledgements', () => {
    const ledger = {
      unconfirmed: Array.from({ length: 20 }, (_, id) => ({ id })),
      acknowledged: Array.from({ length: 50 }, (_, id) => ({ id })),
    }
    const added = unconfirmedUse(ledger, { id: 20, grams: 2 })
    expect(added.kind).toBe('ok')
    if (added.kind !== 'ok') throw new Error('unexpected refusal')
    expect(added.ledger.unconfirmed).toEqual([
      ...ledger.unconfirmed.slice(1),
      { id: 20, grams: 2 },
    ])
    expect(acknowledge(added.ledger, 20, 42)).toEqual({
      kind: 'ok',
      entry: { id: 20, grams: 2, acknowledged_at: 42 },
      ledger: {
        unconfirmed: ledger.unconfirmed.slice(1),
        acknowledged: [
          ...ledger.acknowledged.slice(1),
          { id: 20, grams: 2, acknowledged_at: 42 },
        ],
      },
    })
    expect(acknowledge(ledger, 99, 42)).toEqual({
      kind: 'refused',
      reason: 'unknown-id',
      ledger,
    })
    expect(acknowledge(ledger, 1, 42, false)).toEqual({
      kind: 'refused',
      reason: 'save-failed',
      ledger,
    })
    expect(acknowledge(ledger, 1, NaN)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
      ledger,
    })
  })
  it('resolves saved hosts, cloud printers, selected target and defaults', () => {
    const target = {
      ident: 'selected',
      name: 'Selected',
      saved: [
        { name: 'LAN', host: 'http://HOST:80/x', cloud: '' },
        { name: 'Cloud', host: '', cloud: 'ABC' },
      ],
      spoolmanUrl: 'spoolman',
      spoolmanReportUsage: false,
    }
    expect(jobOptions('host:123', target)).toEqual({
      printer_name: 'LAN',
      others: ['Cloud'],
      spoolman_url: 'spoolman',
      spoolman_report_usage: false,
    })
    expect(jobOptions('cloud:abc', target)).toEqual({
      printer_name: 'Cloud',
      others: ['LAN'],
      spoolman_url: 'spoolman',
      spoolman_report_usage: false,
    })
    expect(jobOptions('selected', target).printer_name).toBe('Selected')
    expect(jobOptions('unknown', target).printer_name).toBe('Anycubic Kobra X')
    expect(jobOptions('', null)).toEqual({
      printer_name: 'Anycubic Kobra X',
      others: [],
      spoolman_url: '',
      spoolman_report_usage: true,
    })
  })
})
