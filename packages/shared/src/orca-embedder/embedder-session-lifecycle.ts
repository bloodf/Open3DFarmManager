// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** A parsed project is supplied by the caller; this module performs no I/O. */
export interface SessionJob<Project> {
  readonly id: string
  readonly folder: string
  readonly stem: string
  readonly plate: number
  readonly project: Project
  readonly applied: boolean
}

export interface SessionState<Project> {
  readonly job: SessionJob<Project> | null
  readonly pending: string | null
  /** Prevent a repeated UUID prefix from making an old completion current again. */
  readonly issued: readonly string[]
}

export type SessionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly detail: string }

export type FolderOutcome =
  | {
      readonly kind: 'created'
      readonly folder: string
      readonly sourcePath: string
    }
  | { readonly kind: 'error'; readonly code: string; readonly detail: string }

export type LoadOutcome<Project> =
  | {
      readonly kind: 'parsed'
      readonly folder: string
      readonly projectPath: string
      readonly plate: number
      readonly project: Project
    }
  | { readonly kind: 'error'; readonly code: string; readonly detail: string }

const STALE_CURRENT =
  'the project was loaded again or already applied; load it once more'
const STALE_PENDING = 'a newer load replaced this one'

export function emptySession<Project>(): SessionState<Project> {
  return { job: null, pending: null, issued: [] }
}

/** UUID and mkdir result are supplied by the caller. A failed mkdir leaves pending unchanged. */
export function newJob<Project>(
  state: SessionState<Project>,
  uuid: string,
  folder: FolderOutcome,
): SessionResult<{
  state: SessionState<Project>
  id: string
  sourcePath: string
}> {
  const hex = uuid.replaceAll('-', '').toLowerCase()
  if (
    !/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(
      uuid,
    )
  ) {
    return { ok: false, code: 'bad_request', detail: 'invalid UUID' }
  }
  const id = hex.slice(0, 12)
  if (state.issued.includes(id))
    return { ok: false, code: 'exists', detail: id }
  if (folder.kind === 'error')
    return { ok: false, code: folder.code, detail: folder.detail }
  return {
    ok: true,
    value: {
      state: { ...state, pending: id, issued: [...state.issued, id] },
      id,
      sourcePath: folder.sourcePath,
    },
  }
}

export function isCurrent<Project>(
  state: SessionState<Project>,
  id: string,
): boolean {
  return state.job !== null && state.job.id === id
}

export function isPending<Project>(
  state: SessionState<Project>,
  id: string,
): boolean {
  return state.pending === id
}

export function current<Project>(
  state: SessionState<Project>,
  id: string,
): SessionResult<SessionJob<Project>> {
  const job = state.job
  if (job === null || job.id !== id || job.applied)
    return { ok: false, code: 'stale_job', detail: STALE_CURRENT }
  return { ok: true, value: job }
}

/** Python's basename/splitext handling for the source project's display stem. */
function stem(projectPath: string): string {
  const name = projectPath.replaceAll('\\', '/').split('/').at(-1) ?? ''
  const dot = name.lastIndexOf('.')
  const extensionStart =
    dot > 0 && /[^.]/.test(name.slice(0, dot)) ? dot : name.length
  return (
    name
      .slice(0, extensionStart)
      .trim()
      .replace(/(?:-embedder-\d{8}-\d{4,6}(?:-[0-9a-f]+)?(?:-\d+)?)+$/, '')
      .replace(/[\x00-\x1f]/g, '')
      .trim() || 'untitled'
  )
}

/** Pass the state at completion, so a newer load always defeats this result. */
export function load<Project>(
  state: SessionState<Project>,
  id: string,
  outcome: LoadOutcome<Project>,
): SessionResult<{ state: SessionState<Project>; job: SessionJob<Project> }> {
  if (!isPending(state, id))
    return { ok: false, code: 'stale_job', detail: STALE_PENDING }
  if (outcome.kind === 'error')
    return { ok: false, code: outcome.code, detail: outcome.detail }
  const job: SessionJob<Project> = {
    id,
    folder: outcome.folder,
    stem: stem(outcome.projectPath),
    plate: outcome.plate,
    project: outcome.project,
    applied: false,
  }
  return { ok: true, value: { state: { ...state, job, pending: null }, job } }
}

/** Record a successful apply only if its job is still current. */
export function markApplied<Project>(
  state: SessionState<Project>,
  id: string,
): SessionState<Project> {
  if (state.job === null || state.job.id !== id) return state
  return { ...state, job: { ...state.job, applied: true } }
}
