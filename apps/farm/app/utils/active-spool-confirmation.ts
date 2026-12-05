// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Draft and confirmation guard for the manual active spool picker.
 *
 * Picking or typing a spool only creates a draft. A confirmation persists one
 * slot through the confirmed spool storage after the current farm, view
 * generation, printer assignment, live observation and inventory service are
 * checked again. Nothing here sends a printer command or proves that a spool
 * is physically installed; it records an operator selection only.
 */
import type { SpoolSummary } from '../../../../packages/farm-protocol/src/inventory.ts'
import {
  observationAge,
  spoolInventoryStale,
  type FarmRow,
  type FarmSpoolObservation,
} from './farm-view.ts'
import { moonrakerManagesSpool } from './slot-spools.ts'
import {
  readConfirmedSpools,
  removeConfirmedSpool,
  replaceConfirmedSpool,
  saveConfirmedSpool,
  type ConfirmedSpoolBinding,
  type ConfirmedSpoolScope,
  type SpoolStorage,
} from './confirmed-spool-storage.ts'

/** The inventory service the picker may confirm against right now. */
export type SpoolServiceContext =
  | {
      readonly kind: 'current'
      readonly serviceId: string
      readonly spools: readonly SpoolSummary[]
    }
  | {
      readonly kind: 'unavailable'
      readonly reason: 'absent' | 'ambiguous' | 'stale' | 'no-service'
    }

/** Selected farm, authenticated assignment and inventory service, together. */
export interface SpoolConfirmationContext {
  readonly scope: ConfirmedSpoolScope
  readonly viewGeneration: number
  /** Active assignment, authenticated, live, non-historical and fresh. */
  readonly live: boolean
  readonly moonrakerManaged: boolean
  /** Slots the live observation reports; empty unless live. */
  readonly slots: readonly string[]
  readonly service: SpoolServiceContext
}

export function spoolConfirmationContext(input: {
  readonly farmId: string
  readonly viewGeneration: number
  readonly row: FarmRow
  readonly inventory: readonly FarmSpoolObservation[]
  readonly now: { wall: number; mono: number }
}): SpoolConfirmationContext {
  const { row, now } = input
  const observation = row.observation
  const live =
    row.assignment.status === 'active' &&
    row.connection === 'authenticated' &&
    !!observation &&
    !observation.historical &&
    !observationAge(observation, now).stale
  const candidates = input.inventory.filter(
    (item) => item.agentId === row.assignment.agentId,
  )
  const only = candidates[0]
  const service: SpoolServiceContext =
    candidates.length === 0 || !only
      ? { kind: 'unavailable', reason: 'absent' }
      : candidates.length > 1
        ? { kind: 'unavailable', reason: 'ambiguous' }
        : spoolInventoryStale(only, now) || !only.inventory
          ? { kind: 'unavailable', reason: 'stale' }
          : !only.inventory.serviceId
            ? { kind: 'unavailable', reason: 'no-service' }
            : {
                kind: 'current',
                serviceId: only.inventory.serviceId,
                spools: only.inventory.spools,
              }
  return {
    scope: {
      farmId: input.farmId,
      printerKey: row.assignment.printerKey,
      assignmentId: row.assignment.assignmentId,
      agentId: row.assignment.agentId,
    },
    viewGeneration: input.viewGeneration,
    live,
    moonrakerManaged: moonrakerManagesSpool(row),
    slots:
      live && observation
        ? (observation.state.materials ?? []).map((material) => material.slot)
        : [],
    service,
  }
}

/** What the picker holds for one printer assignment. */
export interface ActiveSpoolSelection {
  readonly scope: ConfirmedSpoolScope
  readonly confirmed: Readonly<Record<string, ConfirmedSpoolBinding>>
  /** Persisted numeric selections: display only, never service evidence. */
  readonly unconfirmed: Readonly<Record<string, number>>
}

export type ActiveSpoolLoad =
  | { readonly kind: 'ready'; readonly selection: ActiveSpoolSelection }
  | { readonly kind: 'invalid'; readonly reason: 'scope' | 'data' | 'read' }

export function loadActiveSpoolSelection(
  storage: SpoolStorage | null,
  scope: ConfirmedSpoolScope,
): ActiveSpoolLoad {
  if (!storage) return { kind: 'invalid', reason: 'read' }
  const read = readConfirmedSpools(storage, scope)
  if (read.kind === 'invalid') return { kind: 'invalid', reason: read.reason }
  return {
    kind: 'ready',
    selection: {
      scope: { ...scope },
      // A present confirmed record is authoritative, even when empty.
      confirmed: read.kind === 'confirmed' ? { ...read.envelope.slots } : {},
      unconfirmed:
        read.kind === 'confirmed'
          ? { ...read.envelope.unconfirmed }
          : read.kind === 'legacy-unconfirmed'
            ? { ...read.slots }
            : {},
    },
  }
}

