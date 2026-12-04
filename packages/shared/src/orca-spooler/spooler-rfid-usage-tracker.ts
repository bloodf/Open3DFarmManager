// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export interface UsageJob {
  name: string
  file: string
  task_id: string
  subtask_id: string
  gcode_start_time: string
}
export interface UsageTray {
  key: number
  spare?: boolean
  [key: string]: unknown
}
export interface UsageRun {
  id: string
  plan: unknown
  file: unknown
  job: UsageJob
  name: string
  trays: readonly UsageTray[]
  pct: number
  late: boolean
  ask: boolean
}
export interface UsageState {
  fresh: boolean
  idleSeen: boolean
  run: UsageRun | null
  last: UsageJob | null
}
export type UsageEffect =
  | { kind: 'fetch' | 'start' | 'save'; printerId: string; run: UsageRun }
  | { kind: 'last'; printerId: string; job: UsageJob }
  | {
      kind: 'end'
      printerId: string
      run: UsageRun
      printer: string
      result: 'finished' | 'cancelled' | 'unknown'
      record: boolean
    }
  | {
      kind: 'missed'
      printerId: string
      job: UsageJob
      printer: string
      result: 'finished' | 'cancelled'
      pct: number
      link: string
      record: boolean
    }
export interface UsageObservation {
  printerId: string
  printer: string
  link: string
  source: string
  usageMode: string
  bookOk: boolean
  hasState: boolean
  gcodeState: string
  job: UsageJob
  pct: number
  runId: string
  plan: unknown
  trays: readonly UsageTray[]
  ask: boolean
}
export type UsageResult =
  | { kind: 'ok'; state: UsageState; effects: readonly UsageEffect[] }
  | {
      kind: 'refused'
      reason:
        | 'missing-baseline'
        | 'invalid-observation'
        | 'invalid-state'
        | 'job-identity-conflict'
    }

const keys = ['task_id', 'subtask_id', 'gcode_start_time'] as const
const validText = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 4096
const validJob = (v: UsageJob | null): v is UsageJob =>
  v !== null &&
  typeof v === 'object' &&
  validText(v.name) &&
  validText(v.file) &&
  keys.every((k) => validText(v[k]))
const validTray = (v: unknown): v is UsageTray =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  'key' in v &&
  typeof v.key === 'number' &&
  Number.isInteger(v.key) &&
  v.key >= 0 &&
  v.key <= 254
const validPct = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
const validRun = (run: UsageRun): boolean =>
  typeof run === 'object' &&
  run !== null &&
  validText(run.id) &&
  validText(run.name) &&
  validJob(run.job) &&
  validPct(run.pct) &&
  Array.isArray(run.trays) &&
  run.trays.length <= 256 &&
  run.trays.every(validTray) &&
  typeof run.late === 'boolean' &&
  typeof run.ask === 'boolean'
export function sameUsageJob(a: UsageJob | null, b: UsageJob | null): boolean {
  return (
    !!a &&
    !!b &&
    a.name === b.name &&
    a.file === b.file &&
    keys.every(
      (k) => !a[k] || a[k] === '0' || !b[k] || b[k] === '0' || a[k] === b[k],
    )
  )
}

