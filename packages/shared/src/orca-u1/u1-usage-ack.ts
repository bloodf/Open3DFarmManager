// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** Pure planning and ledger reconciliation. No operation here sends material use. */
export type UsageEntry = Readonly<Record<string, unknown>>
export type UsageLedger = Readonly<{
  unconfirmed: readonly UsageEntry[]
  acknowledged: readonly UsageEntry[]
}>
export type UsageResult =
  | { kind: 'ok'; ledger: UsageLedger; entry: UsageEntry }
  | {
      kind: 'refused'
      reason: 'unknown-id' | 'invalid-input' | 'save-failed'
      ledger: UsageLedger
    }

const MAX_INPUT = 4096
const MAX_UNCONFIRMED = 20
const MAX_ACKNOWLEDGED = 50

/** Normalize a printer file path, preserving directories. */
export function jobKey(filename: string): string {
  if (filename.length > MAX_INPUT)
    throw new RangeError('filename exceeds limit')
  return normalizeJobPath(filename)
}

/** Source normalization without the U1 input size limit. */
export function normalizeJobPath(filename: string): string {
  const path = filename
    .replaceAll('\\', '/')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  return path.startsWith('gcodes/') ? path.slice(7) : path
}

/** Supply the upstream stable identity for legacy entries loaded from disk. */
export function identifyLegacyUse(entry: UsageEntry): UsageEntry {
  if (entry.id) return entry
  const pythonString = (value: unknown): string =>
    value === null || value === undefined ? 'None' : String(value)
  return {
    ...entry,
    id: `${pythonString(entry.job || 'legacy')}:${pythonString(entry.head)}`,
    at: entry.at ?? null,
  }
}

/** Append an uncertain use; it is never a request to retry it. */
export function unconfirmedUse(
  ledger: UsageLedger,
  entry: UsageEntry,
): UsageResult {
  if (
    ledger.unconfirmed.length > MAX_INPUT ||
    ledger.acknowledged.length > MAX_INPUT
  )
    return { kind: 'refused', reason: 'invalid-input', ledger }
  return {
    kind: 'ok',
    ledger: {
      ...ledger,
      unconfirmed: [...ledger.unconfirmed, entry].slice(-MAX_UNCONFIRMED),
    },
    entry,
  }
}

/**
 * Acknowledgement is a local note. A false saved flag refuses without changing
 * either list. Unlike upstream's in-memory rollback, this preserves the original
 * order and any oldest audit entry that a failed save would otherwise evict.
 * Persist an accepted proposal atomically before exposing it as committed.
 */
export function acknowledge(
  ledger: UsageLedger,
  id: unknown,
  now: number,
  saved = true,
): UsageResult {
  if (
    ledger.unconfirmed.length > MAX_INPUT ||
    ledger.acknowledged.length > MAX_INPUT ||
    (typeof id !== 'string' && typeof id !== 'number') ||
    (typeof id === 'string' && id.length > MAX_INPUT) ||
    !Number.isFinite(now)
  )
    return { kind: 'refused', reason: 'invalid-input', ledger }
  const index = ledger.unconfirmed.findIndex((entry) => entry.id === id)
  if (index < 0) return { kind: 'refused', reason: 'unknown-id', ledger }
  if (!saved) return { kind: 'refused', reason: 'save-failed', ledger }
  const entry = { ...ledger.unconfirmed[index], acknowledged_at: now }
  return {
    kind: 'ok',
    entry,
    ledger: {
      unconfirmed: ledger.unconfirmed.filter((_, i) => i !== index),
      acknowledged: [...ledger.acknowledged, entry].slice(-MAX_ACKNOWLEDGED),
    },
  }
}

export type UsageTarget = Readonly<{
  ident: string
  name: string
  others: readonly string[]
  spoolmanUrl: string
  report: boolean
  firmware: 'stock' | 'extended'
  bindings: Readonly<Record<number, number>>
}>
export type RememberInput = Readonly<{
  filename: string
  host: string
  jobId: string
  created: number
  mapping: Readonly<Record<number, number | undefined>>
  filaments: readonly Readonly<{ index: number; weight: number }>[]
  target: UsageTarget | null
  options?: Readonly<{
    printerName?: string
    others?: readonly string[]
    spoolmanUrl?: string
    report?: boolean
  }>
}>
export type RememberResult =
  | {
      kind: 'remember'
      job: Readonly<{
        id: string
        host: string
        path: string
        perHead: Readonly<Record<number, number>>
        bindings: Readonly<Record<number, number>> | null
        printerName: string
        spoolmanUrl: string
        report: boolean
        others: readonly string[]
        created: number
      }>
    }
  | {
      kind: 'refused'
      reason:
        | 'invalid-input'
        | 'no-printer-or-use'
        | 'reporting-disabled'
        | 'no-spoolman'
        | 'extended-firmware'
    }

