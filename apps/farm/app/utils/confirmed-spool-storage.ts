// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceUuid } from '../../../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  SpoolInventory,
  SpoolSummary,
} from '../../../../packages/farm-protocol/src/inventory.ts'
import { RtcAssignmentRef } from '../../../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { ActiveSpool } from '../../../../packages/farm-protocol/src/status.ts'

export interface SpoolStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const scopeSchema = RtcAssignmentRef.extend({ farmId: BrowserDeviceUuid })
const slotSchema = ActiveSpool.shape.slot.refine((slot) => slot !== '__proto__')
const bindingSchema = z.strictObject({
  spoolId: SpoolSummary.shape.spoolId.unwrap(),
  serviceId: SpoolInventory.shape.serviceId.unwrap(),
})
const slotsSchema = z
  .record(slotSchema, bindingSchema)
  .refine((slots) => Object.keys(slots).length <= 17)
const legacySchema = z
  .record(slotSchema, SpoolSummary.shape.spoolId.unwrap())
  .refine((slots) => Object.keys(slots).length <= 17)
const envelopeSchema = scopeSchema.extend({
  version: z.literal(2),
  slots: slotsSchema,
  unconfirmed: legacySchema.default({}),
})
// Check raw own keys before Zod can omit prototype-sensitive properties.
function hasForbiddenKey(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.hasOwn(value, '__proto__')
  )
}
function parseEnvelope(value: unknown) {
  if (
    typeof value === 'object' &&
    value !== null &&
    (('slots' in value && hasForbiddenKey(value.slots)) ||
      ('unconfirmed' in value && hasForbiddenKey(value.unconfirmed)))
  )
    return null
  const result = envelopeSchema.safeParse(value)
  return result.success ? result.data : null
}
export type ConfirmedSpoolScope = z.input<typeof scopeSchema>
export type ConfirmedSpoolBinding = z.infer<typeof bindingSchema>
export type ConfirmedSpoolEnvelope = z.infer<typeof envelopeSchema>
export type ConfirmedSpoolRead =
  | { kind: 'absent' }
  | { kind: 'legacy-unconfirmed'; slots: Record<string, number> }
  | { kind: 'confirmed'; envelope: ConfirmedSpoolEnvelope }
  | { kind: 'invalid'; reason: 'scope' | 'data' | 'read' }
export type ConfirmedSpoolWrite =
  | { kind: 'saved'; envelope: ConfirmedSpoolEnvelope }
  | { kind: 'failure'; reason: 'scope' | 'data' | 'read' | 'write' }