/** An unsaved pick, bound to the context it was made in. */
export interface SpoolConfirmationDraft {
  readonly scope: ConfirmedSpoolScope
  readonly viewGeneration: number
  readonly serviceId: string | null
  readonly slot: string
  readonly spoolId: number
}

export function createSpoolDraft(
  context: SpoolConfirmationContext,
  slot: string,
  spoolId: number,
): SpoolConfirmationDraft {
  return {
    scope: { ...context.scope },
    viewGeneration: context.viewGeneration,
    serviceId:
      context.service.kind === 'current' ? context.service.serviceId : null,
    slot,
    spoolId,
  }
}

function sameScope(a: ConfirmedSpoolScope, b: ConfirmedSpoolScope) {
  return (
    a.farmId === b.farmId &&
    a.printerKey === b.printerKey &&
    a.assignmentId === b.assignmentId &&
    a.agentId === b.agentId
  )
}

/** A farm, view, assignment or service change invalidates a draft. */
export function draftMatchesContext(
  draft: SpoolConfirmationDraft,
  context: SpoolConfirmationContext | null,
): boolean {
  return (
    !!context &&
    sameScope(draft.scope, context.scope) &&
    draft.viewGeneration === context.viewGeneration &&
    (context.service.kind === 'current'
      ? draft.serviceId === context.service.serviceId
      : draft.serviceId === null)
  )
}

export type SpoolConfirmationBlock =
  | 'context'
  | 'observation'
  | 'moonraker'
  | 'service'
  | 'slot'
  | 'absent'
  | 'duplicate'
  | 'archived'
  | 'assigned'

export type SpoolConfirmationCheck =
  | { readonly kind: 'ready'; readonly binding: ConfirmedSpoolBinding }
  | { readonly kind: 'blocked'; readonly reason: SpoolConfirmationBlock }

/** Rechecks everything a confirmation depends on, against the current context. */
export function checkSpoolConfirmation(
  draft: SpoolConfirmationDraft,
  context: SpoolConfirmationContext | null,
  selection: ActiveSpoolSelection | null,
): SpoolConfirmationCheck {
  if (
    !context ||
    !selection ||
    !sameScope(draft.scope, context.scope) ||
    !sameScope(selection.scope, context.scope) ||
    draft.viewGeneration !== context.viewGeneration
  )
    return { kind: 'blocked', reason: 'context' }
  if (!context.live) return { kind: 'blocked', reason: 'observation' }
  if (context.moonrakerManaged) return { kind: 'blocked', reason: 'moonraker' }
  const service = context.service
  if (service.kind !== 'current' || service.serviceId !== draft.serviceId)
    return { kind: 'blocked', reason: 'service' }
  if (!context.slots.includes(draft.slot))
    return { kind: 'blocked', reason: 'slot' }
  const rows = service.spools.filter((spool) => spool.spoolId === draft.spoolId)
  if (rows.length === 0) return { kind: 'blocked', reason: 'absent' }
  if (rows.length > 1) return { kind: 'blocked', reason: 'duplicate' }
  if (rows[0]?.archived) return { kind: 'blocked', reason: 'archived' }
  const elsewhere =
    Object.entries(selection.confirmed).some(
      ([slot, binding]) =>
        slot !== draft.slot &&
        binding.spoolId === draft.spoolId &&
        binding.serviceId === service.serviceId,
    ) ||
    Object.entries(selection.unconfirmed).some(
      ([slot, id]) => slot !== draft.slot && id === draft.spoolId,
    )
  if (elsewhere) return { kind: 'blocked', reason: 'assigned' }
  return {
    kind: 'ready',
    binding: { spoolId: draft.spoolId, serviceId: service.serviceId },
  }
}

export type SpoolStorageFailure = 'scope' | 'data' | 'read' | 'write'

export type SpoolConfirmationOutcome =
  | { readonly kind: 'confirmed'; readonly selection: ActiveSpoolSelection }
  | { readonly kind: 'blocked'; readonly reason: SpoolConfirmationBlock }
  | { readonly kind: 'failed'; readonly reason: SpoolStorageFailure }

/**
 * Confirms one draft slot. The selection returned on success comes from the
 * storage write itself; any failure leaves the slot unconfirmed.
 */
