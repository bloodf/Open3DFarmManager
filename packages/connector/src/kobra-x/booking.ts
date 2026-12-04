// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { SpoolmanConfig } from '../spoolman/config.ts'
import type { SpoolmanSnapshot } from '../runtime/spoolman-provider.ts'
import type { KobraXJobUsage } from './usage.ts'

export type KobraXBookingSkip =
  | 'no-spool'
  | 'spool-not-found'
  | 'inventory-unavailable'
  | 'exceeds-remaining'
  | 'already-booked'
  | 'unresolved-identity'
  | 'invalid-usage'

export type KobraXBookingResult = { boxId?: number } & (
  | { slot: number; spoolId: number; grams: number; kind: 'booked' }
  | { slot: number; kind: 'skipped'; reason: KobraXBookingSkip }
  | { slot: number; spoolId: number; kind: 'failed' }
)

/** Records bookings per job and slot so a job is booked once. */
export function createKobraXBookingLedger() {
  const booked = new Set<string>()
  return {
    has: (jobKey: string, slot: number, boxId = 0) =>
      booked.has(JSON.stringify([jobKey, boxId, slot])),
    add: (jobKey: string, slot: number, boxId = 0) => {
      booked.add(JSON.stringify([jobKey, boxId, slot]))
    },
  }
}
export type KobraXBookingLedger = ReturnType<typeof createKobraXBookingLedger>

/**
 * Spoolman `PUT /api/v1/spool/{id}/use`. The origin follows the same local
 * policy as the read provider and no redirect is followed.
 */
export function createSpoolmanUseClient(options: {
  origin: string
  timeoutMs?: number
  fetch?: typeof fetch
}) {
  const origin = SpoolmanConfig.shape.origin.parse(options.origin)
  const timeoutMs = options.timeoutMs ?? 5000
  const request = options.fetch ?? fetch
  return async function use(spoolId: number, grams: number): Promise<boolean> {
    if (
      !Number.isSafeInteger(spoolId) ||
      spoolId <= 0 ||
      !Number.isFinite(grams) ||
      !(grams > 0)
    )
      return false
    try {
      const response = await request(
        new URL(`/api/v1/spool/${spoolId}/use`, origin),
        {
          method: 'PUT',
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ use_weight: grams }),
        },
      )
      await response.body?.cancel().catch(() => {})
      return response.status === 200
    } catch {
      return false
    }
  }
}

/**
 * Books a job's per-slot usage on the operator-mapped spools. The inventory
 * comes from the existing Spoolman provider snapshot; a spool that the
 * snapshot does not show, or that holds less than the usage, is never booked.
 */
export async function bookKobraXUsage(input: {
  usage: KobraXJobUsage
  /** Explicit "boxId:localSlot" keys; numeric keys are legacy first-box usage only. */
  slotSpools: Readonly<Record<string | number, number>>
  snapshot: SpoolmanSnapshot
  use(spoolId: number, grams: number): Promise<boolean>
  ledger: KobraXBookingLedger
}): Promise<KobraXBookingResult[]> {
  const results: KobraXBookingResult[] = []
  const items =
    input.snapshot.kind === 'observed' ? input.snapshot.inventory?.items : null
  for (const { boxId, slot, grams } of input.usage.slots) {
    const identity = { slot, ...(boxId !== undefined ? { boxId } : {}) }
    const key = boxId === undefined ? slot : `${boxId}:${slot}`
    const spoolId = Object.hasOwn(input.slotSpools, key)
      ? input.slotSpools[key]
      : undefined
    if (
      !Number.isSafeInteger(slot) ||
      slot < 0 ||
      slot > 3 ||
      (boxId !== undefined &&
        (!Number.isSafeInteger(boxId) || boxId < -1 || boxId > 3))
    ) {
      results.push({
        ...identity,
        kind: 'skipped',
        reason: 'unresolved-identity',
      })
    } else if (
      !Number.isFinite(grams) ||
      grams <= 0 ||
      (spoolId !== undefined &&
        (!Number.isSafeInteger(spoolId) || spoolId <= 0))
    ) {
      results.push({ ...identity, kind: 'skipped', reason: 'invalid-usage' })
    } else if (spoolId === undefined && boxId !== undefined) {
      results.push({
        ...identity,
        kind: 'skipped',
        reason: 'unresolved-identity',
      })
    } else if (spoolId === undefined) {
      results.push({ ...identity, kind: 'skipped', reason: 'no-spool' })
    } else if (!items) {
      results.push({
        ...identity,
        kind: 'skipped',
        reason: 'inventory-unavailable',
      })
    } else if (input.ledger.has(input.usage.jobKey, slot, boxId)) {
      results.push({ ...identity, kind: 'skipped', reason: 'already-booked' })
    } else {
      const spool = items.find((item) => item.id === spoolId)
      if (!spool) {
        results.push({
          ...identity,
          kind: 'skipped',
          reason: 'spool-not-found',
        })
      } else if (
        spool.remaining_weight !== null &&
        grams > spool.remaining_weight
      ) {
        results.push({
          ...identity,
          kind: 'skipped',
          reason: 'exceeds-remaining',
        })
      } else {
        // usage.Ledger.begin_use: reserve before sending. A failed or thrown
        // additive write has an unknown outcome and must never be repeated.
        input.ledger.add(input.usage.jobKey, slot, boxId)
        let applied = false
        try {
          applied = await input.use(spoolId, grams)
        } catch {
          /* Unknown outcome remains reserved. */
        }
        results.push(
          applied
            ? { ...identity, spoolId, grams, kind: 'booked' }
            : { ...identity, spoolId, kind: 'failed' },
        )
      }
    }
  }
  return results
}
