// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

const ranges = {
  filament_flow_ratio: [0.01, 2],
  pressure_advance: [0, 2],
  filament_retraction_length: [0, 50],
  filament_retraction_speed: [1, 500],
  filament_max_volumetric_speed: [0.1, 200],
  fan_min_speed: [0, 100],
  fan_max_speed: [0, 100],
} satisfies Record<string, [number, number]>

type TuningKey = keyof typeof ranges
export type PresetMaterial = { parent?: string } & Partial<
  Record<TuningKey, number>
>
export type PresetSettings = {
  per_spool: boolean
  tuning: boolean
  materials: Record<string, PresetMaterial>
  ofd: boolean
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Python str.split() uses Unicode whitespace including U+001C..U+001F, but not U+FEFF.
const whitespace =
  /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u
function words(value: string): string {
  return value.split(whitespace).filter(Boolean).join(' ')
}
function flag(value: unknown): boolean {
  if (typeof value === 'string')
    return ['1', 'true', 'on', 'yes'].includes(words(value).toLowerCase())
  if (Array.isArray(value)) return value.length > 0
  if (object(value)) {
    for (const key in value) if (Object.hasOwn(value, key)) return true
    return false
  }
  return Boolean(value)
}
function round4(value: number): number {
  // Exactly representable halfway values use Python's ties-to-even rule.
  const scaled = value * 10000
  if (Number.isInteger(value * 32) && scaled % 1 === 0.5) {
    const floor = Math.floor(scaled)
    return (floor % 2 === 0 ? floor : floor + 1) / 10000
  }
  return Number(value.toFixed(4))
}

export type PresetSettingsResult =
  PresetSettings | { kind: 'refused'; reason: 'input-too-large' }

/** Parses JSON-like snapshots. Material keys follow JavaScript object enumeration order. */
export function parsePresetSettings(value: unknown): PresetSettingsResult {
  const input = object(value) ? value : {}
  const rows = object(input.materials) ? input.materials : {}
  const refused = { kind: 'refused', reason: 'input-too-large' } as const
  for (const flagValue of [input.per_spool, input.tuning, input.ofd]) {
    if (typeof flagValue === 'string' && flagValue.length > 4096) return refused
  }
  const table = new Map<string, PresetMaterial>()
  let count = 0
  for (const key in rows) {
    if (!Object.hasOwn(rows, key)) continue
    if (count++ === 40) break
    const row = rows[key]
    if (
      key.length > 4096 ||
      (object(row) &&
        typeof row.parent === 'string' &&
        row.parent.length > 4096)
    )
      return refused
    const name = Array.from(words(key).toUpperCase()).slice(0, 24).join('')
    if (!name || !object(row)) continue
    const clean: PresetMaterial = {}
    if (typeof row.parent === 'string' && words(row.parent))
      clean.parent = Array.from(words(row.parent)).slice(0, 120).join('')
    for (const setting of Object.keys(ranges) as TuningKey[]) {
      const number = row[setting]
      const [low, high] = ranges[setting]
      if (
        typeof number === 'number' &&
        Number.isFinite(number) &&
        number >= low &&
        number <= high
      )
        clean[setting] = round4(number)
    }
    if (Object.keys(clean).length) table.set(name, clean)
  }
  return {
    per_spool: flag(input.per_spool),
    tuning: flag(input.tuning),
    materials: Object.fromEntries(table),
    ofd: flag(input.ofd),
  }
}
