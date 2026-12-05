// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it, vi } from 'vitest'
import {
  rfidKnown,
  rfidSkip,
  rfidSkipped,
  rfidSkippedCount,
  rfidUnskip,
} from '../../../packages/shared/src/orca-spooler/spooler-rfid-skips'

const tray = { tray_uuid: 'AAAAAAAA', tag_uid: 'BBBBBBBB', tray_type: 'PLA' }
const printers = [
  { id: 'p', units: new Map([[0, new Map([[0, tray]])]]), ext: null },
]

describe('Spooler RFID skips', () => {
  it('filters malformed settings and counts all string entries including duplicates', () => {
    const settings = {
      rfid_skip: { p: ['a', 3, 'a', ''], bad: 'x', empty: [] },
    }
    expect(rfidSkipped(settings)).toEqual({ p: ['a', 'a', ''], empty: [] })
    expect(rfidSkippedCount(settings)).toBe(3)
    expect(rfidSkipped({ rfid_skip: [] })).toEqual({})
    expect(rfidUnskip()).toEqual({ rfid_skip: {} })
  })
  it('validates IDs, normalizes tags, moves duplicates to the end, and keeps the newest 200', () => {
    expect(rfidSkip({}, '', 'AAAAAAAA')).toBeNull()
    expect(rfidSkip({}, 'x'.repeat(65), 'AAAAAAAA')).toBeNull()
    expect(rfidSkip({}, 'p', '00000000')).toBeNull()
    expect(rfidSkip({}, 'p', 'AAAAAAAA,BBBBBBBB')).toBeNull()
    expect(rfidSkip({}, 'p', 123)).toBeNull()
    expect(
      rfidSkip(
        { rfid_skip: { p: ['AAAAAAAA', 'old', 'AAAAAAAA'] } },
        'p',
        'aa:aa:aa:aa',
      ),
    ).toEqual({ rfid_skip: { p: ['old', 'AAAAAAAA'] } })
    expect(rfidSkip({}, 'x'.repeat(64), '["aaaaaaaa", "AAAAAAAA"]')).toEqual({
      rfid_skip: { ['x'.repeat(64)]: ['AAAAAAAA'] },
    })
    const previous = Array.from({ length: 200 }, (_, i) => String(i))
    expect(
      rfidSkip({ rfid_skip: { p: previous } }, 'p', 'AAAAAAAA')?.rfid_skip.p,
    ).toEqual([...previous.slice(1), 'AAAAAAAA'])
    expect(
      rfidSkip({}, '__proto__', 'AAAAAAAA')?.rfid_skip['__proto__'],
    ).toEqual(['AAAAAAAA'])
  })
  it('reads archived tags only for unskipped unknown offers', () => {
    const archivedTags = vi.fn(() => new Set(['AAAAAAAA']))
    const base = {
      data: [],
      withArchived: false,
      printers,
      settings: {},
      archivedTags,
    }
    expect(rfidKnown(base)).toEqual({
      rfid_known: new Set(['AAAAAAAA']),
      rfid_checked: new Set(['AAAAAAAA']),
      archivedError: null,
    })
    expect(archivedTags).toHaveBeenCalledTimes(1)
    archivedTags.mockClear()
    expect(
      rfidKnown({ ...base, settings: { rfid_skip: { p: ['BBBBBBBB'] } } })
        .rfid_checked,
    ).toEqual(new Set())
    expect(archivedTags).not.toHaveBeenCalled()
    expect(
      rfidKnown({
        ...base,
        data: [{ extra: { tag: 'BBBBBBBB', other: 'CCCCCCCC' } }],
      }).rfid_known,
    ).toEqual(new Set(['BBBBBBBB']))
    expect(archivedTags).not.toHaveBeenCalled()
  })
  it('includes archived records when requested and suppresses offers on read failure', () => {
    const error = new Error('offline')
    const archivedTags = vi.fn((): Set<string> => {
      throw error
    })
    const base = {
      data: [{ archived: true, tags: 'CCCCCCCC' }],
      withArchived: false,
      printers,
      settings: {},
      archivedTags,
    }
    expect(rfidKnown(base)).toEqual({
      rfid_known: new Set(),
      rfid_checked: new Set(),
      archivedError: error,
    })
    expect(rfidKnown({ ...base, withArchived: true })).toEqual({
      rfid_known: new Set(['CCCCCCCC']),
      rfid_checked: new Set(['AAAAAAAA']),
      archivedError: null,
    })
    expect(archivedTags).toHaveBeenCalledTimes(1)
  })
})
