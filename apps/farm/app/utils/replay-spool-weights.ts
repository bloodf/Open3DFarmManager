// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// ui/src/logic/spools.ts: originalWeight (GPL-3.0-only).
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Upstream license: third_party/orca-ports/spooler-sync-selection/LICENSE.
import { computed, shallowRef, watch } from 'vue'
import { z } from 'zod'
import { slotBindingKey } from './slot-spools.ts'

export type ReplaySpoolWeights = {
  spoolmanRemainingWeight: number
  spoolmanInitialWeight: number
}
export type ReplayWeightSelection = {
  scope: string
  printerKey: string
  slot: string
  version: string
}
export type ReplayWeightReader = (
  selection: ReplayWeightSelection,
  signal: AbortSignal,
) => Promise<ReplaySpoolWeights | null>

const weight = z.number().finite().nonnegative().nullish()
const spoolSchema = z.object({
  id: z.number().int().positive(),
  archived: z.boolean(),
  remaining_weight: weight,
  initial_weight: weight,
  filament: z.object({ weight }),
})
const slotsSchema = z.object({
  assignments: z.array(
    z.object({
      farmId: z.string().optional(),
      spoolId: z.number().int().positive(),
      printerId: z.string(),
      slotKind: z.enum(['printer', 'ams', 'toolhead']),
      slotIndex: z.number().int().nonnegative(),
      unassignedAt: z.number().nullable(),
    }),
  ),
})

/** The source's originalWeight rule: an explicit initial weight wins. */
const originalWeight = (s: z.infer<typeof spoolSchema>) =>
  s.initial_weight !== undefined && s.initial_weight !== null
    ? s.initial_weight
    : s.filament.weight

/** Built-in farm library only. Never join its numeric IDs to external inventory. */
export async function readReplaySpoolWeights(
  farmId: string,
  assignmentId: string,
  slot: string,
  signal: AbortSignal,
): Promise<ReplaySpoolWeights | null> {
  const api = `/api/farms/${encodeURIComponent(farmId)}/spool-library`
  const options = {
    signal,
    retry: 0,
    timeout: 15_000,
    cache: 'no-store' as const,
  }
  const parsed = slotsSchema.safeParse(
    await $fetch<unknown>(`${api}/slots`, options),
  )
  if (!parsed.success) return null
  const bindings = parsed.data.assignments.filter(
    (a) =>
      a.unassignedAt === null &&
      a.printerId === assignmentId &&
      (a.farmId === undefined || a.farmId === farmId) &&
      `${a.slotKind}:${a.slotIndex}` === slotBindingKey(slot),
  )
  if (bindings.length !== 1) return null
  const binding = bindings[0]!
  const response = z
    .object({ item: spoolSchema })
    .safeParse(
      await $fetch<unknown>(`${api}/spools/${binding.spoolId}`, options),
    )
  if (!response.success || signal.aborted) return null
  const spool = response.data.item
  const initial = originalWeight(spool)
  if (
    spool.archived ||
    spool.id !== binding.spoolId ||
    spool.remaining_weight == null ||
    initial == null ||
    initial <= 0
  )
    return null
  return {
    spoolmanRemainingWeight: spool.remaining_weight,
    spoolmanInitialWeight: initial,
  }
}

/** Replay's display workflow. Every identity change invalidates pending and shown weights. */
export function useReplaySpoolWeights(
  selection: () => ReplayWeightSelection | null,
  reader: () => ReplayWeightReader | undefined,
) {
  const weights = shallowRef<ReplaySpoolWeights | null>(null)
  const currentSelection = computed(selection)
  const stop = watch(
    [() => JSON.stringify(currentSelection.value), reader],
    async ([_identity, read], _old, cleanup) => {
      const current = currentSelection.value
      weights.value = null
      if (!current || !read) return
      const controller = new AbortController()
      // A bounded display snapshot expires without silently retrying requests.
      const timer = setTimeout(() => {
        controller.abort()
        weights.value = null
      }, 30_000)
      cleanup(() => {
        controller.abort()
        clearTimeout(timer)
      })
      try {
        const value = await read(current, controller.signal)
        if (!controller.signal.aborted) weights.value = value
      } catch {
        // Optional display evidence: percentages remain available independently.
      }
    },
    { immediate: true, flush: 'sync' },
  )
  return { weights, stop }
}
