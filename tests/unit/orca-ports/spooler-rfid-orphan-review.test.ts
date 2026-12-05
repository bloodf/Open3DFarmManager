// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import {
  reviewMissed,
  reviewOrphan,
} from '../../../packages/shared/src/orca-spooler/spooler-rfid-orphan-review'

describe('RFID orphan review', () => {
  it('preserves an unknown orphan and its missing usage notice', () => {
    expect(
      reviewOrphan({
        devId: 'p1',
        name: 'Printer',
        record: false,
        activeRun: { id: 'r1', pct: 25 },
      }),
    ).toEqual({
      reason: 'unknown-outcome',
      missingUsage: true,
      run: {
        id: 'r1',
        pct: 25,
        printer: 'Printer',
        printer_id: 'p1',
        result: 'unknown',
        record: false,
      },
    })
    expect(
      reviewOrphan({
        devId: 'p1',
        name: 'Printer',
        record: true,
        activeRun: null,
      }),
    ).toEqual({ reason: 'no-active-run' })
    expect(
      reviewOrphan({
        devId: 'p1',
        name: 'Printer',
        record: false,
        activeRun: { id: 'r1' },
      }),
    ).toEqual({ reason: 'missing-key', key: 'pct', missingUsage: true })
  })
  it('classifies missed jobs without fetching or booking', () => {
    const snapshot = {
      devId: 'p1',
      info: {
        job: { task_id: 'a-1', name: '', file: 'part.3mf' },
        printer: 'Printer',
        result: 'finished',
        pct: 22,
      },
      done: [],
      items: [{ n: 1, g: 2 }],
      trays: [],
    }
    expect(reviewMissed(snapshot)).toEqual({
      reason: 'review',
      runId: 'p1-a1part3mf',
      run: {
        id: 'p1-a1part3mf',
        plan: null,
        file: [{ n: 1, g: 2 }],
        job: snapshot.info.job,
        trays: [],
        late: true,
        record: null,
        name: 'part.3mf',
        pct: 100,
        printer: 'Printer',
        printer_id: 'p1',
        result: 'finished',
      },
    })
    expect(reviewMissed({ ...snapshot, items: [] })).toEqual({
      reason: 'missing-usage',
      runId: 'p1-a1part3mf',
    })
    expect(
      reviewMissed({ ...snapshot, done: ['p1-a1part3mf'], items: [] }),
    ).toEqual({ reason: 'already-done', runId: 'p1-a1part3mf' })
    expect(
      reviewMissed({
        ...snapshot,
        info: {
          ...snapshot.info,
          job: { name: '', file: '' },
          result: 'unknown',
          pct: null,
        },
        items: [1],
      }),
    ).toMatchObject({
      runId: 'p1-',
      run: { name: 'Print', result: 'unknown', pct: null },
    })
  })
})
