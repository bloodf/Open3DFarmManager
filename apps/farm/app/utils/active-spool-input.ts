// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Manual spool id entry, shared by the farm UI.
 *
 * The protocol (`ActiveSpool.spoolId`) and the persisted reader only accept
 * positive integer ids, so an entry is read and checked here before anything
 * is mutated, written or emitted.
 */

/**
 * Bounded decimal grammar: up to 15 digits, so every accepted id stays a
 * safe integer.
 */
const SPOOL_ID_PATTERN = /^\d{1,15}$/

/** What one operator entry means. */
export type ActiveSpoolIdEntry =
  | { readonly kind: 'blank' }
  | { readonly kind: 'id'; readonly id: number }
  | { readonly kind: 'invalid' }

/**
 * Reads one operator entry for a slot.
 *
 * A blank entry clears the slot. A decimal id of up to 15 digits is accepted
 * when it is a positive safe integer; zero, malformed, nonfinite and unsafe
 * ids are refused.
 */
export function parseActiveSpoolIdEntry(
  raw: string | number | undefined | null,
): ActiveSpoolIdEntry {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { kind: 'invalid' }
    if (!Number.isSafeInteger(raw) || raw <= 0) return { kind: 'invalid' }
    // The same 15 digit bound the text form has.
    if (!SPOOL_ID_PATTERN.test(String(raw))) return { kind: 'invalid' }
    return { kind: 'id', id: raw }
  }
  const text = (raw ?? '').trim()
  if (!text) return { kind: 'blank' }
  if (!SPOOL_ID_PATTERN.test(text)) return { kind: 'invalid' }
  const id = Number(text)
  if (!Number.isSafeInteger(id) || id <= 0) return { kind: 'invalid' }
  return { kind: 'id', id }
}

/** What saving one slot does. */
export type ActiveSpoolSavePlan =
  | { readonly kind: 'blocked' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'cleared'; readonly assignments: Record<string, number> }
  | {
      readonly kind: 'assigned'
      readonly assignments: Record<string, number>
      readonly id: number
    }

export interface ActiveSpoolSaveRequest {
  /** The assignments as they are now. */
  readonly assignments: Readonly<Record<string, number>>
  /** The slot being saved. */
  readonly slot: string
  /** The operator entry, as typed. */
  readonly raw: string | number | undefined | null
  /** Manual assignment is off, so nothing may change. */
  readonly disabled: boolean
}

/**
 * Decides what saving a slot does, without touching any state.
 *
 * A blocked save and a refused id both change nothing. A blank entry clears
 * the slot. A valid id replaces that slot's id and keeps the other slots.
 * The returned assignments are always a fresh record, so the caller's own
 * state is never shared with the plan.
 */
export function planActiveSpoolSave(
  request: ActiveSpoolSaveRequest,
): ActiveSpoolSavePlan {
  if (request.disabled) return { kind: 'blocked' }
  const entry = parseActiveSpoolIdEntry(request.raw)
  if (entry.kind === 'invalid') return { kind: 'refused' }
  const next: Record<string, number> = { ...request.assignments }
  if (entry.kind === 'blank') {
    delete next[request.slot]
    return { kind: 'cleared', assignments: next }
  }
  next[request.slot] = entry.id
  return { kind: 'assigned', assignments: next, id: entry.id }
}

/**
 * A detached copy of the assignments, for the emitted payload: whoever
 * receives it can never reach the component's own state.
 */
export function cloneActiveSpoolAssignments(
  source: Readonly<Record<string, number>>,
): Record<string, number> {
  return { ...source }
}
