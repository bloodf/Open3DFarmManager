// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

export interface OrganizerProgressOptions {
  id: string
  label: string
  lang: string
  stem: string | null
  plate: number
  fill: boolean
  destination: string
  spacing: number
  step: number
  copies: number
}

export interface OrganizerArrangementReport {
  placed: number
  added: number
  addedByObject?: Readonly<Record<string, number>>
  primeTower: boolean
  spacing: number
  unplaced: readonly string[]
}

export interface OrganizerPreparedArrangement {
  report: OrganizerArrangementReport
  // The writer owns closing the package on either outcome.
  write: (
    destination: string,
    plate: number,
    overwrite: false,
  ) => void | Promise<void>
  close: () => void
}

export interface OrganizerProgressPhase {
  text: string
  code: string
  subject?: string
  counted?: boolean
}

type JobReference = {
  stem: string | null
  plate: number
  action: 'arrange' | 'fill'
}

type OpenOutcome =
  | { open: 'asked' | 'dirty' | 'none' | 'later' }
  | { open: 'failed'; detail: string }

type FailureCause = Readonly<
  { code: string } & Record<string, string | number | boolean | null>
>

type ProgressMessage =
  | {
      code: 'progress'
      phase: string
      subject: string
      i: number
      n: number | null
      count: number | null
    }
  | { code: 'cancelling' | 'cancelled' | 'saving' }
  | { code: 'save_failed'; detail: string }
  | { code: 'failed'; cause: FailureCause; detail: string }
  | ({
      code: 'done'
      placed: number
      added: number
      by_object: Readonly<Record<string, number>>
      limit: boolean
      max: number
      tower: boolean
      clearance: number | null
      keep: boolean
      right: boolean
      unplaced: readonly string[]
    } & OpenOutcome)

export interface OrganizerProgressSnapshot {
  job: string
  text: string
  msg: (JobReference & ProgressMessage) | null
  busy: boolean
  error: boolean
  path: string | null
}

export interface OrganizerProgressPost extends Omit<
  OrganizerProgressSnapshot,
  'path'
> {
  lang: string
  done?: true
  relay?: 'finish'
  path?: string
}

export interface OrganizerProgressEffects {
  post: (event: OrganizerProgressPost) => void
  dropSnapshot: () => void
  openCopy: (path: string) => boolean | Promise<boolean>
  projectDirty: () => boolean | Promise<boolean>
}

type JobState =
  | { code: 'running'; cancelled: boolean }
  | { code: 'ready'; result: OrganizerPreparedArrangement }
  | { code: 'writing' | 'done' | 'cancelled' | 'failed' }

const OPEN_TEXT = {
  asked: 'OrcaSlicer was asked to open this copy.',
  dirty:
    'OrcaSlicer has unsaved changes: save or discard them, then open the copy.',
  later: 'Finished while the panel was closed. The copy is not open yet.',
  failed: 'Could not open it automatically. Open the file by hand.',
  none: 'Could not find OrcaSlicer to open it. Open the file by hand.',
}

export class OrganizerArrangementCancelled extends Error {}

export class OrganizerProgressJob {
  private state: JobState = { code: 'running', cancelled: false }
  private text = ''
  private msg: OrganizerProgressSnapshot['msg'] = null
  private path: string | null = null

  constructor(
    private readonly options: Readonly<OrganizerProgressOptions>,
    private readonly effects: OrganizerProgressEffects,
  ) {}

  snapshot(): OrganizerProgressSnapshot {
    const { code } = this.state
    return {
      job: this.options.id,
      text: this.text,
      msg: this.msg,
      busy: code === 'running' || code === 'ready' || code === 'writing',
      error: code === 'failed',
      path: this.path,
    }
  }

  progress(
    i: number,
    n: number,
    message: string | OrganizerProgressPhase,
  ): void {
    this.checkCancellation()
    const phase =
      typeof message === 'string' ? { text: message, code: 'other' } : message
    const counted = (phase.counted ?? true) && n > 0
    this.post(
      `${this.options.label}: ${phase.text}${counted ? ` (${i + 1}/${n})` : ''}`,
      {
        code: 'progress',
        phase: phase.code,
        subject: phase.subject ?? '',
        i,
        n: counted ? n : null,
        count: phase.code === 'fill' ? i : null,
      },
    )
  }

  ready(result: OrganizerPreparedArrangement): void {
    if (this.state.code !== 'running') return
    if (this.state.cancelled) {
      result.close()
      this.completeCancellation()
      return
    }
    this.state = { code: 'ready', result }
    this.post(
      `${this.options.label}: saving the arranged copy…`,
      { code: 'saving' },
      { relay: 'finish' },
    )
  }

  // Planners provide the display text and structured cause from their own error mapping.
  workerFailed(text: string, cause: FailureCause, detail: string): void {
    if (this.state.code !== 'running') return
    this.state = { code: 'failed' }
    this.post(text, { code: 'failed', cause, detail }, { done: true })
  }

  workerCancelled(): void {
    if (this.state.code === 'running' && this.state.cancelled)
      this.completeCancellation()
  }

