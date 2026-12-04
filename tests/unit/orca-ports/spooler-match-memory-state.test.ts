// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filmatch.py
import { describe, expect, it } from 'vitest'
import {
  loadMatches,
  recall,
  recallAvailable,
  remember,
} from '../../../packages/shared/src/orca-spooler/spooler-match-memory-state'

describe('Spooler match memory', () => {
  it('loads absent snapshots and refuses stale and malformed data', () => {
    expect(loadMatches(null)).toEqual({
      ok: true,
      value: { version: 1, entries: {} },
    })
    expect(loadMatches({ version: 2, entries: {} })).toEqual({
      ok: false,
      reason: 'stale',
    })
    expect(
      loadMatches({
        version: 1,
        entries: { 'spool:2': { printers: { P: 4 } } },
      }),
    ).toEqual({ ok: false, reason: 'malformed' })
    expect(
      loadMatches({
        version: 1,
        entries: Object.fromEntries(
          Array.from({ length: 4097 }, (_, i) => [String(i), {}]),
        ),
      }),
    ).toEqual({ ok: false, reason: 'limit' })
  })
  it('recalls per key, per store, printer first, without duplicates', () => {
    expect(
      recall(
        [
          {
            version: 1,
            entries: {
              'spool:1': { default: 'shared', printers: { P: 'specific' } },
              'tag:a': { default: 'later' },
            },
          },
          {
            version: 1,
            entries: {
              'spool:1': { default: 'fallback', printers: { P: 'shared' } },
              'tag:a': { default: 'last' },
            },
          },
        ],
        ['spool:1', 'tag:a'],
        'P',
      ),
    ).toEqual({
      ok: true,
      value: ['specific', 'shared', 'fallback', 'later', 'last'],
    })
  })
  it('updates one printer and forgets only its choice without mutating the snapshot', () => {
    const store = {
      version: 1 as const,
      entries: {
        'spool:1': {
          default: 'PLA',
          printers: { A: 'red', B: 'blue' },
          updated: 1,
        },
      },
    }
    expect(remember(store, { 'spool:1': '' }, 'A', 100)).toEqual({
      ok: true,
      value: {
        version: 1,
        entries: {
          'spool:1': { default: 'PLA', printers: { B: 'blue' }, updated: 100 },
        },
      },
    })
    expect(store.entries['spool:1'].printers.A).toBe('red')
    expect(
      remember(
        { version: 1, entries: { 'spool:1': { default: 'PLA' } } },
        { 'spool:1': '' },
        '',
        101,
      ),
    ).toEqual({ ok: true, value: { version: 1, entries: {} } })
  })
  it('treats prototype-shaped keys as exact identities', () => {
    const choices = JSON.parse('{"__proto__":"PLA"}')
    const result = remember(
      { version: 1, entries: {} },
      choices,
      '__proto__',
      1,
    )
    expect(
      result.ok && recall([result.value], ['__proto__'], '__proto__'),
    ).toEqual({ ok: true, value: ['PLA'] })
  })
  it('skips stale names using the supplied facts for the current tool', () => {
    const shared = {
      version: 1 as const,
      entries: {
        'spool:1': { printers: { P: 'removed' }, default: 'PLA' },
        'spool:2': { default: 'PETG' },
      },
    }
    const local = {
      version: 1 as const,
      entries: { 'spool:1': { printers: { P: 'PLA' }, default: 'local' } },
    }
    expect(
      recallAvailable([shared, local], ['spool:1'], 'P', ['PLA', 'local']),
    ).toEqual({ ok: true, value: 'PLA' })
    expect(
      recallAvailable([shared, local], ['spool:2'], 'P', ['PETG']),
    ).toEqual({ ok: true, value: 'PETG' })
    expect(
      recallAvailable([shared, local], ['spool:1'], 'P', ['PETG']),
    ).toEqual({ ok: true, value: null })
  })
  it('matches source remember for printer and default updates', () => {
    // Expected values recorded from the source remember() on the same snapshot.
    const first = remember(
      {
        version: 1,
        entries: {
          'spool:1': {
            default: '',
            printers: { A: 'red', B: 'blue' },
            updated: 1,
          },
          'tag:x': { printers: { A: '' }, default: 'PLA' },
        },
      },
      { 'spool:1': 'green' },
      'A',
      7,
    )
    expect(first).toEqual({
      ok: true,
      value: {
        version: 1,
        entries: {
          'spool:1': { printers: { A: 'green', B: 'blue' }, updated: 7 },
          'tag:x': { printers: { A: '' }, default: 'PLA' },
        },
      },
    })
    if (!first.ok) return
    expect(Object.keys(first.value.entries['spool:1']?.printers ?? {})).toEqual(
      ['A', 'B'],
    )
    const second = remember(first.value, { 'tag:x': 'PETG' }, '', 8)
    expect(second.ok && second.value.entries['tag:x']).toEqual({
      default: 'PETG',
      printers: { A: '' },
      updated: 8,
    })
    if (!second.ok) return
    const third = remember(second.value, { 'tag:x': '' }, '', 9)
    expect(third.ok && third.value.entries['tag:x']).toEqual({
      printers: { A: '' },
      updated: 9,
    })
    expect(
      third.ok && recall([third.value], ['tag:x', 'spool:1'], 'A'),
    ).toEqual({ ok: true, value: ['green'] })
  })
  it('refuses malformed inputs and bounds lookups', () => {
    const store = { version: 1 as const, entries: {} }
    expect(recall([store], [7 as unknown as string], 'P')).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(recall([store], ['spool:1'], 'P'.repeat(1025))).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(
      recall(
        Array.from({ length: 17 }, () => store),
        Array.from({ length: 4096 }, (_, i) => `spool:${i}`),
      ),
    ).toEqual({ ok: false, reason: 'limit' })
    expect(remember(store, { 'spool:1': 'PLA' }, 'P', 1.5)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(
      recallAvailable([store], ['spool:1'], 'P', [null as unknown as string]),
    ).toEqual({ ok: false, reason: 'malformed' })
    expect(loadMatches({ version: 1, entries: {}, extra: true })).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(
      loadMatches({ version: 1, entries: { 'spool:1': { updated: '1' } } }),
    ).toEqual({ ok: false, reason: 'malformed' })
    expect(recall([], ['spool:1'], 'P')).toEqual({ ok: true, value: [] })
  })
})
