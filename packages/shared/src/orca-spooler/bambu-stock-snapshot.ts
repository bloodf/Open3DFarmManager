// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/sources.py

export type BambuStockSnapshot = Readonly<Record<string, unknown>>
export interface BambuStockSpool {
  id: unknown
  remaining_weight: number
  archived: boolean
  location: string | null
  tags: string[]
  filament: {
    id: string
    name: string
    material: string
    color_hex: string
    diameter: number
    vendor: { name: string }
    weight?: number
  }
  ams?: { printer: string; unit: unknown; slot: unknown }
  initial_weight?: number
  used_weight?: number
  source: BambuStockSnapshot
}

function truthy(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '')
    return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}
function repr(value: unknown): string {
  return typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : pyString(value)
}
function pyString(value: unknown): string {
  if (value == null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (Array.isArray(value)) return `[${value.map(repr).join(', ')}]`
  if (typeof value === 'object')
    return `{${Object.entries(value)
      .map(([k, v]) => `${repr(k)}: ${repr(v)}`)
      .join(', ')}}`
  return String(value)
}
function text(value: unknown): string {
  return truthy(value) ? pyString(value) : ''
}
function hex6(value: unknown): string {
  const raw = text(value).replace(/^#+/, '')
  return /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(raw)
    ? raw.slice(0, 6).toUpperCase()
    : ''
}
function grams(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function present(value: unknown): boolean {
  return value != null && value !== ''
}

export function mapBambuStockSnapshot(
  item: BambuStockSnapshot,
): BambuStockSpool | null {
  const remaining = grams(item.netWeight)
  if (remaining === null) return null
  const total = grams(item.totalNetWeight)
  const colour = hex6(
    !truthy(item.color) && Array.isArray(item.colors) && item.colors.length
      ? item.colors[0]
      : item.color,
  )
  const material = text(item.filamentType).trim()
  const name = text(item.filamentName).trim() || material
  const rfid = text(item.RFID).trim()
  const printer = text(item.deviceName).trim()
  const location = truthy(item.inPrinter)
    ? [
        printer,
        present(item.amsId) ? `AMS ${pyString(item.amsId)}` : '',
        present(item.slotId) ? `slot ${pyString(item.slotId)}` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : ''
  const spool: BambuStockSpool = {
    id: item.id ?? null,
    remaining_weight: remaining,
    archived: text(item.status).toLowerCase() === 'archived',
    location: location || null,
    tags: rfid.replace(/^0+|0+$/g, '') ? [rfid] : [],
    filament: {
      id: `${truthy(item.filamentId) ? pyString(item.filamentId) : name}|${colour}`,
      name,
      material,
      color_hex: colour,
      diameter: 1.75,
      vendor: { name: text(item.filamentVendor).trim() },
    },
    source: { ...item },
  }
  if (truthy(item.inPrinter) && present(item.slotId))
    spool.ams = { printer, unit: item.amsId ?? null, slot: item.slotId }
  if (total !== null && total > 0) {
    spool.initial_weight = total
    spool.used_weight = Math.max(0, total - remaining)
    spool.filament.weight = total
  }
  return spool
}
