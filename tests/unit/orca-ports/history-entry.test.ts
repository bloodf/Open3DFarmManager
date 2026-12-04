// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  historyEntry,
  historyHere,
} from '../../../packages/shared/src/orca-spooler/history-entry.ts'

describe('Spooler history entry parity', () => {
  it('rejects entries without a rows list', () => {
    expect([
      historyEntry(null),
      historyEntry([]),
      historyEntry({ rows: {} }),
    ]).toEqual([null, null, null])
  })

  it('retains entry fields and only rows with a spool and numeric grams', () => {
    expect(
      historyEntry({
        id: 'old',
        origin: ' HTTP://example/ ',
        rows: [
          null,
          { grams: 2 },
          { spool: 1, grams: '2' },
          { spool: null, grams: 0, extra: 'kept' },
          { spool: 3, grams: true, label: null, colour: 'red' },
        ],
      }),
    ).toEqual({
      id: 'old',
      origin: ' HTTP://example/ ',
      rows: [
        { label: '', colour: '', spool: null, grams: 0, extra: 'kept' },
        { label: null, colour: 'red', spool: 3, grams: true },
      ],
    })
  })

  it('retains both waste values only when both are numbers', () => {
    expect(
      historyEntry({
        rows: [
          { spool: 1, grams: 4, ws: 0, wp: 0.5 },
          { spool: 2, grams: 4, ws: 0 },
          { spool: 3, grams: 4, ws: '1', wp: 2 },
          { spool: 4, grams: 4, ws: false, wp: true },
        ],
      }),
    ).toEqual({
      rows: [
        { label: '', colour: '', spool: 1, grams: 4, ws: 0, wp: 0.5 },
        { label: '', colour: '', spool: 2, grams: 4 },
        { label: '', colour: '', spool: 3, grams: 4 },
        { label: '', colour: '', spool: 4, grams: 4, ws: false, wp: true },
      ],
    })
  })
})

describe('Spooler history origin selection', () => {
  it('keeps legacy entries and matches URLs after trimming whitespace and trailing slashes', () => {
    const entries = [
      { id: 'legacy', rows: [] },
      { id: 'empty', origin: '', rows: [] },
      { id: 'same', origin: ' https://spoolman.local/// ', rows: [] },
      { id: 'other', origin: 'https://other.local', rows: [] },
      { id: 'case', origin: 'https://SPOOLMAN.local', rows: [] },
    ]
    expect(historyHere(entries, ' https://spoolman.local/ ')).toEqual([
      { id: 'legacy', rows: [] },
      { id: 'empty', origin: '', rows: [] },
      { id: 'same', origin: ' https://spoolman.local/// ', rows: [] },
    ])
  })

  it('keeps legacy entries when the configured URL is absent', () => {
    expect(
      historyHere(
        [
          { id: 'legacy' },
          { id: 'blank', origin: ' / ' },
          { id: 'other', origin: 'https://spoolman.local' },
        ],
        null,
      ),
    ).toEqual([{ id: 'legacy' }, { id: 'blank', origin: ' / ' }])
  })
})