// This bound applies before JSON.parse as well as before writes.
export const MAX_CONFIRMED_SPOOL_BYTES = 16384
export function confirmedSpoolStorageKey(
  scope: Pick<ConfirmedSpoolScope, 'farmId' | 'printerKey'>,
): string {
  return `openfarm.active-spool.v2.${scope.farmId}.${scope.printerKey}`
}
function bounded(raw: string): boolean {
  return (
    raw.length <= MAX_CONFIRMED_SPOOL_BYTES &&
    new TextEncoder().encode(raw).byteLength <= MAX_CONFIRMED_SPOOL_BYTES
  )
}
function parseJson(raw: string): unknown {
  return JSON.parse(raw)
}
function validScope(scope: ConfirmedSpoolScope): boolean {
  const checked = scopeSchema.safeParse(scope)
  if (
    !checked.success ||
    Object.keys(scope).length !== 4 ||
    Object.entries(checked.data).some(
      ([key, value]) => scope[key as keyof ConfirmedSpoolScope] !== value,
    )
  )
    return false
  return true
}
export function readConfirmedSpools(
  storage: SpoolStorage,
  scope: ConfirmedSpoolScope,
): ConfirmedSpoolRead {
  if (!validScope(scope)) return { kind: 'invalid', reason: 'scope' }
  let raw: string | null
  try {
    raw = storage.getItem(confirmedSpoolStorageKey(scope))
  } catch {
    return { kind: 'invalid', reason: 'read' }
  }
  if (raw !== null) {
    try {
      if (!bounded(raw)) return { kind: 'invalid', reason: 'data' }
      const result = parseEnvelope(parseJson(raw))
      if (!result) return { kind: 'invalid', reason: 'data' }
      const envelope = result
      if (
        envelope.farmId !== scope.farmId ||
        envelope.printerKey !== scope.printerKey ||
        envelope.assignmentId !== scope.assignmentId ||
        envelope.agentId !== scope.agentId
      )
        return { kind: 'invalid', reason: 'scope' }
      return { kind: 'confirmed', envelope }
    } catch {
      return { kind: 'invalid', reason: 'data' }
    }
  }
  try {
    raw = storage.getItem(
      `openfarm.active-spool.${scope.farmId}.${scope.printerKey}`,
    )
    if (raw === null) return { kind: 'absent' }
    if (!bounded(raw)) return { kind: 'invalid', reason: 'data' }
    const value = parseJson(raw)
    if (hasForbiddenKey(value)) return { kind: 'invalid', reason: 'data' }
    const result = legacySchema.safeParse(value)
    return result.success
      ? { kind: 'legacy-unconfirmed', slots: result.data }
      : { kind: 'invalid', reason: 'data' }
  } catch {
    return { kind: 'invalid', reason: raw === null ? 'read' : 'data' }
  }
}
function writeSlot(
  storage: SpoolStorage,
  scope: ConfirmedSpoolScope,
  slot: string,
  binding: ConfirmedSpoolBinding | null,
  replace = false,
): ConfirmedSpoolWrite {
  if (
    !slotSchema.safeParse(slot).success ||
    (binding !== null && !bindingSchema.safeParse(binding).success)
  )
    return { kind: 'failure', reason: 'data' }
  if (!validScope(scope)) return { kind: 'failure', reason: 'scope' }
  const current: ConfirmedSpoolRead = replace
    ? { kind: 'absent' }
    : readConfirmedSpools(storage, scope)
  if (current.kind === 'invalid')
    return { kind: 'failure', reason: current.reason }
  const slots =
    current.kind === 'confirmed' ? { ...current.envelope.slots } : {}
  const unconfirmed =
    current.kind === 'confirmed'
      ? { ...current.envelope.unconfirmed }
      : current.kind === 'legacy-unconfirmed'
        ? { ...current.slots }
        : {}
  delete unconfirmed[slot]
  if (binding === null) delete slots[slot]
  else
    Object.defineProperty(slots, slot, {
      value: binding,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  const parsed = envelopeSchema.safeParse({
    ...scope,
    version: 2,
    slots,
    unconfirmed,
  })
  if (!parsed.success) return { kind: 'failure', reason: 'data' }
  const raw = JSON.stringify(parsed.data)
  if (!bounded(raw)) return { kind: 'failure', reason: 'data' }
  try {
    storage.setItem(confirmedSpoolStorageKey(scope), raw)
    return { kind: 'saved', envelope: parsed.data }
  } catch {
    return { kind: 'failure', reason: 'write' }
  }
}
export function saveConfirmedSpool(
  storage: SpoolStorage,
  scope: ConfirmedSpoolScope,
  slot: string,
  binding: ConfirmedSpoolBinding,
): ConfirmedSpoolWrite {
  return writeSlot(storage, scope, slot, binding)
}
export function removeConfirmedSpool(
  storage: SpoolStorage,
  scope: ConfirmedSpoolScope,
  slot: string,
): ConfirmedSpoolWrite {
  return writeSlot(storage, scope, slot, null)
}

/** Caller must recheck the current authenticated live assignment and confirmation evidence. */
export function replaceConfirmedSpool(
  storage: SpoolStorage,
  scope: ConfirmedSpoolScope,
  slot: string,
  binding: ConfirmedSpoolBinding,
): ConfirmedSpoolWrite {
  return writeSlot(storage, scope, slot, binding, true)
}
