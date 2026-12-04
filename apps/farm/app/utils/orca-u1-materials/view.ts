// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee:ui/src/core/spool-level.ts
// HeadCard linked paint precedence; see THIRD_PARTY_NOTICES.md.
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
    // HeadCard/headColours gives the linked spool's paint precedence over
    // the printer. Weight bindings must not hide that supported colour.
    // Current status inputs carry one colour only, not colours or winding.
    const paint =
      activeSpools?.find((spool) => spool.slot === view.key)?.colorHex ??
      observation?.colorHex
    // Printer observations use RGBA; legacy callers and ActiveSpool use RGB.
    // Validate the entire value before dropping alpha, never an arbitrary tail.
    const color =
      typeof paint === 'string' &&
      /^(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(paint)
        ? `#${paint.slice(0, 6)}`
        : null
    return {
      ...view,
      color,
      linked,
      rfid: observation?.rfid?.tag || null,
      sku: observation?.rfid?.sku || null,
    }
  })
}
