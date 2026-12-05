import { z } from 'zod'
import { RtcAssignmentRef } from './rtc-assignment-set.ts'

/** Read-only spool summary mirrored from Spoolman. Display evidence only. */
export const MAX_INVENTORY_SPOOLS = 8
export const SPOOL_INVENTORY_STALE_MS = 30_000
export const SpoolSummary = z.strictObject({
  /** Spoolman ID, scoped to the Connector's configured Spoolman service. */
  spoolId: z.number().int().positive().safe().optional(),
  name: z.string().max(32).nullable(),
  material: z.string().max(16).nullable(),
  colorHex: z
    .string()
    .regex(/^[0-9a-f]{6}$/)
    .nullable(),
  // Grams. Negative values are preserved, never clamped into availability.
  remainingGrams: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
  remainingPercent: z.number().min(0).max(100).optional(),
  location: z.string().max(32).nullable(),
  archived: z.boolean(),
})
export const MAX_RFID_DELIVERY_OFFERS = 16
export const RfidDeliveryOffer = z.strictObject({
  offerId: z.string().uuid(),
  assignmentId: RtcAssignmentRef.shape.assignmentId,
  printerKey: RtcAssignmentRef.shape.printerKey,
  slot: z
    .string()
    .min(1)
    .max(32)
    .refine((slot) => slot !== '__proto__' && !/^\d+$/.test(slot)),
  observedAt: z.number().int().nonnegative().safe(),
  row: SpoolSummary.extend({
    spoolId: z.number().int().positive().safe(),
    archived: z.literal(false),
  }),
})
export const SpoolInventory = z
  .strictObject({
    observedAt: z.number().int().nonnegative(),
    stale: z.boolean(),
    total: z.number().int().min(0).max(10_000),
    serviceId: z.string().uuid().optional(),
    spools: z.array(SpoolSummary).max(MAX_INVENTORY_SPOOLS),
    rfidOffers: z
      .array(RfidDeliveryOffer)
      .max(MAX_RFID_DELIVERY_OFFERS)
      .optional(),
  })
  .superRefine((inventory, ctx) => {
    const offers = inventory.rfidOffers ?? []
    if (offers.length > 0 && (!inventory.serviceId || inventory.stale)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Offers require a fresh inventory and serviceId',
      })
    }
    const ids = new Set<string>()
    const slots = new Set<string>()
    for (const offer of offers) {
      const id = offer.offerId.toLowerCase()
      const slot = JSON.stringify([offer.assignmentId, offer.slot])
      if (ids.has(id) || slots.has(slot)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate offer or assignment slot',
        })
      }
      ids.add(id)
      slots.add(slot)
    }
  })
export type RfidDeliveryOffer = z.infer<typeof RfidDeliveryOffer>
export type SpoolSummary = z.infer<typeof SpoolSummary>
export type SpoolInventory = z.infer<typeof SpoolInventory>
