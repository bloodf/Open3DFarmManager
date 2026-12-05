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
  // Provider attests a fresh, bounded, exhausted read with no locally known invalidation.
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

export function offerRfidSpool(input: OfferInput): OfferResult {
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
    input.inventory.some((s) => !positive(s.id)) ||
    new Set(input.inventory.map((s) => s.id)).size !== input.inventory.length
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
          literal.some((b) => !Number.isSafeInteger(b))
    )
      return unresolved('observation')
    const raw =
      typeof literal === 'string'
        ? literal
        : literal
            .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
            .join('')
    const canonical = [...spoolTagIds(raw)]
    if (canonical.length)
      evidence.push({
        field: identity.field,
        literal: typeof literal === 'string' ? literal : [...literal],
        canonical,
      })
  }
  if (!evidence.length) return unresolved('unknown')
  const rows = input.inventory.map((spool) => ({ spool, tags: tags(spool) }))
  const matches = evidence.map((item) =>
    rows.filter((row) => item.canonical.some((tag) => row.tags.has(tag))),
  )
  const active = matches.map((rows) =>
    rows.filter((row) => !row.spool.archived),
  )
  if (active.some((rows) => rows.length > 1)) return unresolved('ambiguous')
  const found = active.flatMap((rows) => rows.map((row) => row.spool.id))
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
