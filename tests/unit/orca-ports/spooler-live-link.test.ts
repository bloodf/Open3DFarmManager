// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  sameLink,
  virExt,
} from '../../../packages/shared/src/orca-spooler/spooler-live-link'

describe('Spooler live links', () => {
  it('compares all link settings except the name', () => {
    expect(
      sameLink(
        { ip: 'host', name: 'old', options: [1, { x: true }] },
        { options: [1, { x: 1 }], name: 'new', ip: 'host' },
      ),
    ).toBe(true)
    expect(sameLink({ ip: 'host' }, { ip: 'other' })).toBe(false)
    expect(sameLink({}, { name: 'new' })).toBe(true)
    expect(sameLink(null, null)).toBe(false)
    expect(sameLink({}, null)).toBe(false)
    expect(sameLink({ x: null }, {})).toBe(false)
  })
  it('selects external slots by integer id and last occurrence', () => {
    const first = { id: 254, tray_type: 'PLA' }
    const last = { id: ' +2_54 ', tray_type: 'PETG' }
    const second = { id: 255, tray_type: 'ABS' }
    expect(virExt([second, first, last])).toEqual(last)
    expect(virExt([first, second])).toEqual(first)
    expect(virExt([null, 254, { id: '254.0' }, second])).toEqual(second)
    expect(virExt([{ id: 253 }, { id: 256 }, { id: true }, {}])).toBeNull()
    expect(virExt(null)).toBeNull()
  })
})