/** Applies one supplied observation. The caller owns storage and effect handling. */
export function usageTrack(
  prior: UsageState | null,
  observation: UsageObservation,
): UsageResult {
  if (!prior) return { kind: 'refused', reason: 'missing-baseline' }
  if (
    typeof prior !== 'object' ||
    typeof prior.fresh !== 'boolean' ||
    typeof prior.idleSeen !== 'boolean' ||
    (prior.last !== null && !validJob(prior.last)) ||
    (prior.run !== null && !validRun(prior.run))
  )
    return { kind: 'refused', reason: 'invalid-state' }
  const o = observation
  if (
    !o ||
    ![
      o.printerId,
      o.printer,
      o.link,
      o.source,
      o.usageMode,
      o.gcodeState,
      o.runId,
    ].every(validText) ||
    !validJob(o.job) ||
    typeof o.pct !== 'number' ||
    !Number.isFinite(o.pct) ||
    !Array.isArray(o.trays) ||
    o.trays.length > 256 ||
    !o.trays.every(validTray) ||
    typeof o.bookOk !== 'boolean' ||
    typeof o.hasState !== 'boolean' ||
    typeof o.ask !== 'boolean'
  )
    return { kind: 'refused', reason: 'invalid-observation' }
  const state: UsageState = { ...prior }
  const effects: UsageEffect[] = []
  if (
    !o.gcodeState ||
    o.source !== 'spoolman' ||
    !o.link ||
    o.usageMode === 'off'
  )
    return { kind: 'ok', state, effects }
  const fresh = o.hasState && state.fresh
  if (fresh) state.fresh = false
  const pct = Math.max(0, Math.min(100, Math.trunc(o.pct)))
  let ident = { ...o.job }
  const record = o.printerId.startsWith('auto-') && !o.bookOk
  let run = state.run
  let different = false
  if (run) {
    const currentJob = run.job
    different =
      (run.job.name !== '' &&
        ident.name !== '' &&
        run.job.name !== ident.name) ||
      (run.job.file !== '' &&
        ident.file !== '' &&
        run.job.file !== ident.file) ||
      keys.some(
        (k) =>
          currentJob[k] !== '' &&
          currentJob[k] !== '0' &&
          ident[k] !== '' &&
          ident[k] !== '0' &&
          currentJob[k] !== ident[k],
      )
    if (different && !fresh)
      return { kind: 'refused', reason: 'job-identity-conflict' }
    if (!different) {
      ident = {
        name: ident.name || run.job.name,
        file: ident.file || run.job.file,
        task_id:
          !ident.task_id || ident.task_id === '0'
            ? run.job.task_id
            : ident.task_id,
        subtask_id:
          !ident.subtask_id || ident.subtask_id === '0'
            ? run.job.subtask_id
            : ident.subtask_id,
        gcode_start_time:
          !ident.gcode_start_time || ident.gcode_start_time === '0'
            ? run.job.gcode_start_time
            : ident.gcode_start_time,
      }
    }
  }
  if (fresh && run && different) {
    effects.push({
      kind: 'end',
      printerId: o.printerId,
      run,
      printer: o.printer,
      result: 'unknown',
      record,
    })
    state.run = run = null
  }
  if (!run) {
    if (
      fresh &&
      (o.gcodeState === 'FINISH' || o.gcodeState === 'FAILED') &&
      state.last &&
      !sameUsageJob(state.last, ident)
    )
      effects.push({
        kind: 'missed',
        printerId: o.printerId,
        job: ident,
        printer: o.printer,
        result: o.gcodeState === 'FINISH' ? 'finished' : 'cancelled',
        pct,
        link: o.link,
        record,
      })
    if (['IDLE', 'FINISH', 'FAILED'].includes(o.gcodeState))
      state.idleSeen = true
    else if (
      ['PREPARE', 'RUNNING'].includes(o.gcodeState) &&
      (state.idleSeen || pct <= 2 || fresh)
    ) {
      if (!o.runId) return { kind: 'refused', reason: 'invalid-observation' }
      const isNew = state.idleSeen || pct <= 2
      run = {
        id: o.runId,
        plan: isNew ? o.plan : null,
        file: null,
        job: ident,
        name: (ident.name || ident.file || 'Print').slice(0, 80),
        trays: o.trays.map((tray) => ({ ...tray })),
        pct,
        late: !isNew,
        ask: o.ask,
      }
      state.run = run
      state.idleSeen = false
      effects.push({ kind: 'start', printerId: o.printerId, run })
    }
    if (!sameUsageJob(state.last, ident) && (ident.name || ident.file)) {
      state.last = ident
      effects.push({ kind: 'last', printerId: o.printerId, job: ident })
    }
    return { kind: 'ok', state, effects }
  }
  if (['PREPARE', 'RUNNING', 'PAUSE'].includes(o.gcodeState)) {
    const step =
      Math.floor(pct / 5) !== Math.floor(run.pct / 5) ||
      keys.some((k) => run.job[k] !== ident[k]) ||
      run.job.name !== ident.name ||
      run.job.file !== ident.file
    state.run = { ...run, pct: Math.max(run.pct, pct), job: ident }
    if (step)
      effects.push({ kind: 'save', printerId: o.printerId, run: state.run })
  } else if (['FINISH', 'FAILED', 'IDLE'].includes(o.gcodeState)) {
    state.run = null
    state.idleSeen = true
    if (ident.name || ident.file) state.last = ident
    const result = o.gcodeState === 'FINISH' ? 'finished' : 'cancelled'
    effects.push({
      kind: 'end',
      printerId: o.printerId,
      run: {
        ...run,
        pct: result === 'finished' ? 100 : Math.max(run.pct, pct),
      },
      printer: o.printer,
      result,
      record,
    })
  }
  return { kind: 'ok', state, effects }
}