  cancel(): void {
    switch (this.state.code) {
      case 'running':
        this.state.cancelled = true
        this.post(`${this.options.label}: cancelling…`, { code: 'cancelling' })
        break
      case 'ready':
        this.state.result.close()
        this.completeCancellation()
        break
    }
  }

  async finish(openNow: boolean): Promise<void> {
    if (this.state.code !== 'ready') return
    const { result } = this.state
    const { destination, plate, label, copies, spacing, step } = this.options
    this.state = { code: 'writing' }
    try {
      await result.write(destination, plate, false)
    } catch (error) {
      const detail = errorDetail(error)
      this.state = { code: 'failed' }
      this.post(
        `${label}: could not save the arranged copy.\nNothing was opened; earlier copies are unchanged.\nDetails: ${detail}`,
        { code: 'save_failed', detail },
        { done: true },
      )
      return
    }
    this.path = destination
    this.effects.dropSnapshot()
    const report = result.report
    const byObject = { ...report.addedByObject }
    const limit = report.added !== 0 && report.added >= copies
    const clearance = report.spacing > spacing ? report.spacing : null
    const keep = step === 0
    const right = step === 90
    const summary = summarize(report, byObject, {
      limit,
      copies,
      clearance,
      keep,
      right,
    })
    const outcome: OpenOutcome = openNow
      ? await this.launch(destination)
      : { open: 'later' }
    this.state = { code: 'done' }
    this.post(
      `${summary}\nSaved as: ${destination}\n${OPEN_TEXT[outcome.open]}`,
      {
        code: 'done',
        placed: report.placed,
        added: report.added,
        by_object: byObject,
        limit,
        max: copies,
        tower: report.primeTower,
        clearance,
        keep,
        right,
        unplaced: [...report.unplaced],
        ...outcome,
      },
      { done: true, path: destination },
    )
  }

  private checkCancellation(): void {
    if (
      this.state.code === 'cancelled' ||
      (this.state.code === 'running' && this.state.cancelled)
    ) {
      throw new OrganizerArrangementCancelled()
    }
  }

  private completeCancellation(): void {
    this.state = { code: 'cancelled' }
    this.effects.dropSnapshot()
    this.post(
      `${this.options.label}: cancelled. Nothing was written or opened.`,
      { code: 'cancelled' },
      { done: true },
    )
  }

  private async launch(path: string): Promise<OpenOutcome> {
    try {
      if (!(await this.effects.openCopy(path))) return { open: 'none' }
    } catch (error) {
      return { open: 'failed', detail: errorDetail(error) }
    }
    try {
      return { open: (await this.effects.projectDirty()) ? 'dirty' : 'asked' }
    } catch {
      return { open: 'asked' }
    }
  }

  private post(
    text: string,
    msg: ProgressMessage,
    extra?: Pick<OrganizerProgressPost, 'done' | 'relay' | 'path'>,
  ): void {
    const { stem, plate, fill, lang } = this.options
    this.text = text
    this.msg = { stem, plate, action: fill ? 'fill' : 'arrange', ...msg }
    const { job, busy, error } = this.snapshot()
    this.effects.post({ job, text, msg: this.msg, busy, error, lang, ...extra })
  }
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatClearance(value: number): string {
  // Python's default :g displays six significant digits.
  if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf'
  const [precise = '', preciseExponent = '0'] = value
    .toExponential(20)
    .split('e')
  const midpoint = /^(-?\d\.\d{4}[02468])50+$/.exec(precise)
  const [mantissa, exponent] = midpoint?.[1]
    ? [midpoint[1], preciseExponent]
    : value.toExponential(5).split('e')
  const power = Number(exponent)
  if (power >= -4 && power < 6) return String(Number(`${mantissa}e${power}`))
  return `${Number(mantissa)}e${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`
}

function summarize(
  report: OrganizerArrangementReport,
  byObject: Readonly<Record<string, number>>,
  options: {
    limit: boolean
    copies: number
    clearance: number | null
    keep: boolean
    right: boolean
  },
): string {
  const { placed, added, primeTower, unplaced } = report
  const { limit, copies, clearance, keep, right } = options
  const lines = [`Placed ${placed} ${placed === 1 ? 'object' : 'objects'}.`]
  if (added) {
    const per = Object.entries(byObject)
      .map(([name, count]) => `${name} ×${count}`)
      .join(', ')
    lines.push(
      `Filled the plate with ${added} extra ${added === 1 ? 'copy' : 'copies'}${per ? ` (${per})` : ''}.`,
    )
    if (limit) lines.push(`Stopped at the ${copies}-copy limit.`)
  }
  if (primeTower) {
    lines.push(
      'Kept an estimated prime tower area free, brim included. Its real size is only known after slicing: check it in Orca.',
    )
  }
  if (clearance !== null) {
    lines.push(
      `Print sequence is By object: kept ${formatClearance(clearance)} mm XY clearance between parts. Orca still checks height and print order.`,
    )
  }
  if (keep) lines.push('Rotation was off: every part kept its orientation.')
  if (right) lines.push('Rotation was limited to 90° steps.')
  if (unplaced.length)
    lines.push(`Did not fit (moved above the plate): ${unplaced.join(', ')}`)
  return lines.join('\n')
}
