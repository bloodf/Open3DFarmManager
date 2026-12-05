// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import { RtcAssignmentRef } from '../../../farm-protocol/src/rtc-assignment-set.ts'
import { spoolTagIds } from './identity.ts'
import type { SpoolmanSpool } from './read.ts'

type Spool = z.infer<typeof SpoolmanSpool>
export type IdentityField = 'tray_uuid' | 'tag_uid' | 'CARD_UID'
export type LiteralIdentity = Readonly<{
  field: IdentityField
  literal: string | readonly number[]
}>
export type OfferInput = Readonly<{
  scope: Readonly<{
    farmId: string
    printerKey: string
    assignmentId: string
    agentId: string
  }>
  viewGeneration: number
  serviceId: string
  slot: string
  observedAt: number
  inventoryObservedAt: number
  live: boolean
  // Data-only caller assertion. This pure calculation grants no permission.
  inventoryState: 'observed-exhaustive' | 'stale' | 'incomplete' | 'unavailable'
  moonrakerManaged: boolean
  slots: readonly string[]
  identities: readonly LiteralIdentity[]
  explicitSpoolId: number | null
  inventory: readonly Spool[]
}>
type Reason =
  | 'observation'
  | 'inventory'
  | 'slot'
  | 'moonraker'
  | 'unknown'
  | 'ambiguous'
  | 'archived'
  | 'conflicting-identity'
export type OfferResult =
  | Readonly<{ kind: 'unresolved'; reason: Reason }>
  | Readonly<{
      kind: 'offer'
      scope: OfferInput['scope']
      viewGeneration: number
      serviceId: string
      slot: string
      spoolId: number
      observedAt: number
      inventoryObservedAt: number
      evidence: readonly Readonly<{
        field: IdentityField
        literal: string | readonly number[]
        canonical: readonly string[]
      }>[]
    }>
const unresolved = (reason: Reason): OfferResult => ({
  kind: 'unresolved',
  reason,
})
const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0
const positive = (value: number) => Number.isSafeInteger(value) && value > 0

function tags(spool: Spool): Set<string> {
  const primary = spoolTagIds(spool.extra.tag)
  return primary.size
    ? primary
    : spoolTagIds([
        ...Object.values(spool.extra),
        ...Object.values(spool.filament.extra),
      ])
}

/** Pure data-only index, with no provider authentication or permission.
 * Build once per complete observation, never from a clipped display inventory.
 * Reject the entire preparation on budget failure, including unseen conflicts.
 */
export function prepareRfidInventory(inventory: readonly Spool[]) {
  const byTag = new Map<string, Spool[]>()
  const byId = new Map<number, Spool>()
  let valid = inventory.length <= 10_000
  let entries = 0
  let bytes = 0
  if (valid)
    for (const spool of inventory) {
      bytes += Buffer.byteLength(JSON.stringify(spool), 'utf8')
      if (
        !positive(spool.id) ||
        byId.has(spool.id) ||
        bytes > 4 * 1024 * 1024
      ) {
        valid = false
        break
      }
      byId.set(spool.id, spool)
      for (const tag of tags(spool)) {
        if (++entries > 100_000) {
          valid = false
          break
        }
        const rows = byTag.get(tag) ?? []
        // Two active rows prove ambiguity; one archived row proves presence.
        // Keeping more would turn each slot lookup into another inventory scan.
        if (
          rows.filter((row) => row.archived === spool.archived).length <
          (spool.archived ? 1 : 2)
        )
          rows.push(spool)
        byTag.set(tag, rows)
      }
      if (!valid) break
    }
  if (!valid) {
    byTag.clear()
    byId.clear()
  }
  return {
    row: (id: number) => byId.get(id),
    offer: (input: Omit<OfferInput, 'inventory'>): OfferResult =>
      matchRfidSpool(input, valid, byTag),
  }
}

export function offerRfidSpool(input: OfferInput): OfferResult {
  return prepareRfidInventory(input.inventory).offer(input)
}

