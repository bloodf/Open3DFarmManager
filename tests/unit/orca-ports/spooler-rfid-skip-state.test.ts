// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  rfidSkip,
  rfidSkipped,
  rfidSkippedCount,
  rfidUnskip,
} from '../../../packages/shared/src/orca-spooler/spooler-rfid-skips'

describe('Spooler RFID skip snapshots', () => {
  it('filters invalid values and counts duplicates without changing the caller snapshot', () => {
    const settings = {
      rfid_skip: { printer: ['A', 3, 'A', ''], invalid: null },
    }
    expect(rfidSkipped(settings)).toEqual({ printer: ['A', 'A', ''] })
    expect(rfidSkippedCount(settings)).toBe(3)
    expect(rfidSkipped(null)).toEqual({})
    expect(rfidSkipped({ rfid_skip: [] })).toEqual({})
    expect(settings.rfid_skip.printer).toEqual(['A', 3, 'A', ''])
  })

  it('preserves printer identity, normalizes a single tag, and moves it to the end', () => {
    const settings = {
      rfid_skip: { p: ['AAAAAAAA', 'old', 'AAAAAAAA'], P: ['other'] },
    }
    expect(rfidSkip(settings, 'p', 'aa:aa:aa:aa')).toEqual({
      rfid_skip: { p: ['old', 'AAAAAAAA'], P: ['other'] },
    })
    expect(settings.rfid_skip.p).toEqual(['AAAAAAAA', 'old', 'AAAAAAAA'])
    expect(rfidSkip({}, '__proto__', 'AAAAAAAA')).toEqual({
      rfid_skip: { ['__proto__']: ['AAAAAAAA'] },
    })
  })

  it('rejects invalid identities and retains the newest 200 entries', () => {
    expect(rfidSkip({}, '', 'AAAAAAAA')).toBeNull()
    expect(rfidSkip({}, 'x'.repeat(65), 'AAAAAAAA')).toBeNull()
    expect(rfidSkip({}, 'p', 123)).toBeNull()
    expect(rfidSkip({}, 'p', '00000000')).toBeNull()
    expect(rfidSkip({}, 'p', 'AAAAAAAA,BBBBBBBB')).toBeNull()
    expect(rfidSkip({}, 'x'.repeat(64), 'aaaaaaaa')).toEqual({
      rfid_skip: { ['x'.repeat(64)]: ['AAAAAAAA'] },
    })
    const previous = Array.from({ length: 200 }, (_, index) => String(index))
    expect(rfidSkip({ rfid_skip: { p: previous } }, 'p', 'BBBBBBBB')).toEqual({
      rfid_skip: { p: [...previous.slice(1), 'BBBBBBBB'] },
    })
  })

  it('unskips all printers with an empty settings patch', () => {
    expect(rfidUnskip()).toEqual({ rfid_skip: {} })
    expect(rfidSkippedCount(rfidUnskip())).toBe(0)
  })
})
