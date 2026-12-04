// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  usageTrack,
  type UsageObservation,
  type UsageState,
} from '../../../packages/shared/src/orca-spooler/spooler-rfid-usage-tracker'

const job = {
  name: 'cube',
  file: 'cube.gcode',
  task_id: '42',
  subtask_id: '',
  gcode_start_time: '',
}
const initial: UsageState = {
  fresh: false,
  idleSeen: true,
  run: null,
  last: null,
}
const observation: UsageObservation = {
  printerId: 'auto-p',
  printer: 'P',
  link: 'online',
  source: 'spoolman',
  usageMode: 'on',
  bookOk: false,
  hasState: true,
  gcodeState: 'RUNNING',
  job,
  pct: 1,
  runId: 'p-1',
  plan: 'plan',
  trays: [{ key: 0, remain: 75 }],
  ask: false,
}
const run = {
  id: 'p-1',
  plan: 'plan',
  file: null,
  job,
  name: 'cube',
  trays: [{ key: 0, remain: 75 }],
  pct: 1,
  late: false,
  ask: false,
}

describe('Spooler RFID usage tracking', () => {
  it('starts once and leaves repeated observations without duplicate effects', () => {
    expect(usageTrack(initial, observation)).toEqual({
      kind: 'ok',
      state: { fresh: false, idleSeen: false, run, last: job },
      effects: [
        { kind: 'start', printerId: 'auto-p', run },
        { kind: 'last', printerId: 'auto-p', job },
      ],
    })
    expect(
      usageTrack(
        { fresh: false, idleSeen: false, run, last: job },
        observation,
      ),
    ).toEqual({
      kind: 'ok',
      state: { fresh: false, idleSeen: false, run, last: job },
      effects: [],
    })
    expect(initial).toEqual({
      fresh: false,
      idleSeen: true,
      run: null,
      last: null,
    })
  })
  it('closes an interrupted job with an unknown outcome before starting a different job', () => {
    const next = { ...job, name: 'benchy', file: 'benchy.gcode', task_id: '43' }
    const newRun = {
      id: 'p-2',
      plan: null,
      file: null,
      job: next,
      name: 'benchy',
      trays: [{ key: 0, remain: 75 }],
      pct: 37,
      late: true,
      ask: false,
    }
    expect(
      usageTrack(
        { fresh: true, idleSeen: false, run, last: job },
        { ...observation, job: next, runId: 'p-2', pct: 37 },
      ),
    ).toEqual({
      kind: 'ok',
      state: { fresh: false, idleSeen: false, run: newRun, last: next },
      effects: [
        {
          kind: 'end',
          printerId: 'auto-p',
          run,
          printer: 'P',
          result: 'unknown',
          record: true,
        },
        { kind: 'start', printerId: 'auto-p', run: newRun },
        { kind: 'last', printerId: 'auto-p', job: next },
      ],
    })
  })
  it('saves progress and finalizes finished jobs at 100 percent', () => {
    const state = { fresh: false, idleSeen: false, run, last: job }
    expect(usageTrack(state, { ...observation, pct: 8 })).toEqual({
      kind: 'ok',
      state: { ...state, run: { ...run, pct: 8 } },
      effects: [{ kind: 'save', printerId: 'auto-p', run: { ...run, pct: 8 } }],
    })
    expect(
      usageTrack(state, { ...observation, gcodeState: 'FINISH', pct: 96 }),
    ).toEqual({
      kind: 'ok',
      state: { fresh: false, idleSeen: true, run: null, last: job },
      effects: [
        {
          kind: 'end',
          printerId: 'auto-p',
          run: { ...run, pct: 100 },
          printer: 'P',
          result: 'finished',
          record: true,
        },
      ],
    })
  })
  it('refuses a missing baseline and malformed or oversized observations', () => {
    expect(usageTrack(null, observation)).toEqual({
      kind: 'refused',
      reason: 'missing-baseline',
    })
    expect(usageTrack(initial, { ...observation, pct: NaN })).toEqual({
      kind: 'refused',
      reason: 'invalid-observation',
    })
    expect(
      usageTrack(initial, {
        ...observation,
        trays: Array.from({ length: 257 }, () => ({ key: 0 })),
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-observation' })
  })
  it('preserves known identifiers when a later observation omits them', () => {
    expect(
      usageTrack(
        { fresh: true, idleSeen: false, run, last: job },
        { ...observation, job: { ...job, task_id: '' }, pct: 1 },
      ),
    ).toEqual({
      kind: 'ok',
      state: { fresh: false, idleSeen: false, run, last: job },
      effects: [],
    })
  })
  it('refuses a conflicting active identity without replacing its baseline', () => {
    const state = { fresh: false, idleSeen: false, run, last: job }
    expect(
      usageTrack(state, { ...observation, job: { ...job, task_id: '43' } }),
    ).toEqual({ kind: 'refused', reason: 'job-identity-conflict' })
    expect(state).toEqual({
      fresh: false,
      idleSeen: false,
      run: {
        id: 'p-1',
        plan: 'plan',
        file: null,
        job: {
          name: 'cube',
          file: 'cube.gcode',
          task_id: '42',
          subtask_id: '',
          gcode_start_time: '',
        },
        name: 'cube',
        trays: [{ key: 0, remain: 75 }],
        pct: 1,
        late: false,
        ask: false,
      },
      last: {
        name: 'cube',
        file: 'cube.gcode',
        task_id: '42',
        subtask_id: '',
        gcode_start_time: '',
      },
    })
  })
})
