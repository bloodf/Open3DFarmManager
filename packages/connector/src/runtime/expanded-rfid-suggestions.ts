// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import type {
  AuthenticatedExpandedInventoryObservation,
  ExpandedInventoryObservationLocalState,
} from '../../../farm-protocol/src/expanded-inventory-attestation.ts'
import { RfidDeliveryOffer } from '../../../farm-protocol/src/inventory.ts'
import {
  SpoolReadScope,
  SPOOL_READ_FRAME_LIMIT,
} from '../../../farm-protocol/src/spool-inventory-read.ts'
import type { InventoryServiceObservation } from './inventory-service-observation.ts'
import type { RfidOfferProposal } from './rfid-offer-provider.ts'

const proposal = z.object({
  offerId: RfidDeliveryOffer.shape.offerId,
  result: z.object({
    kind: z.literal('offer'),
    scope: SpoolReadScope.omit({ serviceId: true }),
    serviceId: SpoolReadScope.shape.serviceId,
    viewGeneration: z.number().int().nonnegative().safe(),
    slot: RfidDeliveryOffer.shape.slot,
    spoolId: z.number().int().positive().safe(),
    observedAt: RfidDeliveryOffer.shape.observedAt,
    inventoryObservedAt: z.number().int().nonnegative().safe(),
    evidence: z.array(
      z.object({
        field: z.enum(['tray_uuid', 'tag_uid', 'CARD_UID']),
        literal: z.union([z.string(), z.array(z.number())]),
        canonical: z.array(z.string()),
      }),
    ),
  }),
  row: RfidDeliveryOffer.shape.row,
})

/** Inactive local gate. All callbacks are Connector-owned, never browser input.
 * The view producer must bind its generation and currentness to the same provider.
 * This function neither transports rows nor grants access to a read channel.
 */
export async function expandedRfidSuggestions(input: {
  observation: AuthenticatedExpandedInventoryObservation | null
  localCurrent: () => ExpandedInventoryObservationLocalState | null
  service: InventoryServiceObservation
  currentService: () => Promise<InventoryServiceObservation | null>
  view: {
    generation: number
    isCurrent: () => boolean
    snapshot: () => readonly RfidOfferProposal[]
  }
}): Promise<{
  offers: z.infer<typeof RfidDeliveryOffer>[]
  truncated: boolean
}> {
  const empty = { offers: [], truncated: false }
  try {
    const observation = input.observation
    const local = input.localCurrent()
    if (
      !observation ||
      !local ||
      !observation.isCurrent() ||
      !input.view.isCurrent()
    )
      return empty
    const { scope } = local.context
    const claims = observation.claims
    const service = input.service
    const matchesService = (value: InventoryServiceObservation | null) =>
      !!value &&
      value.farmId === scope.farmId &&
      value.agentId === scope.agentId &&
      value.assignmentId === scope.assignmentId &&
      value.printerKey === scope.printerKey &&
      value.serviceId === scope.serviceId &&
      value.epoch === local.context.service_epoch &&
      value.configurationRevision === local.context.configuration_revision
    const live = () =>
      observation.isCurrent() &&
      input.localCurrent() === local &&
      input.view.isCurrent()
    if (
      !['operator', 'admin', 'owner'].includes(claims.farm_role) ||
      claims.farm_id !== scope.farmId ||
      claims.agent_id !== scope.agentId ||
      claims.assignment_id !== scope.assignmentId ||
      claims.printer_key !== scope.printerKey ||
      claims.service_id !== scope.serviceId ||
      !matchesService(service) ||
      !Number.isSafeInteger(input.view.generation) ||
      input.view.generation < 0
    )
      return empty
    const currentService = async () => {
      if (!(await service.isCurrent()) || !live()) return false
      const current = await input.currentService()
      if (!current || !matchesService(current) || !live()) return false
      return (await current.isCurrent()) && live()
    }
    if (!(await currentService())) return empty
    const original = input.view.snapshot()
    const parsed = z.array(proposal).safeParse(original)
    if (!parsed.success || !live()) return empty
    const ids = new Set<string>(),
      slots = new Set<string>()
    const offers: z.infer<typeof RfidDeliveryOffer>[] = []
    for (const item of parsed.data) {
      const r = item.result
      const slotKey = JSON.stringify([r.scope.assignmentId, r.slot])
      if (
        ids.has(item.offerId) ||
        slots.has(slotKey) ||
        item.row.spoolId !== r.spoolId
      )
        return empty
      ids.add(item.offerId)
      slots.add(slotKey)
      if (r.viewGeneration !== input.view.generation) return empty
      if (
        r.scope.farmId !== scope.farmId ||
        r.scope.agentId !== scope.agentId ||
        r.scope.assignmentId !== scope.assignmentId ||
        r.scope.printerKey !== scope.printerKey ||
        r.serviceId !== scope.serviceId
      )
        continue
      offers.push(
        RfidDeliveryOffer.parse({
          offerId: item.offerId,
          assignmentId: r.scope.assignmentId,
          printerKey: r.scope.printerKey,
          slot: r.slot,
          observedAt: r.observedAt,
          row: item.row,
        }),
      )
    }
    if (
      !(await currentService()) ||
      JSON.stringify(input.view.snapshot()) !== JSON.stringify(original) ||
      !live()
    )
      return empty
    const result = { offers: offers.slice(0, 2), truncated: offers.length > 2 }
    if (
      new TextEncoder().encode(JSON.stringify(result)).length >
      SPOOL_READ_FRAME_LIMIT
    )
      return empty
    return result
  } catch {
    return empty
  }
}
