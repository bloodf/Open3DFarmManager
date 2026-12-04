// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Pure port of parse_usage, split_list and plate_slots in plate_check.py.
 * Inputs are explicit slicer metadata, not a file or printer connection.
 * Missing metadata and missing list positions are represented as null.
 */
export interface PlateMetadata {
  filament_settings_id?: string | null
  filament_colour?: string | null
  filament_type?: string | null
  filament_vendor?: string | null
  printer_model?: string | null
}

export interface PlateSlot {
  n: number
  grams: number
  preset: string | null
  colour: string | null
  material: string | null
  vendor: string | null
  ams: boolean | null
}

export type PlateRequirementsResult =
  | { ok: true; slots: PlateSlot[] }
  | { ok: false; reason: 'invalid-input' | 'limit-exceeded' }

const isArray = (value: unknown): boolean => Array.isArray(value)

const MAX_LINES = 10000
const MAX_TEXT = 1000000
const MAX_SLOTS = 256
const keys = [
  'filament_settings_id',
  'filament_colour',
  'filament_type',
  'filament_vendor',
  'printer_model',
] as const

/** Mirrors the slicer list splitting rules, including empty quoted items. */
export function splitList(value: string): string[] {
  if (!value.includes('"')) return value.split(';').map((item) => item.trim())
  return Array.from(
    value.matchAll(/"([^"]*)"|([^;]+)/g),
    (match) => match[1] || (match[2] ?? '').trim(),
  )
}

/** Returns slot requirements in grams from the last matching footer line. */
export function plateRequirements(
  lines: readonly string[],
  metadata: PlateMetadata,
): PlateRequirementsResult {
  if (
    !isArray(lines) ||
    !metadata ||
    typeof metadata !== 'object' ||
    isArray(metadata)
  )
    return { ok: false, reason: 'invalid-input' }
  if (lines.length > MAX_LINES) return { ok: false, reason: 'limit-exceeded' }
  let total = 0
  for (const line of lines) {
    if (typeof line !== 'string') return { ok: false, reason: 'invalid-input' }
    total += line.length
    if (total > MAX_TEXT) return { ok: false, reason: 'limit-exceeded' }
  }
  for (const key of keys) {
    const value = metadata[key]
    if (value != null && typeof value !== 'string')
      return { ok: false, reason: 'invalid-input' }
    total += value?.length ?? 0
    if (total > MAX_TEXT) return { ok: false, reason: 'limit-exceeded' }
  }
  const footer = [...lines]
    .reverse()
    .find((line) => line.startsWith('; filament used [g] ='))
  const numbers =
    footer?.slice(footer.indexOf('=') + 1).match(/-?\d+(?:\.\d+)?/g) ?? []
  if (numbers.length > MAX_SLOTS) return { ok: false, reason: 'limit-exceeded' }
  const grams = numbers.map(Number)
  if (grams.some((value) => !Number.isFinite(value)))
    return { ok: false, reason: 'invalid-input' }
  const lists = keys.slice(0, 4).map((key) => {
    const value = metadata[key]
    return value == null ? [] : splitList(value)
  })
  if (lists.some((list) => list.length > MAX_SLOTS))
    return { ok: false, reason: 'limit-exceeded' }
  const ams =
    metadata.printer_model == null
      ? null
      : metadata.printer_model.toLowerCase().includes('bambu')
  return {
    ok: true,
    slots: grams.map((used, i) => ({
      n: i + 1,
      grams: used,
      preset: lists[0]?.[i] ?? null,
      colour: lists[1]?.[i] ?? null,
      material: lists[2]?.[i] ?? null,
      vendor: lists[3]?.[i] ?? null,
      ams,
    })),
  }
}
