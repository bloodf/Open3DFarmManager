// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  u1JobKey,
  u1PrinterIdent,
  u1UsageJobFromDict,
  u1UsageJobKey,
  u1UsageJobToDict,
} from '../../../packages/shared/src/orca-u1/u1-usage-identity.ts'

describe('U1 persisted usage identity', () => {
  it('normalizes paths without dropping directories and bounds inputs', () => {
    expect(u1JobKey(' /Gcodes/Dir\\Part.GCode/ ')).toEqual({
      kind: 'ok',
      value: 'dir/part.gcode',
    })
    expect(u1JobKey('gcodes/')).toEqual({ kind: 'ok', value: 'gcodes' })
    expect(u1JobKey('x'.repeat(4097))).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
  })
  it('normalizes printer host while preserving invalid addresses as the source does', () => {
    expect(
      u1PrinterIdent(' HTTPS://User:secret@U1.Example:443/u1///?q=1#x '),
    ).toEqual({ kind: 'ok', value: 'https://U1.Example:443/u1' })
    expect(u1PrinterIdent('192.168.1.5/')).toEqual({
      kind: 'ok',
      value: 'http://192.168.1.5',
    })
    expect(u1PrinterIdent('http://host:bad')).toEqual({
      kind: 'ok',
      value: 'http://host:bad',
    })
  })
  it('restores source fields, preserving sending uncertainty and unknown fields', () => {
    const decoded = u1UsageJobFromDict({
      id: 'job-1',
      host: 'U1.local',
      path: 'gcodes/Foo/Part.GCODE',
      per_head: { '0': '12.5', '4': 4 },
      bindings: { '0': '12' },
      created: '42',
      others: ['A', 7, 'B'],
      sending: { '0': '2.5' },
      booking: true,
      extension: { state: 'unknown' },
    })
    expect(decoded.kind).toBe('ok')
    if (decoded.kind !== 'ok') throw new Error('expected job')
    expect(u1UsageJobKey(decoded.value)).toEqual({
      kind: 'ok',
      value: ['U1.local', 'foo/part.gcode'],
    })
    expect(u1UsageJobToDict(decoded.value)).toEqual({
      kind: 'ok',
      value: {
        id: 'job-1',
        host: 'U1.local',
        path: 'foo/part.gcode',
        per_head: { '0': 12.5 },
        bindings: { '0': 12 },
        printer_name: '',
        spoolman_url: '',
        report: true,
        others: ['A', 'B'],
        created: 42,
        armed: false,
        saw_other: false,
        retry_at: null,
        sending: { '0': 2.5 },
        booking: true,
        extension: { state: 'unknown' },
      },
    })
    expect(u1UsageJobKey({ ...decoded.value, host: 'x'.repeat(4097) })).toEqual(
      { kind: 'refused', reason: 'limit' },
    )
    expect(
      u1UsageJobToDict({ ...decoded.value, others: Array(129).fill('x') }),
    ).toEqual({ kind: 'refused', reason: 'limit' })
    expect(
      u1UsageJobToDict({ ...decoded.value, unknown: { api_key: 'secret' } }),
    ).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(decoded.value.restored).toBe(true)
  })
  it('refuses malformed and oversized persisted data', () => {
    expect(
      u1UsageJobFromDict({
        id: 'x',
        host: 'h',
        path: 'p',
        per_head: {},
        created: 1,
        api_key: 'secret',
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(
      u1UsageJobFromDict({
        id: 'x',
        host: 'h',
        path: 'p',
        per_head: { bad: 1 },
        created: 1,
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(
      u1UsageJobFromDict({
        id: 'x',
        host: 'h',
        path: 'p',
        per_head: {},
        created: 1,
        extra: 'x'.repeat(4097),
      }),
    ).toEqual({ kind: 'refused', reason: 'limit' })
  })
})
