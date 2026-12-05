// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { boxLocalToGlobal, type FilamentMode } from './kobra-ace-box-mapping'
import { selectLoadedSlotsForPrint } from './kobra-ace-loaded-selection'

export interface AceActivitySlot {
  readonly index?: number | null
  readonly status?: number | string | null
}
export interface AceActivityBox {
  readonly id?: number | string | null
  readonly slots?: readonly AceActivitySlot[] | null
  readonly feed_status?: {
    readonly current_status?: number | string | null
    readonly slot_index?: number | string | null
    readonly type?: number | string | null
  } | null
}
export type AceSlotActivity = 'loading' | 'unloading' | 'loaded'

/** The selection primitive already implements the source's usability predicate. */
export function slotUsableForPrint(
  slot: { readonly status: number; readonly box_id: number },
  mode: string,
): boolean {
  const result = selectLoadedSlotsForPrint([{ ...slot, global_index: 0 }], mode)
  if (result.kind === 'selected') return result.slots.length > 0
  return (
    slot.status === 5 &&
    (mode === 'ace_hub' ||
      (mode === 'ace_direct' ? slot.box_id >= 0 : slot.box_id === -1))
  )
}

function num(
  value: number | string | null | undefined,
  fallback: number,
): number {
  if (value == null || (typeof value === 'string' && !value.trim()))
    return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** Activity by source global slot index. Inputs are observations and are never mutated. */
export function slotActivityMap(
  boxes: readonly AceActivityBox[],
  globalLoaded: number,
  mode: string,
  pendingLoadSlot = -1,
): Record<number, AceSlotActivity> {
  const out: Record<number, AceSlotActivity> = {}
  const headPos =
    boxes.reduce((max, box) => Math.max(max, num(box.id, -1)), -1) + 1
  for (const box of boxes) {
    const feed = box.feed_status
    const status = num(feed?.current_status, -1)
    const local = num(feed?.slot_index, -1)
    const type = num(feed?.type, -1)
    if (status === -1 || status === 10 || status === 11 || local < 0) continue
    const slots = box.slots ?? []
    const indexed = slots.some((slot) => slot.index != null)
    let fed: AceActivitySlot | undefined
    if (!indexed) fed = slots[local]
    else {
      const seen = new Set<number>()
      for (const slot of slots) {
        const index = slot.index
        if (
          typeof index !== 'number' ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= Math.max(slots.length, 1) ||
          seen.has(index)
        )
          continue
        seen.add(index)
        if (index === local) {
          fed = slot
          break
        }
      }
    }
    if (!fed || num(fed.status, 0) !== 5 || (type !== 1 && type !== 2)) continue
    const boxId = num(box.id, -1)
    const mapped = boxLocalToGlobal(boxId, local, mode as FilamentMode, headPos)
    // The source also accepts unknown modes and indices beyond the bounded mapping API.
    const global =
      mapped.kind === 'ok'
        ? mapped.value
        : (boxId === -1 ? (mode === 'ace_hub' ? headPos : 0) : boxId) * 4 +
          local
    if (type === 1 && pendingLoadSlot >= 0 && global !== pendingLoadSlot) {
      if (globalLoaded >= 0 && globalLoaded !== pendingLoadSlot)
        out[globalLoaded] = 'unloading'
      continue
    }
    if (type === 1 && globalLoaded >= 0 && global !== globalLoaded)
      out[globalLoaded] = 'unloading'
    out[global] = type === 1 ? 'loading' : 'unloading'
  }
  if (globalLoaded >= 0 && !(globalLoaded in out)) out[globalLoaded] = 'loaded'
  return out
}
