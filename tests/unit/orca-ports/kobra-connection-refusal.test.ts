// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  kobraConnectionReason,
  kobraConnectionRefused,
  kobraConnectionView,
  selectKobraTls,
} from '../../../packages/shared/src/orca-kobra/kobra-connection-refusal.ts'

describe('Kobra connection observations', () => {
  it('uses the saved certificate first and falls back to the bundled one', () => {
    expect(selectKobraTls({ saved: 'valid', bundled: 'invalid' })).toEqual({
      kind: 'selected',
      source: 'saved',
    })
    expect(selectKobraTls({ saved: 'invalid', bundled: 'valid' })).toEqual({
      kind: 'selected',
      source: 'bundled',
    })
    expect(selectKobraTls({ saved: 'missing', bundled: 'missing' })).toEqual({
      kind: 'no-certificate',
      reason: 'missing',
    })
    expect(selectKobraTls({ saved: 'invalid', bundled: 'invalid' })).toEqual({
      kind: 'no-certificate',
      reason: 'bundled-invalid',
    })
  })
  it('matches the source refusal substrings and bounds input', () => {
    for (const text of [
      'Connection REFUSED',
      '[Errno 61]',
      '[Errno 111]',
      '[Errno 10061]',
    ])
      expect(kobraConnectionRefused(text)).toEqual({
        kind: 'classified',
        refused: true,
      })
    for (const text of ['', 'errno 111', 'errno 1110]', 'timed out'])
      expect(kobraConnectionRefused(text)).toEqual({
        kind: 'classified',
        refused: false,
      })
    expect(kobraConnectionRefused('x'.repeat(4096))).toEqual({
      kind: 'classified',
      refused: false,
    })
    expect(kobraConnectionRefused('x'.repeat(4097))).toEqual({
      kind: 'invalid-input',
    })
    expect(kobraConnectionRefused(null)).toEqual({ kind: 'invalid-input' })
  })
  it('prioritizes permission denial and distinguishes HTTP refusal', () => {
    expect(
      kobraConnectionReason({
        host: 'printer',
        message: 'refused',
        code: 'denied',
        http: true,
      }),
    ).toEqual({ kind: 'denied' })
    expect(
      kobraConnectionReason({
        host: 'printer',
        message: 'refused',
        http: true,
        origin: 'saved',
      }),
    ).toEqual({ kind: 'http-refused', host: 'printer', origin: 'saved' })
    expect(
      kobraConnectionReason({ host: 'printer', message: 'refused' }),
    ).toEqual({ kind: 'other', message: 'refused' })
    expect(
      kobraConnectionReason({
        host: 'printer',
        message: 'timeout',
        permissionError: true,
      }),
    ).toEqual({ kind: 'denied' })
  })
  it('copies unknown data and derives the source state without changing units', () => {
    const fields = {
      kobra_state: 'checking',
      elapsed_s: 42,
      extra: { values: [1, 'x'] },
    }
    const result = kobraConnectionView({
      fields,
      connected: true,
      inJob: true,
      errorEnd: false,
    })
    expect(result).toEqual({
      kind: 'view',
      value: {
        kobra_state: 'checking',
        elapsed_s: 42,
        extra: { values: [1, 'x'] },
        connected: true,
        state: 'printing',
        preparing: true,
      },
    })
    fields.extra.values.push('later')
    expect(result).toEqual({
      kind: 'view',
      value: {
        kobra_state: 'checking',
        elapsed_s: 42,
        extra: { values: [1, 'x'] },
        connected: true,
        state: 'printing',
        preparing: true,
      },
    })
  })
  it('handles offline, unknown job, error end and oversized views', () => {
    expect(
      kobraConnectionView({
        fields: { kobra_state: '' },
        connected: true,
        inJob: false,
        errorEnd: false,
      }),
    ).toEqual({
      kind: 'view',
      value: {
        kobra_state: '',
        connected: true,
        state: 'busy',
        preparing: false,
      },
    })
    expect(
      kobraConnectionView({
        fields: { kobra_state: 'mystery' },
        connected: true,
        inJob: true,
        errorEnd: false,
      }),
    ).toEqual({
      kind: 'view',
      value: {
        kobra_state: 'mystery',
        connected: true,
        state: 'printing',
        preparing: true,
      },
    })
    expect(
      kobraConnectionView({
        fields: { kobra_state: 'stoped' },
        connected: true,
        inJob: false,
        errorEnd: true,
      }),
    ).toEqual({
      kind: 'view',
      value: {
        kobra_state: 'stoped',
        connected: true,
        state: 'error',
        preparing: false,
      },
    })
    expect(
      kobraConnectionView({
        fields: { kobra_state: 'printing' },
        connected: false,
        inJob: true,
        errorEnd: false,
      }),
    ).toEqual({
      kind: 'view',
      value: {
        kobra_state: 'printing',
        connected: false,
        state: 'offline',
        preparing: false,
      },
    })
    expect(
      kobraConnectionView({
        fields: { kobra_state: '', extra: 'x'.repeat(65536) },
        connected: true,
        inJob: false,
        errorEnd: false,
      }),
    ).toEqual({ kind: 'invalid-input' })
  })
})
