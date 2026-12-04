// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

/** A snapshot of a search result. Additional candidate fields remain available to callers. */
export type LocateCandidate = {
  readonly ip: string
  readonly [key: string]: unknown
}
export type LocateError = {
  readonly message: string
  readonly candidates: readonly LocateCandidate[]
  readonly [key: string]: unknown
}
export type LocateTarget = {
  readonly host: string
  readonly [key: string]: unknown
}
export type LocateSnapshot = {
  readonly target: LocateTarget | null
  readonly error: LocateError | null
  readonly closed: boolean
}

const MAX_CANDIDATES = 256
const MAX_TEXT = 4096

function validHost(host: unknown): host is string {
  return typeof host === 'string' && host.length > 0 && host.length <= MAX_TEXT
}

function validError(error: unknown): error is LocateError | null {
  if (error === null) return true
  if (
    typeof error !== 'object' ||
    !('message' in error) ||
    !('candidates' in error)
  )
    return false
  return (
    typeof error.message === 'string' &&
    error.message.length <= MAX_TEXT &&
    Array.isArray(error.candidates) &&
    error.candidates.length <= MAX_CANDIDATES &&
    error.candidates.every(
      (candidate) =>
        candidate !== null &&
        typeof candidate === 'object' &&
        validHost(candidate.ip),
    )
  )
}

function validSnapshot(snapshot: unknown): snapshot is LocateSnapshot {
  if (
    snapshot === null ||
    typeof snapshot !== 'object' ||
    !('target' in snapshot) ||
    !('error' in snapshot) ||
    !('closed' in snapshot) ||
    typeof snapshot.closed !== 'boolean' ||
    !validError(snapshot.error)
  )
    return false
  const target = snapshot.target
  return (
    target === null ||
    (typeof target === 'object' &&
      target !== null &&
      'host' in target &&
      typeof target.host === 'string' &&
      target.host.length <= MAX_TEXT)
  )
}

export type WaitLocatedOutcome =
  | { readonly kind: 'located'; readonly target: LocateTarget }
  | { readonly kind: 'not-found'; readonly error: LocateError }
  | {
      readonly kind: 'no-selection' | 'searching' | 'pending' | 'invalid-input'
    }

/** One observation of wait_located; callers own the clock and polling. Timeout is in seconds. */
export function waitLocated(
  snapshot: LocateSnapshot,
  elapsedSeconds: number,
  timeoutSeconds: number,
): WaitLocatedOutcome {
  if (
    !validSnapshot(snapshot) ||
    !Number.isFinite(elapsedSeconds) ||
    elapsedSeconds < 0 ||
    !Number.isFinite(timeoutSeconds)
  ) {
    return { kind: 'invalid-input' }
  }
  if (snapshot.target === null) return { kind: 'no-selection' }
  if (snapshot.target.host) return { kind: 'located', target: snapshot.target }
  if (snapshot.error !== null)
    return { kind: 'not-found', error: snapshot.error }
  if (elapsedSeconds >= timeoutSeconds || snapshot.closed)
    return { kind: 'searching' }
  return { kind: 'pending' }
}

/** Observations from the caller, not permission requests or network operations. */
export type AllowObservation = {
  readonly host: string
  readonly lan: boolean
  readonly permission: 'allowed' | 'refused' | 'os-error'
}
export type AllowOutcome =
  | { readonly kind: 'invalid-input' }
  | {
      readonly kind: 'observed'
      readonly allowed: readonly string[]
      readonly refused: readonly string[]
      readonly adopt: string | null
      readonly clearError: boolean
    }

/** Models allow's first four requests. An OS error is treated as allowed, as upstream does. */
export function allowLocatedHosts(input: {
  readonly user: boolean
  readonly candidates: readonly LocateCandidate[]
  readonly observations: readonly AllowObservation[]
  readonly sameGeneration: boolean
}): AllowOutcome {
  if (
    input === null ||
    typeof input !== 'object' ||
    !Array.isArray(input.candidates) ||
    input.candidates.length > MAX_CANDIDATES ||
    !input.candidates.every(
      (candidate) =>
        candidate !== null &&
        typeof candidate === 'object' &&
        validHost(candidate.ip),
    ) ||
    !Array.isArray(input.observations) ||
    input.observations.length > MAX_CANDIDATES ||
    !input.observations.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        validHost(item.host) &&
        typeof item.lan === 'boolean' &&
        ['allowed', 'refused', 'os-error'].includes(item.permission),
    ) ||
    typeof input.user !== 'boolean' ||
    typeof input.sameGeneration !== 'boolean'
  )
    return { kind: 'invalid-input' }
  const offered = new Set(
    input.user ? input.candidates.map((candidate) => candidate.ip) : [],
  )
  const allowed: string[] = []
  const refused: string[] = []
  for (const observation of input.observations.slice(0, 4)) {
    if (!offered.has(observation.host) || !observation.lan) continue
    if (observation.permission === 'refused') refused.push(observation.host)
    else allowed.push(observation.host)
  }
  return {
    kind: 'observed',
    allowed,
    refused,
    adopt: allowed[0] ?? null,
    clearError: allowed.length > 0 && input.sameGeneration,
  }
}

export type ChooseOutcome =
  | { readonly kind: 'invalid-input' | 'not-offered' }
  | { readonly kind: 'probe'; readonly host: string }
  | { readonly kind: 'not-found'; readonly error: LocateError }
  | { readonly kind: 'chosen'; readonly address: string }

/** Call once before a probe, and again with the post-adoption snapshot to model its result. */
export function chooseLocatedPrinter(input: {
  readonly host: string
  readonly before: LocateSnapshot
  readonly after?: {
    readonly sameGeneration: boolean
    readonly snapshot: LocateSnapshot
  }
}): ChooseOutcome {
  if (
    input === null ||
    typeof input !== 'object' ||
    !validHost(input.host) ||
    !validSnapshot(input.before) ||
    (input.after !== undefined &&
      (input.after === null ||
        typeof input.after !== 'object' ||
        !validSnapshot(input.after.snapshot) ||
        typeof input.after.sameGeneration !== 'boolean'))
  ) {
    return { kind: 'invalid-input' }
  }
  if (
    input.before.target === null ||
    !input.before.error?.candidates.some(
      (candidate) => candidate.ip === input.host,
    )
  ) {
    return { kind: 'not-offered' }
  }
  if (input.after === undefined) return { kind: 'probe', host: input.host }
  const { snapshot, sameGeneration } = input.after
  if (sameGeneration && snapshot.error !== null && !snapshot.target?.host)
    return { kind: 'not-found', error: snapshot.error }
  return { kind: 'chosen', address: input.host }
}
