// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

const stages = [
  '', 'Auto Bed Levelling', 'Heating Bed', 'Sweeping XY Mech Mode', 'Changing Filament',
  'Paused', 'Paused: Filament Runout', 'Heating Nozzle', 'Calibrating Extrusion',
  'Scanning Bed Surface', 'Inspecting First Layer', 'Identifying Build Plate',
  'Calibrating Micro Lidar', 'Homing Toolhead', 'Cleaning Nozzle Tip',
  'Checking Extruder Temperature', 'Paused by User', 'Paused: Front Cover Removed',
  'Calibrating Micro Lidar', 'Calibrating Extrusion Flow', 'Paused: Nozzle Temperature Fault',
  'Paused: Bed Temperature Fault', 'Unloading Filament', 'Paused: Skipped Step',
  'Loading Filament', 'Calibrating Motor Noise', 'Paused: AMS Lost',
  'Paused: Heat Break Fan', 'Paused: Chamber Temperature Fault', 'Cooling Chamber',
  'Paused by G-code', 'Motor Noise Showoff', 'Paused: Nozzle Covered',
  'Paused: Cutter Error', 'Paused: First Layer Error', 'Paused: Nozzle Clog',
] as const

type RecordValue = Record<string, unknown>
const int = (value: unknown): number => {
  const text = String(value ?? '').trim()
  if (!/^[+-]?\d+$/.test(text) || text.length > 16) return -1
  const number = Number(text)
  return Number.isSafeInteger(number) ? number : -1
}
const str = (value: unknown): string => value ? String(value) : ''
const round = (value: number): number => {
  const floor = Math.floor(value)
  return value - floor === 0.5 ? floor + (floor % 2 === 0 ? 0 : 1) : Math.round(value)
}

export function stageText(code: unknown, translate: (text: string) => string = (text) => text): string | null {
  const stage = stages[int(code)]
  return stage ? translate(stage) : null
}

export function trayKey(progress: RecordValue): number {
  const snow = progress.snow
  if (snow && typeof snow === 'object' && !Array.isArray(snow)) {
    const entries = Object.entries(snow)
    if (entries.length) {
      const selected = entries.find(([key]) => key === String(progress.ex_now ?? 0)) ?? (entries.length === 1 ? entries[0] : undefined)
      const n = selected ? int(selected[1]) : -1
      if (n < 0 || n > 65535 || Math.floor(n / 256) === 255) return -1
      const unit = Math.floor(n / 256), slot = n % 256
      return unit === 254 ? 254 : unit >= 128 ? unit : unit * 4 + slot
    }
  }
  const t = int(progress.tray_now)
  return t >= 0 && t <= 254 ? t : -1
}

export interface LiveUnitInput { id: number; slots: Record<number, RecordValue>; meta?: RecordValue }
export interface LivePrinterInput {
  id: string; name: string; time: number; units: readonly LiveUnitInput[]
  ext?: RecordValue | null; prog?: RecordValue; link?: string; heads?: boolean
  head_count?: number; unit_label?: string; spool_set?: boolean; hh?: boolean; bind?: string; via?: string
}
export interface LiveSnapshotInput { links: RecordValue; printers: readonly LivePrinterInput[]; now: number }

function tray(slot: number, item: RecordValue) {
  const kind = str(item.tray_type).trim()
  const raw = str(item.tray_color).replace(/^#+/, '')
  const colour = /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw) ? raw.slice(0, 6).toUpperCase() : ''
  const remain = item.remain
  const uid = str(item.tray_uuid || item.tag_uid)
  return { slot, empty: !kind && !colour, type: kind, name: str(item.tray_sub_brands || kind).trim(), colour,
    remain: (typeof remain === 'number' && remain >= 0 && remain <= 100) || typeof remain === 'boolean' ? remain : null,
    rfid: uid.replace(/^0+|0+$/g, '').length > 0, spool: item.spool_id ?? null,
    profile: item.profile || '', linked: item.linked || '' }
}

function job(p: RecordValue | undefined) {
  if (!p) return null
  const state = str(p.gcode_state).toUpperCase()
  if (!state) return null
  const num = (key: string) => { const n = int(p[key]); return n >= 0 ? n : null }
  const t = trayKey(p)
  const address = t < 0 || t > 254 ? null : t < 128 ? { unit: Math.floor(t / 4), slot: t % 4 } : { unit: t === 254 ? 'ext' : t, slot: 0 }
  const filename = str(p.gcode_file).split('/').filter(Boolean).at(-1) || ''
  const start = num('gcode_start_time'), end = p.end
  return { state, pct: num('mc_percent'), left: num('mc_remaining_time'), layer: num('layer_num'), layers: num('total_layer_num'),
    name: (str(p.subtask_name).trim() || filename).slice(0, 80), stage: stageText(p.stg_cur), tray: address,
    took: typeof end === 'number' && start && end > start ? round((end - start) / 60) : null, end: end ?? null }
}

/** Pure snapshot; refuses inputs that could create an unbounded result. Times are seconds. */
export function liveSnapshot(input: LiveSnapshotInput) {
  if (!Number.isFinite(input.now) || input.printers.length > 256 || Object.keys(input.links).length > 256)
    return { kind: 'refused' as const, reason: 'bounds' as const }
  const printers = []
  for (const p of input.printers) {
    if (!Number.isFinite(p.time) || p.units.length > 256) return { kind: 'refused' as const, reason: 'bounds' as const }
    const units = []
    for (const unit of [...p.units].sort((a, b) => a.id - b.id)) {
      const keys = Object.keys(unit.slots).map(Number)
      const fallback = unit.id >= 128 ? 1 : p.heads ? (p.head_count || Math.max(4, ...keys.map((n) => n + 1))) : 4
      const size = unit.meta?.size ?? fallback
      if (!Number.isSafeInteger(unit.id) || unit.id < 0 || unit.id > 255 || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > 256 || keys.length > 256 || keys.some((n) => !Number.isSafeInteger(n) || n < 0 || n >= 256))
        return { kind: 'refused' as const, reason: 'bounds' as const }
      units.push({ id: unit.id, kind: unit.id >= 128 ? 'ht' : 'ams', ...unit.meta,
        trays: Array.from({ length: size }, (_, i) => tray(i, unit.slots[i] ?? {})) })
    }
    printers.push({ id: p.id, link: p.link ?? '', name: p.name, age: round(input.now - p.time), units,
      ext: p.ext && Object.keys(p.ext).length ? tray(0, p.ext) : null, job: job(p.prog), heads: !!p.heads,
      unit_label: p.unit_label ?? '', spool_set: !!p.spool_set, hh: !!p.hh, bind: p.bind || '', via: p.via || '' })
  }
  return { kind: 'snapshot' as const, value: { links: { ...input.links }, printers } }
}
