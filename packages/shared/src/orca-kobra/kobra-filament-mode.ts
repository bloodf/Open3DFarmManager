// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export type KobraFilamentMode = 'toolhead' | 'ace_direct' | 'ace_hub'

export interface KobraFilamentSlot {
  globalIndex: number
  boxId: number
  boxPosition: number
  index: number
  status: number
  materialType: string
  color: readonly [red: number, green: number, blue: number]
  rfid: number | null
  sku: string | null
  remainingPercent: number | null
  weightGrams: number | null
  brand: string
  materialName: string
  activity: ''
  external?: true
}

type FilamentReportRefusal = {
  kind: 'refused'
  reason:
    | 'invalid-box-list'
    | 'invalid-box-id'
    | 'invalid-slot-list'
    | 'unsupported-slot-metadata'
    | 'report-limit'
    | 'duplicate-box-id'
}

export type KobraFilamentModeResult =
  { kind: 'observed'; mode: KobraFilamentMode } | FilamentReportRefusal

export type KobraFilamentSlotsResult =
  | {
      kind: 'observed'
      mode: KobraFilamentMode
      slots: readonly KobraFilamentSlot[]
      /** Reported loaded tray, or -1 when the report indicates no loaded tray. */
      loadedGlobalIndex: number
    }
  | FilamentReportRefusal

interface Box {
  id: number
  slots: readonly unknown[]
  loadedSlot: number
}

const reportLimit = 64
const textLimit = 256
const aceSlotCount = 4
const hubHolderSlotCount = 3
const maxBoxId = Math.floor(Number.MAX_SAFE_INTEGER / aceSlotCount) - 1
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const slotFields = new Set([
  'index',
  'status',
  'type',
  'color',
  'rfid',
  'sku',
  'consumables_percent',
  'weight',
  'brand_name',
  'material_name',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'boolean') return Number(value)
  if (typeof value === 'string') {
    if (value.length > textLimit || !decimal.test(value.trim()))
      return undefined
    value = Number(value)
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function scalarText(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, textLimit)
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : ''
}

function readBoxes(input: unknown) {
  if (!Array.isArray(input))
    return { kind: 'refused', reason: 'invalid-box-list' } as const
  if (input.length > reportLimit)
    return { kind: 'refused', reason: 'report-limit' } as const

  const boxes = new Map<number, Box>()
  for (const raw of input) {
    if (!isRecord(raw))
      return { kind: 'refused', reason: 'invalid-box-id' } as const
    const id = raw.id === -1 ? -1 : finiteNumber(raw.id)
    if (
      id === undefined ||
      !Number.isSafeInteger(id) ||
      (id < 0 && raw.id !== -1) ||
      id > maxBoxId ||
      typeof raw.id === 'boolean'
    )
      return { kind: 'refused', reason: 'invalid-box-id' } as const
    if (boxes.has(id))
      return { kind: 'refused', reason: 'duplicate-box-id' } as const

    const slots = raw.slots ?? []
    if (!Array.isArray(slots))
      return { kind: 'refused', reason: 'invalid-slot-list' } as const
    if (slots.length > reportLimit)
      return { kind: 'refused', reason: 'report-limit' } as const
    const loaded = finiteNumber(raw.loaded_slot)
    boxes.set(id, {
      id,
      slots,
      loadedSlot:
        loaded !== undefined && Number.isSafeInteger(loaded) && loaded >= 0
          ? loaded
          : -1,
    })
  }

  const head = boxes.get(-1)
  const aces = [...boxes.values()].filter((box) => box.id >= 0)
  const mode: KobraFilamentMode =
    aces.length === 0 ? 'toolhead' : head ? 'ace_hub' : 'ace_direct'
  return { kind: 'observed', mode, head, aces } as const
}

/** Derive the filament topology from a native multi_color_box report. */
export function detectFilamentMode(boxes: unknown): KobraFilamentModeResult {
  const report = readBoxes(boxes)
  if (report.kind === 'refused') return report
  return { kind: 'observed', mode: report.mode }
}

function slotColor(value: unknown): KobraFilamentSlot['color'] {
  if (!Array.isArray(value) || value.length < 3) return [255, 255, 255]
  const channel = (part: unknown) =>
    Math.max(0, Math.min(255, Math.trunc(finiteNumber(part) ?? 0)))
  return [channel(value[0]), channel(value[1]), channel(value[2])]
}

function makeSlot(
  raw: Record<string, unknown>,
  boxId: number,
  boxPosition: number,
  index: number,
): KobraFilamentSlot {
  const brand = scalarText(raw.brand_name)
  return {
    globalIndex: boxPosition * aceSlotCount + index,
    boxId,
    boxPosition,
    index,
    status: finiteNumber(raw.status) ?? 0,
    materialType: scalarText(raw.type),
    color: slotColor(raw.color),
    rfid: raw.rfid == null ? null : (finiteNumber(raw.rfid) ?? 0),
    sku: raw.sku == null ? null : scalarText(raw.sku),
    remainingPercent: finiteNumber(raw.consumables_percent) ?? null,
    weightGrams: finiteNumber(raw.weight) ?? null,
    brand: brand.trim().toLowerCase() === 'public' ? '' : brand,
    materialName: raw.material_name ? scalarText(raw.material_name) : '',
    activity: '',
  }
}

function boxSlots(
  box: Box,
  boxPosition: number,
  limit: number,
): KobraFilamentSlot[] {
  const hasExplicitIndex = box.slots.some(
    (slot) => isRecord(slot) && slot.index != null,
  )
  const seen = new Set<number>()
  return box.slots.flatMap((slot, position) => {
    if (!isRecord(slot)) return []
    const index = hasExplicitIndex ? slot.index : position
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= limit ||
      seen.has(index)
    ) {
      return []
    }
    seen.add(index)
    return [makeSlot(slot, box.id, boxPosition, index)]
  })
}

