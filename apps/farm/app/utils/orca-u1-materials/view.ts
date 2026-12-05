// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import type { PrinterState } from '../../../../../packages/farm-protocol/src/state.ts'
import type { ActiveSpool } from '../../../../../packages/farm-protocol/src/status.ts'
import { farmSlotViews, type SlotBinding } from '../slot-spools.ts'

export function isU1Model(model: string | undefined): boolean {
  return (
    typeof model === 'string' && /^(?:snapmaker[\s_-]*)?u1$/i.test(model.trim())
  )
}

export function u1MaterialViews(
  materials: PrinterState['materials'],
  bindings?: Readonly<Record<string, SlotBinding | undefined>>,
  activeSpools?: readonly ActiveSpool[],
) {
  const views = farmSlotViews(materials, bindings, activeSpools)
  return views?.map((view) => {
    const observation = materials?.find(
      (material) => material.slot === view.key,
    )
    const linked =
      Boolean(bindings?.[view.key]) ||
      (activeSpools?.some((spool) => spool.slot === view.key) ?? false)
    return {
      ...view,
      linked,
      rfid: observation?.rfid?.tag || null,
      sku: observation?.rfid?.sku || null,
      // Only a reported `true` is shown; false or unknown proves nothing.
      filamentInlet: observation?.filamentInlet === true,
    }
  })
}
