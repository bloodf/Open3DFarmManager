// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Source keys and units from filament_profiles.py's CALIBRATION_FIELDS. */
const fields = [
  { field: 'orca_flow_ratio', key: 'filament_flow_ratio', unit: '' },
  { field: 'orca_pressure_advance', key: 'pressure_advance', unit: '' },
  {
    field: 'orca_max_volumetric_speed',
    key: 'filament_max_volumetric_speed',
    unit: 'mm³/s',
  },
] as const

export type ExtraNumericSetting = (typeof fields)[number] & { value: number }
export type ExtraNumericResult =
  | { kind: 'success'; settings: ExtraNumericSetting[]; malformed: string[] }
  | {
      kind: 'refused'
      reason: 'invalid-extra' | 'too-many-fields' | 'value-too-large'
    }

/**
 * Read the three explicit source fields from a supplied Spoolman extra snapshot.
 * Strings are JSON text, including JSON-encoded strings. No I/O or preset policy.
 * Values are limited to finite numbers with magnitude at most 1e12.
 */
export function parseExtraNumericSettings(extra: unknown): ExtraNumericResult {
  if (extra == null) return { kind: 'success', settings: [], malformed: [] }
  if (typeof extra !== 'object' || Array.isArray(extra))
    return { kind: 'refused', reason: 'invalid-extra' }
  const entries = Object.entries(extra)
  if (entries.length > 128)
    return { kind: 'refused', reason: 'too-many-fields' }
  const values = new Map(entries)
  const settings: ExtraNumericSetting[] = []
  const malformed: string[] = []
  for (const descriptor of fields) {
    const raw: unknown = values.get(descriptor.field)
    if (raw == null) continue
    if (typeof raw === 'string' && raw.length > 4096)
      return { kind: 'refused', reason: 'value-too-large' }
    let value: unknown = raw
    if (typeof raw === 'string') {
      try {
        value = JSON.parse(raw)
      } catch {
        malformed.push(descriptor.field)
        continue
      }
    }
    if (value == null) continue
    if (typeof value === 'string') {
      const text = value.replace(/%+$/, '').trim()
      // Python float accepts decimal exponent notation and underscores between digits.
      if (
        !/^[+-]?(?:(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?)$/i.test(
          text,
        )
      ) {
        malformed.push(descriptor.field)
        continue
      }
      value = Number(text.replace(/_/g, ''))
    }
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      Math.abs(value) > 1e12
    ) {
      malformed.push(descriptor.field)
      continue
    }
    settings.push({ ...descriptor, value })
  }
  return { kind: 'success', settings, malformed }
}
