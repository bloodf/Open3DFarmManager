// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import {
  selectLoadedSlotsForPrint,
  type AcePrintSlot,
} from './kobra-ace-loaded-selection'

export function validName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    [...value].length > 255 ||
    value === '.' ||
    value === '..'
  )
    throw new Error('not a valid file name')
  if (/[\\/\x00-\x1f\x7f]/.test(value))
    throw new Error('a file name has no path separators or control characters')
  return value
}
export function validNames(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error('no files chosen')
  if (value.length > 200)
    throw new Error('too many files at once (at most 200)')
  return [...new Set(value.map(validName))]
}
export function validVideoName(value: unknown): string {
  const name = validName(value)
  if ([...name].length <= 4 || !name.toLowerCase().endsWith('.mp4'))
    throw new Error("a time-lapse video's name ends in .mp4")
  return name
}
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const number = (value: unknown): number =>
  typeof value === 'number' ? value : 0
export interface VideoRow {
  filename: string
  name: string
  created: number
  duration: number
  size: number
  empty: boolean
}
export function videoRows(videos: unknown): VideoRow[] {
  if (!Array.isArray(videos)) return []
  return videos.flatMap((value): VideoRow[] => {
    const v = record(value)
    let filename: string
    try {
      filename = validVideoName(v.filename)
    } catch {
      return []
    }
    const duration = number(v.duration)
    return [
      {
        filename,
        name:
          typeof v.name === 'string' && v.name.trim()
            ? v.name
            : filename.slice(0, -4),
        created: number(v.created),
        duration,
        size: number(v.size),
        empty: duration <= 0,
      },
    ]
  })
}
export interface FilePlanSlot extends AcePrintSlot {
  readonly type: string
  readonly color: unknown
}
export interface FilePlan {
  info: {
    estimated_s: number | null
    layers: number | null
    filament_g: number | null
    layer_height: number | null
    nozzle_temp: number | null
    bed_temp: number | null
    nozzle: number | null
    printer_model: string
    model_ok: boolean
  }
  materials: {
    paint_index: number
    material: string
    colour: string
    grams: number
    slot: number | null
    slot_type: string
    slot_colour: string
    check: 'ok' | 'differs' | 'missing'
  }[]
}
const names: Readonly<Record<string, string>> = {
  '20030': 'Anycubic Kobra X',
  '20024': 'Anycubic Kobra 3',
  '20027': 'Anycubic Kobra 3 V2',
  '20026': 'Anycubic Kobra 3 Max',
  '20025': 'Anycubic Kobra S1',
  '20029': 'Anycubic Kobra S1 Max',
  '20028': 'Anycubic Kobra 4',
  '20021': 'Anycubic Kobra 2 Pro',
  '20022': 'Anycubic Kobra 2 Plus',
  '20023': 'Anycubic Kobra 2 Max',
}
function modelKey(name: string): string {
  let text = name
    .replace(/[_-]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/^anycubic\s*/, '')
  for (;;) {
    const next = text.replace(/\s*(\(.*\)|\d+(\.\d+)?\s*nozzle|combo)\s*$/i, '')
    if (next === text) return text.replace(/kobra\s*(?=[a-z0-9])/g, 'kobra ')
    text = next
  }
}
function finite(value: unknown, digits = 2): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return null
  if (!digits) return Math.trunc(value)
  // Round the exact binary float, including ties to even as Python does.
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, value)
  const raw = bits.getBigUint64(0)
  const exponent = Number((raw >> 52n) & 0x7ffn)
  const mantissa = (raw & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n)
  const shift = (exponent || 1) - 1023 - 52
  const scaled = mantissa * 100n
  if (shift >= 0) return value
  const divisor = 1n << BigInt(-shift)
  let rounded = scaled / divisor
  const remainder = scaled % divisor
  if (
    remainder * 2n > divisor ||
    (remainder * 2n === divisor && rounded % 2n === 1n)
  )
    rounded++
  return Number(rounded) / 100
}
function colour(value: unknown): string {
  if (!Array.isArray(value) || value.length < 3) return ''
  const rgb = value.slice(0, 3).map((v: unknown) => {
    if (typeof v === 'boolean') return Number(v)
    if (typeof v === 'number') return v
    if (typeof v === 'string' && /^[+-]?\d+$/.test(v.trim())) return Number(v)
    return NaN
  })
  return rgb.every(Number.isFinite)
    ? `#${rgb
        .map((v) =>
          Math.max(0, Math.min(255, Math.trunc(v)))
            .toString(16)
            .padStart(2, '0')
            .toUpperCase(),
        )
        .join('')}`
    : ''
}
const material = (value: unknown): string =>
  typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ').toUpperCase()
    : ''
export function plan(
  details: unknown,
  slots: readonly FilePlanSlot[],
  mode: string,
  model = '',
  modeId: string | number = '20030',
): FilePlan {
  const d = record(details),
    params = record(d.print_parameters),
    basic = record(params.basic_info),
    temps = record(params.temperatures)
  const printerModel =
    typeof d.printer_model === 'string' ? d.printer_model : ''
  const expected = names[String(modeId)] ?? model
  const selection = selectLoadedSlotsForPrint(slots, mode)
  if (selection.kind === 'invalid') throw new Error(selection.reason)
  const usable = new Map(selection.slots.map((s) => [s.global_index, s]))
  const top = usable.size ? Math.max(...usable.keys()) : null
  const materials: FilePlan['materials'] = []
  for (const value of Array.isArray(d.paint_infos) ? d.paint_infos : []) {
    const p = record(value),
      index = p.paint_index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0)
      continue
    const slot =
      top !== null && index <= top
        ? (usable.get(index) ?? usable.get(top))
        : undefined
    const m = material(p.material_type)
    materials.push({
      paint_index: index,
      material: m,
      colour: colour(p.paint_color),
      grams: finite(p.filament_used) || 0,
      slot: slot?.global_index ?? null,
      slot_type: slot?.type ?? '',
      slot_colour: colour(slot?.color),
      check: !slot
        ? 'missing'
        : m && material(slot.type) !== m
          ? 'differs'
          : 'ok',
    })
  }
  return {
    info: {
      estimated_s: finite(d.estimated_time_s, 0),
      layers: finite(d.layer_count, 0),
      filament_g: finite(d.total_filament_used),
      layer_height: finite(basic.layer_height),
      nozzle_temp: finite(temps.nozzle_temp, 0),
      bed_temp: finite(temps.bed_temp, 0),
      nozzle: finite(d.nozzle_diameter),
      printer_model: printerModel,
      model_ok:
        !printerModel ||
        !expected ||
        modelKey(printerModel) === modelKey(expected),
    },
    materials,
  }
}
