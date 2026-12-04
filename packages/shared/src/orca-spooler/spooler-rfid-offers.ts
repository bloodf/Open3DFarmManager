// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

type Tray = Record<string, unknown>
export interface RfidOffer {
  tag: string
  type: string
  name: string
  colours: string[]
  remain: number | null
  weight: number | null
  diameter: number | null
  nozzle: [number, number] | null
}
export interface RfidPrinter {
  id: string
  units: ReadonlyMap<number, ReadonlyMap<number, unknown>>
  ext: unknown
}
export interface RfidOfferContext {
  source: string
  origin: string
  cacheOrigin: string
  cacheTime: number
  known: ReadonlySet<string>
  checked: ReadonlySet<string>
  skipped: ReadonlyMap<string, readonly string[]>
  printers: readonly RfidPrinter[]
}
export type LocatedRfidOffer = RfidOffer & {
  printer: string
  unit: number | 'ext'
  slot: number
}

function isRecord(value: unknown): value is Tray {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pythonTruthy(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '')
    return false
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return true
}

function pythonString(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (Array.isArray(value)) return `[${value.map(pythonRepr).join(', ')}]`
  if (isRecord(value))
    return `{${Object.entries(value)
      .map(([key, item]) => `${pythonRepr(key)}: ${pythonRepr(item)}`)
      .join(', ')}}`
  return String(value)
}

function pythonRepr(value: unknown): string {
  return typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : pythonString(value)
}

function tagIds(value: unknown): Set<string> {
  const out = new Set<string>()
  function collect(value: unknown): void {
    for (let item of Array.isArray(value) ? value : [value]) {
      if (isRecord(item)) item = pythonTruthy(item.uid) ? item.uid : item.id
      let text = pythonTruthy(item) ? pythonString(item).trim() : ''
      if (text.startsWith('"') || text.startsWith('[')) {
        try {
          const loaded: unknown = JSON.parse(text)
          if (Array.isArray(loaded)) {
            collect(loaded)
            continue
          }
          text = pythonString(loaded)
        } catch {
          /* A bare ID can start with a quote. */
        }
      }
      for (const part of text.split(/[,;|\n]/)) {
        const tag = part.replace(/[\s:\-"]/g, '').toUpperCase()
        if (/^[0-9A-F]{8,}$/.test(tag) && /[1-9A-F]/.test(tag)) out.add(tag)
      }
    }
  }
  collect(value)
  return out
}

export function trayTag(tray: Tray): string {
  for (const key of ['tray_uuid', 'tag_uid']) {
    const ids = [...tagIds(tray[key])].sort()
    if (ids.length) return ids[0] ?? ''
  }
  return ''
}

function hex6(value: unknown): string {
  const text = (pythonTruthy(value) ? pythonString(value) : '').replace(
    /^#+/,
    '',
  )
  return /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(text)
    ? text.slice(0, 6).toUpperCase()
    : ''
}
function reportNum(value: unknown, low: number, high: number): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (
    typeof value === 'string' &&
    (!value.trim() ||
      !/^[+-]?(?:(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d+)?|inf(?:inity)?|nan)$/i.test(
        value.trim(),
      ))
  )
    return null
  const n = Number(
    typeof value === 'string' ? value.replace(/(?<=\d)_(?=\d)/g, '') : value,
  )
  return Number.isFinite(n) && low < n && n <= high ? n : null
}
function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return [...a].some((id) => b.has(id))
}
export function rfidOffer(
  value: unknown,
  known: ReadonlySet<string>,
): RfidOffer | null {
  if (!isRecord(value) || !('tray_uuid' in value || 'tray_info_idx' in value))
    return null
  const kind = (
    pythonTruthy(value.tray_type) ? pythonString(value.tray_type) : ''
  ).trim()
  const tag = trayTag(value)
  if (
    !kind ||
    !tag ||
    (value.spool_id !== null &&
      value.spool_id !== undefined &&
      value.spool_id !== '')
  )
    return null
  if (intersects(tagIds([value.tag_uid, value.tray_uuid]), known)) return null
  const cols = Array.isArray(value.cols)
    ? value.cols
        .filter((x): x is string => typeof x === 'string')
        .map(hex6)
        .filter(Boolean)
    : []
  const colour = hex6(value.tray_color)
  const low = reportNum(value.nozzle_temp_min, 0, 600)
  const high = reportNum(value.nozzle_temp_max, 0, 600)
  return {
    tag,
    type: kind,
    name: [
      ...(pythonTruthy(value.tray_sub_brands)
        ? pythonString(value.tray_sub_brands)
        : kind
      ).trim(),
    ]
      .slice(0, 64)
      .join(''),
    colours: cols.length > 1 ? cols : colour ? [colour] : [],
    remain: reportNum(value.remain, -1, 100),
    weight: reportNum(value.tray_weight, 0, 100000),
    diameter: reportNum(value.tray_diameter, 0, 10),
    nozzle:
      low !== null && high !== null && low <= high
        ? [Math.trunc(low), Math.trunc(high)]
        : null,
  }
}
export function rfidOffers(context: RfidOfferContext): LocatedRfidOffer[] {
  if (
    context.source !== 'spoolman' ||
    !context.origin ||
    context.cacheOrigin !== context.origin ||
    !context.cacheTime
  )
    return []
  const out: LocatedRfidOffer[] = []
  const seen = new Set<string>()
  for (const printer of context.printers) {
    const trays: [number | 'ext', number, unknown][] = []
    for (const [unit, slots] of [...printer.units].sort(
      (a, b) => a[0] - b[0],
    )) {
      for (const [slot, tray] of [...slots].sort((a, b) => a[0] - b[0]))
        trays.push([unit, slot, tray])
    }
    if (pythonTruthy(printer.ext)) trays.push(['ext', 0, printer.ext])
    for (const [unit, slot, tray] of trays) {
      const offer = rfidOffer(tray, context.known)
      if (
        !offer ||
        !isRecord(tray) ||
        !context.checked.has(offer.tag) ||
        seen.has(offer.tag)
      )
        continue
      if (
        intersects(
          tagIds([tray.tag_uid, tray.tray_uuid]),
          new Set(context.skipped.get(printer.id)),
        )
      )
        continue
      seen.add(offer.tag)
      out.push({ ...offer, printer: printer.id, unit, slot })
    }
  }
  return out
}
