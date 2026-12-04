// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  acknowledge,
  addRememberedJob,
  identifyLegacyUse,
  jobKey,
  printerIdent,
  rememberJob,
  unconfirmedUse,
} from '../../../packages/shared/src/orca-u1/u1-usage-ack.ts'

describe('U1 usage reconciliation', () => {
  it('normalizes filenames and printer identity', () => {
    expect(jobKey(' /Gcodes\\Dir/Part.GCode/ ')).toBe('dir/part.gcode')
    expect(printerIdent(' HTTPS://user:pass@U1.example/u1/?x=1 ')).toBe(
      'https://U1.example/u1',
    )
    expect(printerIdent('invalid:abc')).toBe('invalid:abc')
  })
  it('keeps stable identities for legacy records', () => {
    expect(identifyLegacyUse({ job: 'job-2', head: 1, grams: 5 })).toEqual({
      job: 'job-2',
      head: 1,
      grams: 5,
      id: 'job-2:1',
      at: null,
    })
    expect(identifyLegacyUse({ head: 0 })).toEqual({
      head: 0,
      id: 'legacy:0',
      at: null,
    })
  })
  it('retains unknown fields and removes only the first matching entry', () => {
    const ledger = {
      unconfirmed: [
        { id: 'j:0', grams: 2, extra: 'keep' },
        { id: 'j:0', grams: 4 },
      ],
      acknowledged: [],
    }
    expect(acknowledge(ledger, 'j:0', 42)).toEqual({
      kind: 'ok',
      entry: { id: 'j:0', grams: 2, extra: 'keep', acknowledged_at: 42 },
      ledger: {
        unconfirmed: [{ id: 'j:0', grams: 4 }],
        acknowledged: [
          { id: 'j:0', grams: 2, extra: 'keep', acknowledged_at: 42 },
        ],
      },
    })
    expect(acknowledge(ledger, 'missing', 42)).toEqual({
      kind: 'refused',
      reason: 'unknown-id',
      ledger,
    })
    expect(acknowledge(ledger, 'j:0', 42, false)).toEqual({
      kind: 'refused',
      reason: 'save-failed',
      ledger,
    })
  })
  it('keeps the newest uncertain records in order', () => {
    const ledger = {
      unconfirmed: Array.from({ length: 20 }, (_, id) => ({ id })),
      acknowledged: [],
    }
    expect(unconfirmedUse(ledger, { id: 20 })).toEqual({
      kind: 'ok',
      entry: { id: 20 },
      ledger: {
        unconfirmed: Array.from({ length: 20 }, (_, id) => ({ id: id + 1 })),
        acknowledged: [],
      },
    })
    expect(acknowledge(ledger, 1, NaN)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
      ledger,
    })
  })
  it('replaces a pending job but keeps an older retry for the same file', () => {
    const old = {
      id: 'old',
      host: 'u1',
      path: 'a',
      perHead: { 0: 2 },
      bindings: null,
      printerName: '',
      spoolmanUrl: 's',
      report: true,
      others: [],
      created: 1,
    }
    const current = { ...old, id: 'new', created: 2 }
    expect(
      addRememberedJob(
        [
          { key: 'retry', job: old },
          { key: 'pending', job: old },
        ],
        current,
      ),
    ).toEqual({
      kind: 'ok',
      jobs: [
        { key: 'retry', job: old },
        { key: 'pending', job: current },
      ],
      replaced: old,
      evicted: null,
    })
    expect(addRememberedJob([], current)).toEqual({
      kind: 'ok',
      jobs: [{ key: 'pending', job: current }],
      replaced: null,
      evicted: null,
    })
    const jobs = Array.from({ length: 200 }, (_, i) => ({
      key: 'retry' as const,
      job: { ...old, id: String(i), created: i },
    }))
    const result = addRememberedJob(jobs, current)
    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.evicted).toEqual({
        key: 'retry',
        job: { ...old, id: '0', created: 0 },
      })
      expect(result.jobs.length).toBe(200)
      expect(result.jobs[199]).toEqual({ key: 'pending', job: current })
    }
  })
  it('rejects oversized inputs and retains the ledger on save failure', () => {
    const ledger = { unconfirmed: [{ id: 'a' }], acknowledged: [{ id: 'old' }] }
    expect(acknowledge(ledger, 'x'.repeat(4097), 1)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
      ledger,
    })
    expect(() => jobKey('x'.repeat(4097))).toThrow(RangeError)
    expect(() => printerIdent('x'.repeat(4097))).toThrow(RangeError)
  })
  it('plans grams per mapped head without sending anything', () => {
    const input = {
      filename: 'gcodes/Part.gcode',
      host: 'u1.local/',
      jobId: 'job-1',
      created: 10,
      mapping: { 0: 1, 1: 1 },
      filaments: [
        { index: 0, weight: 2 },
        { index: 1, weight: 3 },
      ],
      target: {
        ident: 'http://u1.local',
        name: 'U1',
        others: ['U2'],
        spoolmanUrl: 'spoolman',
        report: true,
        firmware: 'stock' as const,
        bindings: { 1: 9 },
      },
    }
    expect(rememberJob(input)).toEqual({
      kind: 'remember',
      job: {
        id: 'job-1',
        host: 'http://u1.local',
        path: 'part.gcode',
        perHead: { 1: 5 },
        bindings: { 1: 9 },
        printerName: 'U1',
        spoolmanUrl: 'spoolman',
        report: true,
        others: ['U2'],
        created: 10,
      },
    })
    expect(
      rememberJob({
        ...input,
        target: { ...input.target, firmware: 'extended' },
      }),
    ).toEqual({ kind: 'refused', reason: 'extended-firmware' })
    expect(
      rememberJob({ ...input, filaments: [{ index: 0, weight: Infinity }] }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
})
