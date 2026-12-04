// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import {
  anycubicBoxMaterials,
  mergeAnycubicMaterials,
  type AnycubicMaterial,
} from '../anycubic/ace.ts'
import { normalizeMaterial } from '../../../shared/src/orca-kobra/kobra-rfid-material.ts'

/** Merge observations for the same box and slot without carrying a tag forward. */
export function mergeKobraBoxObservations(
  previous: readonly AnycubicMaterial[] | undefined,
  value: unknown,
): AnycubicMaterial[] | undefined {
  const incoming = anycubicBoxMaterials(value)
  if (!incoming || !Array.isArray(value)) return undefined
  const old = new Map(previous?.map((slot) => [slot.slot, slot]))
  const rawSlots = new Map<string, Record<string, unknown>>()
  for (const box of value) {
    if (!box || typeof box !== 'object' || Array.isArray(box)) continue
    if (!Number.isInteger(box.id) || box.id < -1 || box.id > 3) continue
    if (!Array.isArray(box.slots)) continue
    const slots = box.slots.slice(0, 4)
    const positional = slots.every(
      (slot: unknown) =>
        !slot ||
        typeof slot !== 'object' ||
        !('index' in slot) ||
        slot.index === undefined,
    )
    slots.forEach((slot: unknown, position: number) => {
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return
      const index = positional
        ? position
        : 'index' in slot
          ? slot.index
          : undefined
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        index < 0 ||
        index > 3
      )
        return
      rawSlots.set(`${box.id}:${index}`, slot as Record<string, unknown>)
    })
  }
  const observations = incoming.map((observation) => {
    const normalized = normalizeMaterial(observation.materialType)
    const { materialType: _materialType, ...other } = observation
    const slot: AnycubicMaterial =
      normalized.kind === 'ok' &&
      normalized.value &&
      normalized.value.length <= 64
        ? { ...other, materialType: normalized.value }
        : other
    const raw = rawSlots.get(slot.slot)
    const prior = old.get(slot.slot)
    if (!raw || !prior) return slot
    // A changed identity or an empty slot invalidates earlier spool observations.
    if (
      raw.status === 0 ||
      (typeof raw.type === 'string' && !raw.type.trim()) ||
      (slot.materialType !== undefined &&
        prior.materialType !== undefined &&
        slot.materialType !== prior.materialType) ||
      (slot.rfid?.tag !== undefined && slot.rfid.tag !== prior.rfid?.tag) ||
      (slot.rfid?.sku !== undefined && slot.rfid.sku !== prior.rfid?.sku)
    )
      return slot
    return {
      ...slot,
      ...(slot.materialType === undefined && prior.materialType !== undefined
        ? { materialType: prior.materialType }
        : {}),
      ...(slot.colorHex === undefined && prior.colorHex !== undefined
        ? { colorHex: prior.colorHex }
        : {}),
      ...(slot.remainingPercent === undefined &&
      prior.remainingPercent !== undefined
        ? { remainingPercent: prior.remainingPercent }
        : {}),
    }
  })
  return mergeAnycubicMaterials(previous, observations)
}
