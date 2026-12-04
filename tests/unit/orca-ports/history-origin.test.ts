// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  histHere,
  historyEntries,
} from '../../../packages/shared/src/orca-spooler/history-origin.ts'

describe('Spooler history origin', () => {
  it('keeps legacy entries and compares trimmed URLs without trailing slashes', () => {
    const history = historyEntries([
      { id: 'legacy', rows: [] },
      { id: 'empty', origin: '', rows: [] },
      { id: 'empty-list', origin: [], rows: [] },
      { id: 'empty-object', origin: {}, rows: [] },
      { id: 'local', origin: ' https://spool.example/// ', rows: [] },
      { id: 'other', origin: 'https://other.example', rows: [] },
      { id: 'case', origin: 'https://SPOOL.example', rows: [] },
    ])
    expect(histHere(history, ' https://spool.example/ ')).toEqual([
      { id: 'legacy', rows: [] },
      { id: 'empty', origin: '', rows: [] },
      { id: 'empty-list', origin: [], rows: [] },
      { id: 'empty-object', origin: {}, rows: [] },
      { id: 'local', origin: ' https://spool.example/// ', rows: [] },
    ])
    expect(histHere(history, null)).toEqual([
      { id: 'legacy', rows: [] },
      { id: 'empty', origin: '', rows: [] },
      { id: 'empty-list', origin: [], rows: [] },
      { id: 'empty-object', origin: {}, rows: [] },
    ])
  })

  it('rejects truthy origins that cannot be normalized', () => {
    expect(() =>
      histHere(historyEntries([{ origin: 1, rows: [] }]), ''),
    ).toThrow(TypeError)
  })

  it('drops malformed entries and rows, adds defaults, and retains waste only as a pair', () => {
    expect(
      historyEntries([
        null,
        {},
        { rows: 'bad' },
        {
          id: 'print',
          rows: [
            null,
            {},
            { spool: 1 },
            { spool: 2, grams: '3' },
            { spool: 3, grams: 4, ws: 1, wp: 2, label: 'PLA' },
            { spool: 4, grams: 5, ws: 1, colour: 'abc' },
            { spool: 5, grams: 0, wp: 2 },
            { spool: null, grams: true, ws: false, wp: 0 },
          ],
        },
      ]),
    ).toEqual([
      {
        id: 'print',
        rows: [
          { spool: 3, grams: 4, ws: 1, wp: 2, label: 'PLA', colour: '' },
          { spool: 4, grams: 5, label: '', colour: 'abc' },
          { spool: 5, grams: 0, label: '', colour: '' },
          { spool: null, grams: true, ws: false, wp: 0, label: '', colour: '' },
        ],
      },
    ])
    expect(historyEntries({ rows: [] })).toEqual([])
  })
})