function hasSupportedSlotMetadata(slot: unknown): boolean {
  if (!isRecord(slot)) return false
  for (const key in slot) {
    if (Object.hasOwn(slot, key) && !slotFields.has(key)) return false
  }
  return true
}

/** Aggregate observed trays in upstream order and numbering, separate from print command indices. */
export function aggregateSlots(boxes: unknown): KobraFilamentSlotsResult {
  const report = readBoxes(boxes)
  if (report.kind === 'refused') return report
  const { mode, head, aces } = report
  if (
    head?.slots.some((slot) => !hasSupportedSlotMetadata(slot)) ||
    aces.some((box) =>
      box.slots.some((slot) => !hasSupportedSlotMetadata(slot)),
    )
  ) {
    return { kind: 'refused', reason: 'unsupported-slot-metadata' }
  }

  if (mode === 'toolhead') {
    const slots = head ? boxSlots(head, 0, head.slots.length) : []
    if (slots.length === 0)
      slots.push({ ...makeSlot({ status: 5 }, -1, 0, 0), external: true })
    return {
      kind: 'observed',
      mode,
      slots,
      loadedGlobalIndex: head?.loadedSlot ?? -1,
    }
  }

  aces.sort((left, right) => left.id - right.id)
  let loadedGlobalIndex = -1
  const slots = aces.flatMap((box) => {
    if (box.loadedSlot >= 0 && box.loadedSlot < aceSlotCount) {
      loadedGlobalIndex = box.id * aceSlotCount + box.loadedSlot
    }
    return boxSlots(box, box.id, aceSlotCount)
  })
  if (head) {
    const position = (aces.at(-1)?.id ?? -1) + 1
    slots.push(...boxSlots(head, position, hubHolderSlotCount))
    if (
      loadedGlobalIndex === -1 &&
      head.loadedSlot >= 0 &&
      head.loadedSlot < hubHolderSlotCount
    ) {
      loadedGlobalIndex = position * aceSlotCount + head.loadedSlot
    }
  }
  return { kind: 'observed', mode, slots, loadedGlobalIndex }
}
