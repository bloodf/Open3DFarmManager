// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type CalibrationMode = 'ask' | 'auto' | 'never'
export type CalibrationChange = {
  key: string
  old: string
  new: string
  unit: string
}
export type CalibrationAsk = { name: string; changes: CalibrationChange[] }
export type CalibrationAsksResult =
  | { kind: 'ok'; asks: CalibrationAsk[] }
  | { kind: 'refused'; reason: 'input-too-large' | 'unsupported-value' }

const bedKeys = [
  'cool',
  'eng',
  'hot',
  'supertack',
  'textured_cool',
  'textured',
].flatMap((plate) => [
  `${plate}_plate_temp`,
  `${plate}_plate_temp_initial_layer`,
])
const settingsKeys = new Set([
  ...bedKeys,
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'filament_flow_ratio',
  'filament_max_volumetric_speed',
  'pressure_advance',
  'enable_pressure_advance',
  'filament_retraction_length',
  'filament_retraction_speed',
  'filament_deretraction_speed',
  'filament_z_hop',
  'filament_ironing_flow',
  'filament_ironing_speed',
  'filament_ironing_spacing',
  'filament_ironing_inset',
  'fan_min_speed',
  'fan_max_speed',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'filament_shrink',
  'temperature_vitrification',
  'filament_density',
  'filament_diameter',
  'filament_cost',
  'filament_shrinkage_compensation_z',
  'filament_notes',
  'nozzle_temperature_range_low',
  'nozzle_temperature_range_high',
  'chamber_temperature',
  'overhang_fan_speed',
  'close_fan_the_first_x_layers',
  'full_fan_speed_layer',
  'additional_cooling_fan_speed',
  'filament_minimal_purge_on_wipe_tower',
])
const units: Record<string, string> = Object.fromEntries([
  ...bedKeys.map((key) => [key, '°C']),
  ...[
    'nozzle_temperature',
    'nozzle_temperature_initial_layer',
    'nozzle_temperature_range_low',
    'nozzle_temperature_range_high',
    'chamber_temperature',
    'temperature_vitrification',
  ].map((key) => [key, '°C']),
  ...[
    'filament_retraction_speed',
    'filament_deretraction_speed',
    'filament_ironing_speed',
    'slow_down_min_speed',
  ].map((key) => [key, 'mm/s']),
  ...[
    'filament_retraction_length',
    'filament_z_hop',
    'filament_ironing_spacing',
    'filament_ironing_inset',
    'filament_diameter',
  ].map((key) => [key, 'mm']),
  ...[
    'fan_min_speed',
    'fan_max_speed',
    'overhang_fan_speed',
    'additional_cooling_fan_speed',
  ].map((key) => [key, '%']),
  ['filament_max_volumetric_speed', 'mm³/s'],
  ['filament_density', 'g/cm³'],
  ['slow_down_layer_time', 's'],
  ['filament_minimal_purge_on_wipe_tower', 'mm³'],
])

export function parseCalibrationMode(value: unknown): CalibrationMode {
  return value === 'auto' || value === 'never' ? value : 'ask'
}

export function saveCalibrationMode<T extends Record<string, unknown>>(
  settings: T,
  value: unknown,
):
  | { kind: 'saved'; settings: T & { save_calibration: CalibrationMode } }
  | { kind: 'refused'; reason: 'invalid-mode'; settings: T } {
  if (value !== 'ask' && value !== 'auto' && value !== 'never') {
    return { kind: 'refused', reason: 'invalid-mode', settings }
  }
  return { kind: 'saved', settings: { ...settings, save_calibration: value } }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalar(value: unknown): string | undefined {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/** Reads a persisted settings value without changing it. Bounds apply to each input object and text. */
export function calibrationAsks(saved: unknown): CalibrationAsksResult {
  if (!record(saved)) return { kind: 'ok', asks: [] }
  const names = Object.keys(saved)
  if (names.length > 1000) return { kind: 'refused', reason: 'input-too-large' }
  const asks: CalibrationAsk[] = []
  let count = 0
  for (const name of names) {
    if (name.length > 4096)
      return { kind: 'refused', reason: 'input-too-large' }
    const raw = saved[name]
    if (!record(raw)) continue
    const keys = Object.keys(raw)
    count += keys.length
    if (count > 10000) return { kind: 'refused', reason: 'input-too-large' }
    const changes: CalibrationChange[] = []
    for (const key of keys.sort()) {
      if (key.length > 4096)
        return { kind: 'refused', reason: 'input-too-large' }
      const pair = raw[key]
      if (!settingsKeys.has(key) || !Array.isArray(pair) || pair.length !== 2)
        continue
      const next = scalar(pair[0])
      const old = scalar(pair[1])
      if (next === undefined || old === undefined)
        return { kind: 'refused', reason: 'unsupported-value' }
      if (next.length > 4096 || old.length > 4096)
        return { kind: 'refused', reason: 'input-too-large' }
      changes.push({ key, old, new: next, unit: units[key] ?? '' })
    }
    if (changes.length) asks.push({ name, changes })
  }
  return { kind: 'ok', asks }
}