/** Match upstream host identity while discarding credentials, query and fragment. */
export function printerIdent(host: string): string {
  if (host.length > MAX_INPUT) throw new RangeError('host exceeds limit')
  const fallback = host.trim()
  let candidate = fallback.replace(/^"+|"+$/g, '')
  if (!candidate.replace(/\/+$/, '')) return fallback
  if (!candidate.includes('://')) candidate = `http://${candidate}`
  try {
    const parsed = new URL(candidate)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname
    )
      return fallback
    const match = candidate.match(/^[^:]+:\/\/([^/?#]*)([^?#]*)/)
    if (!match) return fallback
    const authority = match[1]!.split('@').pop() ?? ''
    return `${parsed.protocol}//${authority}${match[2]!.replace(/\/+$/, '')}`
  } catch {
    return fallback
  }
}

/** Plan a tracked job. The caller supplies its stable identity and creation time. */
export function rememberJob(input: RememberInput): RememberResult {
  if (
    input.filename.length > MAX_INPUT ||
    input.host.length > MAX_INPUT ||
    input.jobId.length === 0 ||
    input.jobId.length > MAX_INPUT ||
    input.filaments.length > MAX_INPUT ||
    Object.keys(input.mapping).length > MAX_INPUT ||
    (input.target &&
      (input.target.others.length > MAX_INPUT ||
        Object.keys(input.target.bindings).length > MAX_INPUT)) ||
    (input.options?.others && input.options.others.length > MAX_INPUT) ||
    !Number.isFinite(input.created)
  )
    return { kind: 'refused', reason: 'invalid-input' }
  const perHead: Record<number, number> = {}
  for (const filament of input.filaments) {
    const head = input.mapping[filament.index]
    if (
      !Number.isSafeInteger(filament.index) ||
      !Number.isFinite(filament.weight) ||
      (head !== undefined && !Number.isSafeInteger(head))
    )
      return { kind: 'refused', reason: 'invalid-input' }
    if (head !== undefined && filament.weight) {
      const sum = (perHead[head] ?? 0) + filament.weight
      if (!Number.isFinite(sum))
        return { kind: 'refused', reason: 'invalid-input' }
      perHead[head] = sum
    }
  }
  const ident = input.host
    ? printerIdent(input.host)
    : input.target?.ident || ''
  if (!ident || !Object.keys(perHead).length)
    return { kind: 'refused', reason: 'no-printer-or-use' }
  const same = input.target?.ident === ident
  const report = input.options?.report ?? input.target?.report ?? true
  const spoolmanUrl =
    input.options?.spoolmanUrl ?? input.target?.spoolmanUrl ?? ''
  if (!report) return { kind: 'refused', reason: 'reporting-disabled' }
  if (!spoolmanUrl) return { kind: 'refused', reason: 'no-spoolman' }
  if (same && input.target?.firmware === 'extended')
    return { kind: 'refused', reason: 'extended-firmware' }
  return {
    kind: 'remember',
    job: {
      id: input.jobId,
      host: ident,
      path: jobKey(input.filename),
      perHead,
      bindings:
        same &&
        input.target?.firmware === 'stock' &&
        Object.keys(input.target.bindings).length
          ? { ...input.target.bindings }
          : null,
      printerName: input.options?.printerName || input.target?.name || '',
      spoolmanUrl,
      report,
      others:
        input.options?.others ?? (same ? (input.target?.others ?? []) : []),
      created: input.created,
    },
  }
}

/** A pending job's key is its printer and normalized path, not its id. */
export type TrackedJob = Extract<RememberResult, { kind: 'remember' }>['job']
export type TrackedJobSlot = Readonly<{
  key: 'pending' | 'retry' | 'booking' | 'restored'
  job: TrackedJob
}>
export type AddJobResult =
  | {
      kind: 'ok'
      jobs: readonly TrackedJobSlot[]
      replaced: TrackedJob | null
      evicted: TrackedJobSlot | null
    }
  | {
      kind: 'refused'
      reason: 'invalid-input'
      jobs: readonly TrackedJobSlot[]
    }

/** Source Ledger.add semantics, excluding persistence and any printer operation. */
export function addRememberedJob(
  jobs: readonly TrackedJobSlot[],
  job: TrackedJob,
): AddJobResult {
  if (
    jobs.length > 200 ||
    job.host.length > MAX_INPUT ||
    job.path.length > MAX_INPUT ||
    !Number.isFinite(job.created) ||
    jobs.some(
      (item) =>
        item.job.host.length > MAX_INPUT ||
        item.job.path.length > MAX_INPUT ||
        !Number.isFinite(item.job.created),
    )
  )
    return { kind: 'refused', reason: 'invalid-input', jobs }
  const index = jobs.findIndex(
    (item) =>
      item.key === 'pending' &&
      item.job.host === job.host &&
      item.job.path === job.path,
  )
  const replaced = index < 0 ? null : (jobs[index]?.job ?? null)
  const next = jobs.filter((_, i) => i !== index)
  next.push({ key: 'pending', job })
  let evicted: TrackedJobSlot | null = null
  if (next.length > 200) {
    let oldest = 0
    for (let i = 1; i < next.length; i++) {
      if (next[i]!.job.created < next[oldest]!.job.created) oldest = i
    }
    evicted = next.splice(oldest, 1)[0] ?? null
  }
  return { kind: 'ok', jobs: next, replaced, evicted }
}
