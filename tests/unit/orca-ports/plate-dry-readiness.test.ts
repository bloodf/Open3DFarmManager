import { describe, expect, it } from 'vitest'
import { plateDryReadiness } from '../../../packages/shared/src/orca-spooler/plate-dry-readiness'

const input = {
  today: '2026-12-04',
  spool: { id: 12, material: 'PETG HF', dried: '"2026-11-01T12:00:00Z"' },
  thresholds: { PET: 7, PETG: 30 },
  configuredSlots: [null, '12'],
  liveTrays: [],
  slot: { preset: 'PETG Basic @printer', material: 'PETG', colour: 'Blue' },
  name: null,
  slots: [1, 3],
}

describe('plate drying observations', () => {
  it('uses the longest material prefix and reports elapsed days and loaded identity', () => {
    expect(plateDryReadiness(input)).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'reminder',
      days: 33,
      message: 'PETG Basic Blue (slots 1 and 3) was last dried 33 days ago.',
    })
  })
  it('treats missing and malformed drying history as unknown', () => {
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: null },
        configuredSlots: [],
        liveTrays: null,
        slots: [2],
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'unknown',
      dryness: 'unknown',
      days: null,
      message: 'PETG Basic Blue (slot 2) has no drying date.',
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: 'not-json' },
        configuredSlots: [],
        liveTrays: [],
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'not-loaded',
      dryness: 'unknown',
      days: null,
      message: 'PETG Basic Blue (slots 1 and 3) has no drying date.',
    })
  })
  it('compares exact string identities and includes live tray IDs', () => {
    expect(
      plateDryReadiness({
        ...input,
        configuredSlots: ['012'],
        liveTrays: [12],
        spool: { ...input.spool, dried: '"2026-12-03"' },
        thresholds: { PETG: 1 },
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'within-limit',
      days: 1,
      message: null,
    })
    expect(
      plateDryReadiness({
        ...input,
        configuredSlots: ['012'],
        liveTrays: [],
        thresholds: {},
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'not-loaded',
      dryness: 'no-reminder',
      days: 33,
      message: null,
    })
  })
  it('ignores numeric zero in configured slots but accepts it in live trays', () => {
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, id: 0 },
        configuredSlots: [0],
        liveTrays: [],
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'not-loaded',
      dryness: 'reminder',
      days: 33,
      message: 'PETG Basic Blue (slots 1 and 3) was last dried 33 days ago.',
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, id: 0 },
        configuredSlots: [],
        liveTrays: [0],
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'reminder',
      days: 33,
      message: 'PETG Basic Blue (slots 1 and 3) was last dried 33 days ago.',
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, id: '0' },
        configuredSlots: ['0'],
        liveTrays: [],
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'reminder',
      days: 33,
      message: 'PETG Basic Blue (slots 1 and 3) was last dried 33 days ago.',
    })
  })
  it('warns only beyond the threshold and treats invalid dates as unknown', () => {
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: '"2026-12-03"' },
        thresholds: { PETG: 1 },
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'within-limit',
      days: 1,
      message: null,
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: '"2026-12-03"' },
        thresholds: { PETG: 0 },
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'no-reminder',
      days: 1,
      message: null,
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: '"2026-02-30"' },
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'unknown',
      days: null,
      message: 'PETG Basic Blue (slots 1 and 3) has no drying date.',
    })
    expect(
      plateDryReadiness({
        ...input,
        spool: { ...input.spool, dried: '"2026-12-03"' },
        thresholds: { PETG: 0, PET: 2 },
      }),
    ).toEqual({
      kind: 'ok',
      loaded: 'loaded',
      dryness: 'no-reminder',
      days: 1,
      message: null,
    })
  })
  it('refuses malformed or oversized input', () => {
    expect(plateDryReadiness({ ...input, today: '2026-02-30' })).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      plateDryReadiness({ ...input, configuredSlots: Array(10001).fill(null) }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(plateDryReadiness(null)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
  })
})
