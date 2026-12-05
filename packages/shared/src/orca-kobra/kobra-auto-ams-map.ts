// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import {
  slotToPrintAmsIndex,
  type AceSlot,
  type FilamentMode,
  type MappingEntry,
  type Result,
} from './kobra-ace-box-mapping'

export type TraySlot = AceSlot & { box_pos: number }
export type TrayFilament = { colour?: string | null; type?: string | null }
const validIndex = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 4095
const refused = { kind: 'refused', reason: 'invalid-input' } as const
const limit = { kind: 'refused', reason: 'limit-exceeded' } as const

function entry(
  paint: number,
  slot: AceSlot,
  mode: FilamentMode,
  color: number[],
  material: string,
): Result<MappingEntry> {
  const index = slotToPrintAmsIndex(slot, mode)
  if (index.kind === 'refused') return index
  return {
    kind: 'ok',
    value: {
      paint_index: paint,
      ams_index: index.value,
      paint_color: color,
      ams_color: [...slot.color, 255],
      material_type: material,
    },
  }
}

export function buildAutoAmsBoxMapping(
  loaded: readonly AceSlot[],
  mode: FilamentMode,
): Result<MappingEntry[]> {
  if (loaded.length > 1024) return limit
  const byIndex = new Map<number, AceSlot>()
  for (const slot of loaded) {
    const valid = slotToPrintAmsIndex(slot, mode)
    if (valid.kind === 'refused') return valid
    if (!slot.external) byIndex.set(slot.global_index, slot)
  }
  if (!byIndex.size) return { kind: 'ok', value: [] }
  const top = Math.max(...byIndex.keys())
  const fallback = byIndex.get(top)
  if (!fallback) return refused
  const mapping: MappingEntry[] = []
  for (let i = 0; i <= top; i++) {
    const slot = byIndex.get(i) ?? fallback
    const item = entry(i, slot, mode, [255, 255, 255, 255], slot.type || 'PLA')
    if (item.kind === 'refused') return item
    mapping.push(item.value)
  }
  return { kind: 'ok', value: mapping }
}

export function autoMappingSlots(
  loaded: readonly Pick<AceSlot, 'global_index'>[],
): Result<Record<number, number>> {
  if (loaded.length > 1024) return limit
  if (!loaded.every((slot) => validIndex(slot.global_index))) return refused
  const indices = new Set(loaded.map((slot) => slot.global_index))
  const top = Math.max(-1, ...indices)
  const mapping: Record<number, number> = {}
  for (let i = 0; i <= top; i++) mapping[i] = indices.has(i) ? i : top
  return { kind: 'ok', value: mapping }
}

export function mappingFromTrays(
  trayIds: readonly number[],
  filaments: readonly (TrayFilament | null)[],
  slots: readonly TraySlot[],
  mode: FilamentMode,
): Result<{ mapping: MappingEntry[]; problems: string[] }> {
  if (trayIds.length > 1024 || filaments.length > 1024 || slots.length > 1024)
    return limit
  if (
    !trayIds.every((n) => Number.isSafeInteger(n)) ||
    !filaments.every(
      (f) =>
        f === null ||
        ((f.colour == null ||
          (typeof f.colour === 'string' && f.colour.length <= 256)) &&
          (f.type == null ||
            (typeof f.type === 'string' && f.type.length <= 256))),
    )
  )
    return refused
  for (const slot of slots) {
    if (
      !validIndex(slot.box_pos) ||
      !Number.isSafeInteger(slot.box_pos * 4 + slot.index)
    )
      return refused
    const valid = slotToPrintAmsIndex(slot, mode)
    if (valid.kind === 'refused') return valid
  }
  if (!['toolhead', 'ace_direct', 'ace_hub'].includes(mode)) return refused
  const mapping: MappingEntry[] = [],
    problems: string[] = []
  for (const [i, tray] of trayIds.entries()) {
    if (tray === -1) continue
    let fil = filaments[i]
    if (fil == null) {
      problems.push(
        `filament ${i + 1}: no filament description for tray ${tray}`,
      )
      fil = { colour: '#FFFFFF' }
    }
    const slot = slots.find((s) => s.box_pos * 4 + s.index === tray)
    if (!slot) {
      problems.push(`filament ${i + 1}: tray ${tray} does not exist`)
      continue
    }
    if (slot.status !== 5) {
      problems.push(
        `filament ${i + 1}: tray ${tray} is empty (slot status ${slot.status})`,
      )
      continue
    }
    if (
      (mode === 'ace_direct' && slot.box_id < 0) ||
      (mode === 'toolhead' && slot.box_id !== -1)
    ) {
      problems.push(
        `filament ${i + 1}: tray ${tray} is not usable for print in ${mode} mode`,
      )
      continue
    }
    if (slot.external) continue
    const hex = (fil.colour ?? '').trim().replace(/^#+/, '')
    let color: number[]
    if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) {
      const repr =
        fil.colour == null
          ? 'None'
          : `'${fil.colour.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
      problems.push(`filament ${i + 1}: invalid colour ${repr}, using white`)
      color = [255, 255, 255, 255]
    } else {
      color = hex.match(/../g)?.map((v) => parseInt(v, 16)) ?? []
      if (color.length === 3) color.push(255)
    }
    const item = entry(i, slot, mode, color, slot.type || fil.type || 'PLA')
    if (item.kind === 'refused') return item
    mapping.push(item.value)
  }
  return { kind: 'ok', value: { mapping, problems } }
}
