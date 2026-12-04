// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import { reconcileHistory } from '../../../packages/shared/src/orca-spooler/history-reconciliation'

describe('history reconciliation', () => {
  it('replaces a print with booked, nonzero rows and current spool details', () => {
    expect(
      reconcileHistory({
        history: [
          { id: 'later', time: 30, rows: [] },
          { id: 'run', time: 1, rows: [{ spool: 2, grams: 1, label: 'old' }] },
        ],
        entry: {
          id: 'run',
          time: 0,
          name: 'part',
          origin: 'server',
          rows: [
            {
              spool: 1,
              state: 'booked',
              grams: 50,
              colour: '#abcdef88',
              ws: 2,
              wp: 3,
            },
            { spool: 2, state: 'open', grams: 10 },
            { spool: 3, state: 'booked', grams: 0 },
          ],
        },
        spools: new Map([
          [
            1,
            {
              price: 20,
              initial_weight: 1000,
              filament: { material: 'PLA', multi_color_hexes: '112233,445566' },
            },
          ],
        ]),
        now: 20,
        spoolLabel: () => 'Spool 1',
      }),
    ).toEqual({
      changed: true,
      history: [
        {
          id: 'run',
          time: 20,
          name: 'part',
          printer: '',
          result: '',
          pct: null,
          origin: 'server',
          rows: [
            {
              spool: 1,
              grams: 50,
              label: 'Spool 1',
              material: 'PLA',
              colour: '112233',
              cost: 1,
              ws: 2,
              wp: 3,
            },
          ],
        },
        { id: 'later', time: 30, rows: [] },
      ],
    })
  })

  it('retains previous spool details when the spool is missing, and removes unbooked history', () => {
    const history = [
      {
        id: 'run',
        time: 1,
        rows: [
          {
            spool: 7,
            grams: 2,
            label: 'Old',
            material: 'PETG',
            colour: 'ABCDEF',
            cost: 0.5,
          },
        ],
      },
    ]
    expect(
      reconcileHistory({
        history,
        entry: { id: 'run', rows: [{ spool: 7, grams: 4, state: 'booked' }] },
        spools: new Map([[7, {}]]),
        now: 5,
        spoolLabel: () => '',
      }),
    ).toEqual({
      changed: true,
      history: [
        {
          id: 'run',
          time: 5,
          name: '',
          printer: '',
          result: '',
          pct: null,
          rows: [
            {
              spool: 7,
              grams: 4,
              label: 'Old',
              material: 'PETG',
              colour: 'ABCDEF',
              cost: 0.5,
            },
          ],
        },
      ],
    })
    expect(
      reconcileHistory({
        history,
        entry: { id: 'run', rows: [{ spool: 7, grams: 4, state: 'unknown' }] },
        spools: new Map(),
        now: 5,
        spoolLabel: () => '',
      }),
    ).toEqual({ changed: true, history: [] })
    expect(
      reconcileHistory({
        history,
        entry: { id: 'new', rows: [] },
        spools: new Map(),
        now: 5,
        spoolLabel: () => '',
      }),
    ).toEqual({ changed: false, history })
  })
})