export function confirmSpoolDraft(input: {
  readonly storage: SpoolStorage | null
  readonly draft: SpoolConfirmationDraft
  readonly context: SpoolConfirmationContext | null
  readonly selection: ActiveSpoolSelection | null
}): SpoolConfirmationOutcome {
  const check = checkSpoolConfirmation(
    input.draft,
    input.context,
    input.selection,
  )
  if (check.kind === 'blocked') return check
  // The check already refused a missing selection; this narrows the type.
  if (!input.selection) return { kind: 'blocked', reason: 'context' }
  if (!input.storage) return { kind: 'failed', reason: 'read' }
  const fresh = loadActiveSpoolSelection(input.storage, input.draft.scope)
  if (fresh.kind === 'invalid') return { kind: 'failed', reason: fresh.reason }
  const freshCheck = checkSpoolConfirmation(
    input.draft,
    input.context,
    fresh.selection,
  )
  if (freshCheck.kind === 'blocked') return freshCheck
  const saved = saveConfirmedSpool(
    input.storage,
    input.draft.scope,
    input.draft.slot,
    check.binding,
  )
  if (saved.kind === 'failure') return { kind: 'failed', reason: saved.reason }
  return {
    kind: 'confirmed',
    selection: {
      scope: { ...input.draft.scope },
      confirmed: { ...saved.envelope.slots },
      unconfirmed: { ...saved.envelope.unconfirmed },
    },
  }
}

/** Explicit repair discards all old bindings, after checking a newly chosen draft. */
export function repairSpoolDraft(input: {
  readonly storage: SpoolStorage | null
  readonly draft: SpoolConfirmationDraft
  readonly context: SpoolConfirmationContext | null
}): SpoolConfirmationOutcome {
  const check = checkSpoolConfirmation(input.draft, input.context, {
    scope: input.draft.scope,
    confirmed: {},
    unconfirmed: {},
  })
  if (check.kind === 'blocked') return check
  if (!input.storage) return { kind: 'failed', reason: 'read' }
  // A different tab may have repaired the record since the choice was made.
  // Never replace a now-valid selection with a stale repair draft.
  const current = readConfirmedSpools(input.storage, input.draft.scope)
  if (current.kind !== 'invalid') return { kind: 'blocked', reason: 'context' }
  if (current.reason === 'read') return { kind: 'failed', reason: 'read' }
  const saved = replaceConfirmedSpool(
    input.storage,
    input.draft.scope,
    input.draft.slot,
    check.binding,
  )
  if (saved.kind === 'failure') return { kind: 'failed', reason: saved.reason }
  return {
    kind: 'confirmed',
    selection: {
      scope: { ...input.draft.scope },
      confirmed: { ...saved.envelope.slots },
      unconfirmed: { ...saved.envelope.unconfirmed },
    },
  }
}

/** Saved unavailable slots are display/removal only, never invented live slots. */
export function unavailableSpoolSlots(
  selection: ActiveSpoolSelection | null,
  supported: readonly string[],
): string[] {
  return selection
    ? [
        ...new Set([
          ...Object.keys(selection.confirmed),
          ...Object.keys(selection.unconfirmed),
        ]),
      ].filter((slot) => !supported.includes(slot))
    : []
}

export type SpoolRemovalOutcome =
  | { readonly kind: 'removed'; readonly selection: ActiveSpoolSelection }
  | { readonly kind: 'failed'; readonly reason: SpoolStorageFailure }

/**
 * Removes one slot locally. The write keeps an authoritative, possibly empty,
 * confirmed record so a legacy selection never comes back. No command is sent.
 */
export function removeSpoolSelection(input: {
  readonly storage: SpoolStorage | null
  readonly selection: ActiveSpoolSelection
  readonly scope: ConfirmedSpoolScope
  readonly slot: string
}): SpoolRemovalOutcome {
  if (!sameScope(input.selection.scope, input.scope))
    return { kind: 'failed', reason: 'scope' }
  if (!input.storage) return { kind: 'failed', reason: 'read' }
  const saved = removeConfirmedSpool(input.storage, input.scope, input.slot)
  if (saved.kind === 'failure') return { kind: 'failed', reason: saved.reason }
  return {
    kind: 'removed',
    selection: {
      scope: { ...input.scope },
      confirmed: { ...saved.envelope.slots },
      unconfirmed: { ...saved.envelope.unconfirmed },
    },
  }
}

/**
 * Spool ids the card may draw for reported slots: unconfirmed selections
 * and confirmations of the current service only. Display data, never grams
 * evidence; another scope yields nothing from this selection.
 */
export function selectionDisplayAssignments(
  selection: ActiveSpoolSelection | undefined,
  context: SpoolConfirmationContext,
): Record<string, number> | undefined {
  if (!selection || !sameScope(selection.scope, context.scope)) return undefined
  const service = context.service
  const confirmed = Object.entries(selection.confirmed).filter(
    ([, binding]) =>
      service.kind === 'current' && binding.serviceId === service.serviceId,
  )
  const display = {
    ...selection.unconfirmed,
    ...Object.fromEntries(
      confirmed.map(([slot, binding]) => [slot, binding.spoolId]),
    ),
  }
  return Object.fromEntries(
    Object.entries(display).filter(([slot]) => context.slots.includes(slot)),
  )
}
