import { z } from 'zod'

/** Read-only spool summary mirrored from Spoolman. Display evidence only. */
export const MAX_INVENTORY_SPOOLS = 8
export const SPOOL_INVENTORY_STALE_MS = 30_000
// At most eight RGB/RGBA colors in the shared status frame.
export const SpoolMultiColorHexes = z
  .string()
  .regex(/^[0-9a-f]{6}(?:[0-9a-f]{2})?(?:,[0-9a-f]{6}(?:[0-9a-f]{2})?){1,7}$/i)
  .optional()
  .catch(undefined)
export const SpoolMultiColorDirection = z
  .enum(['coaxial', 'longitudinal'])
  .optional()
  .catch(undefined)
export const SpoolSummary = z.strictObject({
  /** Spoolman ID, scoped to the Connector's configured Spoolman service. */
  spoolId: z.number().int().positive().safe().optional(),
  name: z.string().max(32).nullable(),
  material: z.string().max(16).nullable(),
  colorHex: z
    .string()
    .regex(/^[0-9a-f]{6}$/)
    .nullable(),
  multiColorHexes: SpoolMultiColorHexes,
  multiColorDirection: SpoolMultiColorDirection,
  // Grams. Negative values are preserved, never clamped into availability.
  remainingGrams: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
  remainingPercent: z.number().min(0).max(100).optional(),
  location: z.string().max(32).nullable(),
  archived: z.boolean(),
})
export const SpoolInventory = z.strictObject({
  observedAt: z.number().int().nonnegative(),
  stale: z.boolean(),
  total: z.number().int().min(0).max(10_000),
  serviceId: z.string().uuid().optional(),
  spools: z.array(SpoolSummary).max(MAX_INVENTORY_SPOOLS),
})
export type SpoolSummary = z.infer<typeof SpoolSummary>
export type SpoolInventory = z.infer<typeof SpoolInventory>
