// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { historyLoad } from '../../../packages/shared/src/orca-spooler/history-load.ts'

describe('Spooler hist_load parity', () => {
  it('normalizes entries in order, dropping invalid entries and rows', () => {
    expect(
      historyLoad({
        kind: 'decoded',
        value: [
          null,
          {},
          { rows: 'invalid' },
          {
            id: 'first',
            rows: [
              { spool: 0, grams: 0, ws: 0, wp: 2 },
              { spool: null, grams: true, ws: 1 },
              { spool: 3, grams: '1' },
              { grams: 4 },
            ],
          },
          { id: 'empty', rows: [] },
          {
            rows: [
              {
                spool: 2,
                grams: -1.5,
                label: null,
                colour: 'blue',
                extra: 1,
                ws: false,
                wp: true,
              },
            ],
          },
        ],
      }),
    ).toEqual({
      entries: [
        {
          id: 'first',
          rows: [
            { label: '', colour: '', spool: 0, grams: 0, ws: 0, wp: 2 },
            { label: '', colour: '', spool: null, grams: true },
          ],
        },
        { id: 'empty', rows: [] },
        {
          rows: [
            {
              label: null,
              colour: 'blue',
              spool: 2,
              grams: -1.5,
              extra: 1,
              ws: false,
              wp: true,
            },
          ],
        },
      ],
      action: 'none',
    })
  })

  it('returns no entries for decoded non-lists or an empty list', () => {
    for (const value of [null, {}, '[]', 0, []]) {
      expect(historyLoad({ kind: 'decoded', value })).toEqual({
        entries: [],
        action: 'none',
      })
    }
  })

  it('distinguishes missing, invalid and unreadable source files', () => {
    expect(historyLoad({ kind: 'missing' })).toEqual({
      entries: [],
      action: 'none',
    })
    expect(historyLoad({ kind: 'invalid' })).toEqual({
      entries: [],
      action: 'keep-unreadable',
    })
    expect(historyLoad({ kind: 'unreadable' })).toEqual({
      entries: [],
      action: 'log-read-error',
    })
  })
})
