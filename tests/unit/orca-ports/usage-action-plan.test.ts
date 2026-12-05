// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

import { describe, expect, it } from 'vitest'
import {
  planUsageAction,
  usageActionNotice,
} from '../../../packages/shared/src/orca-spooler/usage-action-plan'

describe('usage action dispatch', () => {
  it.each([
    ['ask', 'ask'],
    ['auto', 'auto'],
    ['off', 'off'],
    ['AUTO', 'ask'],
    ['', 'ask'],
    [null, 'ask'],
    [0, 'ask'],
  ] as const)('uses mode %j as %s', (mode, expected) => {
    expect(planUsageAction({ type: 'usage_mode', mode })).toEqual({
      kind: 'mode',
      mode: expected,
      sync: true,
    })
  })

  it('plans a stale check before booking and preserves rows', () => {
    expect(
      planUsageAction({ type: 'usage_book', run: 'r1', rows: [0, 2] }),
    ).toEqual({ kind: 'book', run: 'r1', rows: [0, 2], checkStale: true })
    expect(planUsageAction({ type: 'usage_book' })).toEqual({
      kind: 'book',
      run: '',
      rows: undefined,
      checkStale: true,
    })
  })

  it.each([null, false, 0, '', [], {}] as const)(
    'defaults a falsey run %j',
    (run) => {
      expect(planUsageAction({ type: 'usage_undo', run })).toEqual({
        kind: 'undo',
        run: '',
      })
    },
  )

  it('passes resolution values without interpreting them', () => {
    expect(
      planUsageAction({
        type: 'usage_resolve',
        run: 12,
        slot: '02',
        outcome: 'unknown',
      }),
    ).toEqual({ kind: 'resolve', run: '12', slot: '02', outcome: 'unknown' })
    expect(planUsageAction({ type: 'usage_resolve', run: true })).toEqual({
      kind: 'resolve',
      run: 'True',
      slot: undefined,
      outcome: undefined,
    })
    expect(planUsageAction({ type: 'usage_undo', run: ['x', null] })).toEqual({
      kind: 'undo',
      run: "['x', None]",
    })
  })

  it('does nothing for an unknown action', () => {
    expect(planUsageAction({ type: 'retry' })).toEqual({ kind: 'none' })
    expect(planUsageAction({})).toEqual({ kind: 'none' })
  })

  it('selects notices for success, stale data, and both handled errors', () => {
    expect(usageActionNotice({ kind: 'ok' })).toBe('')
    expect(usageActionNotice({ kind: 'ok', notice: 'booked' })).toBe('booked')
    expect(usageActionNotice({ kind: 'stale', notice: 'stale list' })).toBe(
      'stale list',
    )
    expect(usageActionNotice({ kind: 'os_error', notice: 'save failed' })).toBe(
      'save failed',
    )
    expect(usageActionNotice({ kind: 'not_sent', message: 'not sent' })).toBe(
      'not sent',
    )
  })
})
