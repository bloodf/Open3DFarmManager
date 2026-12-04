// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export type FilamentMode = 'toolhead' | 'ace_direct' | 'ace_hub'
export type AceSlot = {
  global_index: number
  box_id: number
  index: number
  status: number
  type: string
  color: readonly [number, number, number]
  external?: boolean
}
export type Assignment = {
  slot_index?: number | string | null
  paint_index?: number
  is_used?: boolean
  paint_color?: readonly number[]
  material?: string
}
export type Filament = {
  slot_index: number
  color_hex?: string
  material?: string
}
export type MappingEntry = {
  paint_index: number
  ams_index: number
  paint_color: number[]
  ams_color: number[]
  material_type: string
}
export type Result<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit-exceeded' }

// Bound inputs before iteration or arithmetic. The limit exceeds typical physical configurations.
const MAX_INDEX = 4095
const MAX_ITEMS = 1024
const integer = (v: number, min = 0, max = MAX_INDEX) =>
  Number.isSafeInteger(v) && v >= min && v <= max
const validMode = (mode: FilamentMode) =>
  mode === 'toolhead' || mode === 'ace_direct' || mode === 'ace_hub'
const validSlot = (slot: AceSlot) =>
  integer(slot.global_index) &&
  integer(slot.box_id, -1, 1022) &&
  integer(slot.index, 0, slot.box_id === -1 ? MAX_INDEX : 3) &&
  Number.isFinite(slot.status) &&
  typeof slot.type === 'string' &&
  slot.type.length <= 256 &&
  Array.isArray(slot.color) &&
  slot.color.length === 3 &&
  slot.color.every((v) => integer(v, 0, 255)) &&
  (slot.external === undefined || typeof slot.external === 'boolean')

export function boxLocalToGlobal(
  boxId: number,
  localSlot: number,
  mode: FilamentMode,
  headPos = 0,
): Result<number> {
  if (
    !validMode(mode) ||
    !integer(boxId, -1, 1022) ||
    !integer(
      localSlot,
      0,
      boxId === -1 && mode !== 'ace_hub' ? MAX_INDEX : 3,
    ) ||
    !integer(headPos, 0, 1023)
  )
    return { kind: 'refused', reason: 'invalid-input' }
  return {
    kind: 'ok',
    value:
      (boxId === -1 ? (mode === 'ace_hub' ? headPos : 0) : boxId) * 4 +
      localSlot,
  }
}

export function slotToPrintAmsIndex(
  slot: AceSlot,
  mode: FilamentMode,
): Result<number> {
  if (!validMode(mode) || !validSlot(slot))
    return { kind: 'refused', reason: 'invalid-input' }
  return {
    kind: 'ok',
    value:
      mode === 'ace_hub'
        ? slot.box_id >= 0
          ? 4 + slot.box_id * 4 + slot.index
          : slot.index
        : slot.global_index,
  }
}

export function globalToBoxSlot(
  slots: readonly AceSlot[],
  globalIndex: number,
  mode: FilamentMode,
): Result<{ box_id: number; index: number }> {
  if (slots.length > MAX_ITEMS)
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (!validMode(mode) || !integer(globalIndex) || !slots.every(validSlot))
    return { kind: 'refused', reason: 'invalid-input' }
  const found = slots.find((slot) => slot.global_index === globalIndex)
  if (found)
    return { kind: 'ok', value: { box_id: found.box_id, index: found.index } }
  if (mode === 'toolhead')
    return { kind: 'ok', value: { box_id: -1, index: globalIndex } }
  const pos = Math.floor(globalIndex / 4)
  const head =
    mode === 'ace_hub' &&
    pos === slots.reduce((max, slot) => Math.max(max, slot.box_id), -1) + 1
  return {
    kind: 'ok',
    value: { box_id: head ? -1 : pos, index: globalIndex % 4 },
  }
}

function hexColor(text: string | undefined): number[] | undefined {
  if (typeof text !== 'string' || text.length > 256) return undefined
  const value = text.trim().replace(/^#+/, '')
  if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return undefined
  const color = value.match(/../g)?.map((part) => parseInt(part, 16))
  if (color?.length === 3) color.push(255)
  return color
}

export function buildAssignedAmsBoxMapping(
  assignments: readonly Assignment[],
  filaments: readonly Filament[],
  slots: readonly AceSlot[],
  mode: FilamentMode,
): Result<{ mapping: MappingEntry[]; unused: number; invalid: number }> {
  if (
    assignments.length > MAX_ITEMS ||
    filaments.length > MAX_ITEMS ||
    slots.length > MAX_ITEMS
  )
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (!validMode(mode) || !slots.every(validSlot))
    return { kind: 'refused', reason: 'invalid-input' }
  const mapping: MappingEntry[] = []
  let unused = 0,
    invalid = 0
  for (const [i, assignment] of assignments.entries()) {
    if (assignment.is_used === false) {
      unused++
      continue
    }
    const raw = assignment.slot_index
    const converted =
      typeof raw === 'number'
        ? Math.trunc(raw)
        : typeof raw === 'string' &&
            raw.length <= 32 &&
            /^\s*[+-]?\d+\s*$/.test(raw)
          ? Number(raw)
          : NaN
    if (!Number.isSafeInteger(converted)) {
      invalid++
      continue
    }
    if (converted < 0) {
      unused++
      continue
    }
    const slot = slots.find((item) => item.global_index === converted)
    if (
      !slot ||
      slot.status !== 5 ||
      (mode === 'ace_direct' && slot.box_id < 0) ||
      (mode === 'toolhead' && slot.box_id !== -1)
    ) {
      invalid++
      continue
    }
    if (slot.external) continue
    const paintIndex = assignment.paint_index ?? i
    const paint = filaments.find((item) => item.slot_index === paintIndex)
    if ((assignment.paint_color?.length ?? 0) > 4)
      return { kind: 'refused', reason: 'invalid-input' }
    const color = assignment.paint_color?.length
      ? [...assignment.paint_color]
      : (hexColor(paint?.color_hex) ?? [255, 255, 255, 255])
    if (
      !integer(paintIndex) ||
      color.length > 4 ||
      !color.every((v) => integer(v, 0, 255)) ||
      (assignment.material?.length ?? 0) > 256 ||
      (paint?.material?.length ?? 0) > 256
    )
      return { kind: 'refused', reason: 'invalid-input' }
    const print = slotToPrintAmsIndex(slot, mode)
    if (print.kind === 'refused') return print
    mapping.push({
      paint_index: paintIndex,
      ams_index: print.value,
      paint_color: color,
      ams_color: [...slot.color, 255],
      material_type:
        slot.type || assignment.material || paint?.material || 'PLA',
    })
  }
  return { kind: 'ok', value: { mapping, unused, invalid } }
}
