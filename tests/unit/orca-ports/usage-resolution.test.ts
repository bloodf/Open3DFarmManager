// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

import { describe, expect, it } from 'vitest'
import {
  resolveUsageObservation,
  type UsageHistoryEntry,
  type UsagePrint,
} from '../../../packages/shared/src/orca-spooler/usage-resolution'

const pending: UsagePrint = {
  id: 'run-1',
  state: 'unknown',
  name: 'Test print',
  printer: 'Test printer',
  printer_id: 'test-printer',
  result: 'complete',
  origin: 'https://inventory.example',
  pct: 100,
  rows: [
    {
      slot: 2,
      spool: 7,
      grams: 12,
      state: 'unknown',
      op: 'book',
      error: 'Connection lost',
      label: 'Black',
      material: 'PLA',
      colour: '#aa00ccff',
      ws: 0,
      wp: 0.1,
    },
  ],
}

const previous: UsageHistoryEntry = {
  id: 'run-1',
  time: 50,
  name: 'Previous print name',
  printer: '',
  result: '',
  rows: [
    {
      spool: 7,
      grams: 12,
      label: 'Previous label',
      material: 'PETG',
      colour: '223344',
      cost: 0.3,
    },
  ],
}

const now = 100

describe('usage resolution', () => {
  it.each([
    ['book', 'applied', 'booked', 'booked'],
    ['book', 'not_applied', 'open', 'pending'],
    ['undo', 'applied', 'undone', 'undone'],
    ['undo', 'not_applied', 'booked', 'booked'],
  ] as const)(
    'resolves %s with observation %s',
    (op, outcome, rowState, state) => {
      const row = {
        slot: 2,
        state: 'unknown',
        op,
        error: 'Connection lost',
      } as const
      const print = { id: 'run-1', state: 'unknown', rows: [row] } as const
      expect(
        resolveUsageObservation({
          prints: [print],
          history: [],
          observation: { run: 'run-1', slot: ' +٢ ', outcome },
          now,
        }),
      ).toEqual({
        kind: 'resolved',
        prints: [
          {
            id: 'run-1',
            state,
            rows: [{ ...row, state: rowState, error: '' }],
          },
        ],
        history: [],
      })
      expect(row).toEqual({
        slot: 2,
        state: 'unknown',
        op,
        error: 'Connection lost',
      })
    },
  )

  it.each([
    { run: 'run-1', slot: 2, outcome: 'retry' },
    { run: 'run-1', slot: 2, outcome: true },
    { run: 'missing', slot: 2, outcome: 'applied' },
    { run: 'run-1', slot: '2.0', outcome: 'applied' },
    { run: 'run-1', slot: '0x2', outcome: 'applied' },
    { run: 'run-1', slot: 3, outcome: 'applied' },
  ])('leaves records alone for %j', (observation) => {
    expect(
      resolveUsageObservation({
        prints: [pending],
        history: [],
        observation,
        now,
      }),
    ).toEqual({ kind: 'unchanged' })
  })

  it.each(['open', 'sending', 'booked', 'undone'] as const)(
    'leaves a selected %s row alone',
    (state) => {
      expect(
        resolveUsageObservation({
          prints: [{ ...pending, rows: [{ slot: 2, state }] }],
          history: [previous],
          observation: { run: pending.id, slot: 2, outcome: 'applied' },
          now,
        }),
      ).toEqual({ kind: 'unchanged' })
    },
  )

  it('keeps the print unknown while another row is sending and books only recorded grams', () => {
    const inFlight = { slot: 3, state: 'sending', spool: 8, grams: 4 } as const
    const zero = { slot: 4, state: 'booked', spool: 9, grams: 0 } as const
    const unrelated = { ...previous, id: 'run-2', time: 60 }
    const result = resolveUsageObservation({
      prints: [{ ...pending, rows: [...pending.rows, inFlight, zero] }],
      history: [unrelated],
      observation: { run: pending.id, slot: 2, outcome: 'applied' },
      now,
    })

    expect(result).toEqual({
      kind: 'resolved',
      prints: [
        {
          ...pending,
          rows: [
            { ...pending.rows[0], state: 'booked', error: '' },
            inFlight,
            zero,
          ],
        },
      ],
      history: [
        unrelated,
        {
          id: 'run-1',
          time: 100,
          name: 'Test print',
          printer: 'Test printer',
          result: 'complete',
          pct: 100,
          origin: 'https://inventory.example',
          printer_id: 'test-printer',
          rows: [
            {
              spool: 7,
              grams: 12,
              label: 'Black',
              material: 'PLA',
              colour: 'AA00CC',
              cost: null,
              ws: 0,
              wp: 0.1,
            },
          ],
        },
      ],
    })
    expect(pending.rows[0]?.state).toBe('unknown')
  })

  it('retains existing spool metadata when an undo did not apply', () => {
    const result = resolveUsageObservation({
      prints: [
        {
          ...pending,
          time: 25,
          rows: [{ slot: 2, state: 'unknown', op: 'undo', spool: 7, grams: 5 }],
        },
      ],
      history: [previous],
      observation: { run: pending.id, slot: 2, outcome: 'not_applied' },
      now,
    })
    expect(result).toMatchObject({
      kind: 'resolved',
      history: [
        {
          id: 'run-1',
          time: 25,
          rows: [
            {
              spool: 7,
              grams: 5,
              label: 'Previous label',
              material: 'PETG',
              colour: '223344',
              cost: 0.3,
            },
          ],
        },
      ],
    })
  })

  it('drops history after the final booked row is confirmed undone and ignores a duplicate observation', () => {
    const observation = { run: pending.id, slot: 2, outcome: 'applied' }
    const result = resolveUsageObservation({
      prints: [
        {
          ...pending,
          rows: [
            { slot: 2, state: 'unknown', op: 'undo', spool: 7, grams: 12 },
          ],
        },
      ],
      history: [previous],
      observation,
      now,
    })
    expect(result.kind).toBe('resolved')
    if (result.kind === 'resolved') {
      expect(result.history).toEqual([])
      expect(resolveUsageObservation({ ...result, observation, now })).toEqual({
        kind: 'unchanged',
      })
    }
  })
})
