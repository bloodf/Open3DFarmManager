// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import {
  createReplayOutcomeLocks,
  replayDisplayedOutcome,
  replayMaySend,
} from '../../apps/farm/app/utils/replay-outcome'
import type { ReplayResult } from '../../apps/farm/app/utils/replay-view'

describe('replay outcome locks', () => {
  it('keeps an unknown outcome locked when the dialog is reopened', () => {
    const locks = createReplayOutcomeLocks()

    locks.record('library-item-1', { outcome: 'outcome-unknown' })

    expect(locks.get('library-item-1')).toEqual({
      outcome: 'outcome-unknown',
    })
  })

  it('keeps locks separate by library item', () => {
    const locks = createReplayOutcomeLocks()
    locks.record('library-item-1', { outcome: 'outcome-unknown' })

    expect(locks.get('library-item-2')).toBeNull()
  })

  it('clears an unknown outcome only when resolved or explicitly checked', () => {
    const locks = createReplayOutcomeLocks()
    locks.record('library-item-1', { outcome: 'outcome-unknown' })
    locks.record('library-item-1', { outcome: 'applied' })

    expect(locks.get('library-item-1')).toBeNull()

    locks.record('library-item-1', { outcome: 'outcome-unknown' })
    locks.confirmPrinterChecked('library-item-1')

    expect(locks.get('library-item-1')).toBeNull()
  })

  it('blocks a send when a lock was recorded before the click', () => {
    const locks = createReplayOutcomeLocks()
    expect(replayMaySend(locks.get('item'))).toBe(true)

    locks.record('item', { outcome: 'outcome-unknown' })

    expect(replayMaySend(locks.get('item'))).toBe(false)
    expect(replayMaySend(locks.get('other-item'))).toBe(true)
  })

  it('fails the post-admission check when a lock arrives during admission', () => {
    const locks = createReplayOutcomeLocks()
    const stillMaySend = () => replayMaySend(locks.get('item'))
    expect(stillMaySend()).toBe(true)

    locks.record('item', { outcome: 'outcome-unknown' })

    expect(stillMaySend()).toBe(false)
  })

  it('displays the held lock over an attempt that did not start', () => {
    const held: ReplayResult = { outcome: 'outcome-unknown' }
    const notStarted: ReplayResult[] = [
      { outcome: 'rejected', code: 'busy' },
      { outcome: 'not-sent', code: 'stale-selection' },
      { outcome: 'not-sent', code: 'session-handshake-failed' },
    ]
    for (const settled of notStarted) {
      expect(replayDisplayedOutcome(settled, held)).toBe(held)
      expect(replayDisplayedOutcome(settled, null)).toBe(settled)
    }
  })

  it('displays a confirmed or uncertain attempt as it settled', () => {
    const held: ReplayResult = { outcome: 'outcome-unknown', code: 'state' }
    const applied: ReplayResult = { outcome: 'applied' }
    const unknown: ReplayResult = { outcome: 'outcome-unknown' }

    expect(replayDisplayedOutcome(applied, held)).toBe(applied)
    expect(replayDisplayedOutcome(unknown, held)).toBe(unknown)
  })

  it('after reconnecting shows a held lock instead of confirming again', () => {
    const locks = createReplayOutcomeLocks()
    // No lock: the component shows the confirm-again notice.
    expect(replayMaySend(locks.get('item'))).toBe(true)

    const held: ReplayResult = { outcome: 'outcome-unknown' }
    locks.record('item', held)

    // The component displays this lock and omits the notice.
    expect(locks.get('item')).toBe(held)
    expect(replayMaySend(locks.get('item'))).toBe(false)
  })

  it("keeps another attempt's lock when an unrelated attempt is applied", () => {
    const locks = createReplayOutcomeLocks()
    const observed = locks.get('item')
    const other: ReplayResult = { outcome: 'outcome-unknown' }
    locks.record('item', other)

    locks.record('item', { outcome: 'applied' }, observed)

    expect(locks.get('item')).toBe(other)
  })

  it('releases on applied only the exact lock observed at the click', () => {
    const locks = createReplayOutcomeLocks()
    const first: ReplayResult = { outcome: 'outcome-unknown' }
    const newer: ReplayResult = { outcome: 'outcome-unknown' }
    locks.record('item', first)
    locks.record('item', newer)

    locks.record('item', { outcome: 'applied' }, first)
    expect(locks.get('item')).toBe(newer)

    locks.record('item', { outcome: 'applied' }, newer)
    expect(locks.get('item')).toBeNull()
  })

  it('keeps the legacy release for an applied result with two arguments', () => {
    const locks = createReplayOutcomeLocks()
    locks.record('item', { outcome: 'outcome-unknown' })

    locks.record('item', { outcome: 'applied' })

    expect(locks.get('item')).toBeNull()
  })

  it('never releases a lock for a refused or unsent correlated attempt', () => {
    const locks = createReplayOutcomeLocks()
    const held: ReplayResult = { outcome: 'outcome-unknown' }
    locks.record('item', held)

    locks.record('item', { outcome: 'rejected' }, held)
    locks.record('item', { outcome: 'not-sent' }, held)

    expect(locks.get('item')).toBe(held)
  })
})
