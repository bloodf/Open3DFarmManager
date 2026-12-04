// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  kobraTaskName,
  readKobraSetupAnswer,
  KOBRA_SETUP_MAX_TEXT,
  type KobraSetupInput,
} from '../../../packages/shared/src/orca-kobra/kobra-task-name'

describe('Kobra print setup', () => {
  const setup: KobraSetupInput = {
    answer: {},
    filaments: [{ index: 0, type: 'PLA' }],
    slots: [{ boxId: 0, boxPosition: 0, index: 1, status: 5, type: 'PLA' }],
    mode: 'ace_direct',
    trays: { 0: 1 },
    options: [
      { key: 'timelapse', on: true, lock: 'unsupported' },
      { key: 'auto_leveling', on: true, lock: null },
    ],
    autoFeed: true,
  }
  it('normalizes printable names and preserves fallback', () => {
    expect(kobraTaskName('  part\tA\n  B  ', 'fallback')).toBe('partA B')
    expect(kobraTaskName('\n\t', 'fallback')).toBe('fallback')
    expect(kobraTaskName('😀'.repeat(121), 'fallback')).toBe('😀'.repeat(120))
    expect(() =>
      kobraTaskName('x'.repeat(KOBRA_SETUP_MAX_TEXT + 1), ''),
    ).toThrow(RangeError)
  })
  it('returns a plan with locked options and explicit answers', () => {
    expect(
      readKobraSetupAnswer({
        ...setup,
        answer: {
          name: 'Part',
          options: { auto_leveling: false, timelapse: true },
          auto_feed: false,
          remember: true,
        },
      }),
    ).toEqual({
      kind: 'plan',
      trays: { 0: 1 },
      task: { timelapse: false, auto_leveling: false },
      autoFeed: false,
      name: 'Part',
      remember: true,
    })
  })
  it('refuses cancellation, missing slots, and a different material family', () => {
    expect(readKobraSetupAnswer({ ...setup, answer: null })).toEqual({
      kind: 'cancelled',
    })
    expect(
      readKobraSetupAnswer({ ...setup, answer: { trays: { 0: -1 } } }),
    ).toEqual({ kind: 'refused', reason: 'no-usable-slot', filament: 0 })
    expect(
      readKobraSetupAnswer({
        ...setup,
        slots: [{ ...setup.slots[0]!, type: 'PETG' }],
      }),
    ).toEqual({ kind: 'refused', reason: 'material', filament: 0 })
  })
  it('requires the exact material warning acknowledgement for the chosen slot', () => {
    const variant = {
      ...setup,
      slots: [{ ...setup.slots[0]!, type: 'PLA SILK' }],
    }
    expect(readKobraSetupAnswer(variant)).toEqual({
      kind: 'refused',
      reason: 'warnings-unconfirmed',
    })
    expect(
      readKobraSetupAnswer({
        ...variant,
        answer: { acknowledged: ['variant:0:2'] },
      }),
    ).toEqual({ kind: 'refused', reason: 'warnings-unconfirmed' })
    expect(
      readKobraSetupAnswer({
        ...variant,
        answer: { acknowledged: ['variant:0:1'] },
        autoFeed: null,
      }),
    ).toEqual({
      kind: 'plan',
      trays: { 0: 1 },
      task: { timelapse: false, auto_leveling: true },
      autoFeed: null,
      name: null,
      remember: null,
    })
  })
  it('ignores malformed tray choices and rejects oversized names', () => {
    expect(
      readKobraSetupAnswer({
        ...setup,
        answer: { trays: { 0: true, 2: 5 }, name: 8 },
      }),
    ).toEqual({
      kind: 'plan',
      trays: { 0: 1 },
      task: { timelapse: false, auto_leveling: true },
      autoFeed: true,
      name: null,
      remember: null,
    })
    expect(
      readKobraSetupAnswer({
        ...setup,
        answer: { name: 'x'.repeat(KOBRA_SETUP_MAX_TEXT + 1) },
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
  it('rejects oversized acknowledgement and lock strings', () => {
    expect(
      readKobraSetupAnswer({
        ...setup,
        answer: { acknowledged: ['x'.repeat(KOBRA_SETUP_MAX_TEXT + 1)] },
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      readKobraSetupAnswer({
        ...setup,
        options: [
          {
            key: 'timelapse',
            on: true,
            lock: 'x'.repeat(KOBRA_SETUP_MAX_TEXT + 1),
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
  it('refuses objects with too many inherited enumerable properties', () => {
    const inherited = Object.fromEntries(
      Array.from({ length: 257 }, (_, i) => [`key${i}`, true]),
    )
    const value: unknown = Object.create(inherited)
    expect(
      readKobraSetupAnswer({ ...setup, answer: { cancelled: value } }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      readKobraSetupAnswer({ ...setup, answer: { trays: value } }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      readKobraSetupAnswer({
        ...setup,
        answer: { options: { auto_leveling: value } },
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
})