function matchRfidSpool(
  input: Omit<OfferInput, 'inventory'>,
  valid: boolean,
  byTag: ReadonlyMap<string, readonly Spool[]>,
): OfferResult {
  const { scope } = input
  const ref = RtcAssignmentRef.safeParse({
    assignmentId: scope.assignmentId,
    agentId: scope.agentId,
    printerKey: scope.printerKey,
  })
  if (
    !input.live ||
    !BrowserDeviceUuid.safeParse(scope.farmId).success ||
    !ref.success ||
    ref.data.assignmentId !== scope.assignmentId ||
    ref.data.agentId !== scope.agentId ||
    !nonnegative(input.viewGeneration) ||
    !nonnegative(input.observedAt)
  )
    return unresolved('observation')
  if (
    input.inventoryState !== 'observed-exhaustive' ||
    !BrowserDeviceUuid.safeParse(input.serviceId).success ||
    !nonnegative(input.inventoryObservedAt) ||
    !valid
  )
    return unresolved('inventory')
  if (
    !input.slot ||
    input.slot.length > 32 ||
    input.slot === '__proto__' ||
    /^\d+$/.test(input.slot) ||
    input.slots.filter((s) => s === input.slot).length !== 1 ||
    new Set(input.slots).size !== input.slots.length
  )
    return unresolved('slot')
  if (input.moonrakerManaged) return unresolved('moonraker')
  if (input.explicitSpoolId !== null && !positive(input.explicitSpoolId))
    return unresolved('observation')
  if (
    input.identities.length > 3 ||
    new Set(input.identities.map((i) => i.field)).size !==
      input.identities.length
  )
    return unresolved('observation')
  const evidence: {
    field: IdentityField
    literal: string | readonly number[]
    canonical: readonly string[]
  }[] = []
  for (const identity of input.identities) {
    if (!['tray_uuid', 'tag_uid', 'CARD_UID'].includes(identity.field))
      return unresolved('observation')
    const literal = identity.literal
    if (
      typeof literal === 'string'
        ? literal.length > 64
        : !Array.isArray(literal) ||
          identity.field !== 'CARD_UID' ||
          literal.length > 64 ||
          literal.some((b) => !Number.isSafeInteger(b) || b < 0 || b > 255)
    )
      return unresolved('observation')
    const raw =
      typeof literal === 'string'
        ? literal
        : literal
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join('')
    const canonical = [...spoolTagIds(raw)]
    // Known absent source identities may fall back to another field. Unknown
    // nonzero evidence must participate, so it cannot hide a conflicting field.
    const absent =
      !raw.trim() ||
      /^0+$/.test(raw.replace(/[\s:\-"]/g, '')) ||
      (identity.field === 'CARD_UID' && raw.trim().toUpperCase() === 'NONE')
    if (canonical.length || !absent)
      evidence.push({
        field: identity.field,
        literal: typeof literal === 'string' ? literal : [...literal],
        canonical,
      })
  }
  if (!evidence.length) return unresolved('unknown')
  const matches = evidence.map((item) => [
    ...new Set(item.canonical.flatMap((tag) => byTag.get(tag) ?? [])),
  ])
  const active = matches.map((rows) => rows.filter((spool) => !spool.archived))
  if (active.some((rows) => rows.length > 1)) return unresolved('ambiguous')
  const found = active.flatMap((rows) => rows.map((row) => row.id))
  if (
    found.length &&
    (found.length !== evidence.length ||
      found.some((id) => id !== found[0]) ||
      (input.explicitSpoolId !== null && input.explicitSpoolId !== found[0]))
  )
    return unresolved('conflicting-identity')
  if (!found.length)
    return unresolved(
      matches.some((rows) => rows.length > 0) ? 'archived' : 'unknown',
    )
  return {
    kind: 'offer',
    scope: { ...scope },
    viewGeneration: input.viewGeneration,
    serviceId: input.serviceId,
    slot: input.slot,
    spoolId: found[0]!,
    observedAt: input.observedAt,
    inventoryObservedAt: input.inventoryObservedAt,
    evidence,
  }
}
