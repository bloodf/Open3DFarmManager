// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/filament_profiles.py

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

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function orcaSettingsData(filament: {
  extra?: unknown
}): Record<string, unknown> | null {
  let data = record(filament.extra) ? filament.extra.orca_settings : undefined
  try {
    if (typeof data === 'string') data = JSON.parse(data)
    if (typeof data === 'string' && data.trim()) data = JSON.parse(data)
  } catch {
    return null
  }
  if (data == null || (typeof data === 'string' && !data.trim())) return {}
  if (!record(data)) return null
  return Object.values(data).some(record) ? data : { '*': data }
}

function validValue(key: string, value: unknown): value is string | number {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'string') return false
  if (key === 'filament_notes' || value === 'nil') return true
  const number = value.replace(/%+$/, '').trim()
  return /^(?:[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan))$/i.test(
    number,
  )
}

function formatNumber(value: number): string {
  if (Number.isInteger(value))
    return value.toLocaleString('fullwide', {
      useGrouping: false,
      maximumFractionDigits: 0,
    })
  const formatted =
    Math.abs(value) < 0.0001 ? value.toExponential(3) : value.toPrecision(4)
  const [mantissa = '', exponent] = formatted.split('e')
  const trimmed = mantissa.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  if (exponent === undefined) return trimmed
  const power = Number(exponent)
  if (power >= -4 && power < 4) return Number(formatted).toString()
  return `${trimmed}e${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`
}

export function orcaSettings(
  filament: { extra?: unknown },
  target: string,
): Record<string, string[]> {
  const data = orcaSettingsData(filament)
  if (!data) return {}
  const sections = [
    data['*'],
    ...Object.entries(data)
      .filter(
        ([key]) =>
          key !== '*' && target.toLowerCase().includes(key.toLowerCase()),
      )
      .map(([, value]) => value),
  ]
  const result: Record<string, string[]> = {}
  for (const section of sections) {
    if (!record(section)) continue
    for (const [key, value] of Object.entries(section)) {
      const values = Array.isArray(value) ? value : [value]
      if (
        settingsKeys.has(key) &&
        values.length &&
        values.every((item) => validValue(key, item))
      ) {
        result[key] = values.map((item: string | number) =>
          typeof item === 'string' ? item : formatNumber(item),
        )
      }
    }
  }
  return result
}
