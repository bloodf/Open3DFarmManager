// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import type { LocateSnapshot } from '../../../packages/shared/src/orca-kobra/kobra-locate-selection'
import {
  allowLocatedHosts,
  chooseLocatedPrinter,
  waitLocated,
} from '../../../packages/shared/src/orca-kobra/kobra-locate-selection'

const error = {
  message: 'found',
  candidates: [{ ip: '192.168.1.2', model: 'Kobra', extra: 7 }],
}
const empty = { target: { host: '' }, error, closed: false }

describe('printer selection observations', () => {
  it('uses the same wait priority and preserves unknown fields', () => {
    expect(waitLocated({ target: null, error, closed: true }, 1, 1)).toEqual({
      kind: 'no-selection',
    })
    expect(
      waitLocated(
        { target: { host: '192.168.1.2', extra: 9 }, error, closed: true },
        1,
        1,
      ),
    ).toEqual({ kind: 'located', target: { host: '192.168.1.2', extra: 9 } })
    expect(waitLocated(empty, 1, 1)).toEqual({ kind: 'not-found', error })
    expect(waitLocated({ ...empty, error: null }, 0.9, 1)).toEqual({
      kind: 'pending',
    })
    expect(waitLocated({ ...empty, error: null }, 1, 1)).toEqual({
      kind: 'searching',
    })
    expect(waitLocated({ ...empty, error: null, closed: true }, 0, 1)).toEqual({
      kind: 'searching',
    })
    expect(waitLocated(empty, Number.NaN, 1)).toEqual({ kind: 'invalid-input' })
  })

  it('rejects malformed snapshots without throwing', () => {
    const malformed: unknown[] = [
      null,
      {},
      { target: { host: '' }, error: undefined, closed: false },
      {
        target: { host: '' },
        error: { message: 'x', candidates: [null] },
        closed: false,
      },
      { target: { host: '' }, error: null, closed: 'false' },
      { target: {}, error: null, closed: false },
    ]
    for (const snapshot of malformed) {
      expect(waitLocated(snapshot as LocateSnapshot, 0, 1)).toEqual({
        kind: 'invalid-input',
      })
      expect(
        chooseLocatedPrinter({
          host: '192.168.1.2',
          before: snapshot as LocateSnapshot,
        }),
      ).toEqual({ kind: 'invalid-input' })
      expect(
        chooseLocatedPrinter({
          host: '192.168.1.2',
          before: empty,
          after: { sameGeneration: true, snapshot: snapshot as LocateSnapshot },
        }),
      ).toEqual({ kind: 'invalid-input' })
    }
  })

  it('models the first four offered user choices, including refusal and OS errors', () => {
    const observations = [
      { host: '192.168.1.2', lan: true, permission: 'refused' as const },
      { host: '192.168.1.2', lan: true, permission: 'os-error' as const },
      { host: '192.168.1.3', lan: true, permission: 'allowed' as const },
      { host: '192.168.1.2', lan: false, permission: 'allowed' as const },
      { host: '192.168.1.2', lan: true, permission: 'allowed' as const },
    ]
    expect(
      allowLocatedHosts({
        user: true,
        candidates: error.candidates,
        observations,
        sameGeneration: true,
      }),
    ).toEqual({
      kind: 'observed',
      allowed: ['192.168.1.2'],
      refused: ['192.168.1.2'],
      adopt: '192.168.1.2',
      clearError: true,
    })
    expect(
      allowLocatedHosts({
        user: false,
        candidates: error.candidates,
        observations,
        sameGeneration: true,
      }),
    ).toEqual({
      kind: 'observed',
      allowed: [],
      refused: [],
      adopt: null,
      clearError: false,
    })
    expect(
      allowLocatedHosts({
        user: true,
        candidates: error.candidates,
        observations,
        sameGeneration: false,
      }),
    ).toEqual({
      kind: 'observed',
      allowed: ['192.168.1.2'],
      refused: ['192.168.1.2'],
      adopt: '192.168.1.2',
      clearError: false,
    })
    expect(
      allowLocatedHosts({
        user: true,
        candidates: Array(257).fill({ ip: '1' }),
        observations: [],
        sameGeneration: true,
      }),
    ).toEqual({ kind: 'invalid-input' })
  })

  it('requires an offered printer and preserves post-probe failure and generation behavior', () => {
    expect(
      chooseLocatedPrinter({ host: '192.168.1.3', before: empty }),
    ).toEqual({ kind: 'not-offered' })
    expect(
      chooseLocatedPrinter({ host: '192.168.1.2', before: empty }),
    ).toEqual({ kind: 'probe', host: '192.168.1.2' })
    expect(
      chooseLocatedPrinter({
        host: '192.168.1.2',
        before: empty,
        after: { sameGeneration: true, snapshot: empty },
      }),
    ).toEqual({ kind: 'not-found', error })
    expect(
      chooseLocatedPrinter({
        host: '192.168.1.2',
        before: empty,
        after: { sameGeneration: false, snapshot: empty },
      }),
    ).toEqual({ kind: 'chosen', address: '192.168.1.2' })
    expect(
      chooseLocatedPrinter({
        host: '192.168.1.2',
        before: empty,
        after: {
          sameGeneration: true,
          snapshot: { ...empty, target: { host: 'old' } },
        },
      }),
    ).toEqual({ kind: 'chosen', address: '192.168.1.2' })
    expect(chooseLocatedPrinter({ host: '', before: empty })).toEqual({
      kind: 'invalid-input',
    })
  })
})
