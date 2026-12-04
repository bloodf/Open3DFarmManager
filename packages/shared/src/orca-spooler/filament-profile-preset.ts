// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type ObjectValue = { [key: string]: Json }
export type PresetInput = {
  filament: ObjectValue
  spools: Json[]
  name: string
  parent: string
  target: string
  tune?: ObjectValue | null
  parentConfig?: ObjectValue | null
}
export type PresetResult =
  | {
      ok: true
      preset: Record<string, string | string[]>
      spoolCostPerKg: number | null
    }
  | { ok: false; reason: 'invalid-input' | 'input-limit' }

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
const tuningKeys = [
  'filament_flow_ratio',
  'pressure_advance',
  'filament_retraction_length',
  'filament_retraction_speed',
  'filament_max_volumetric_speed',
  'fan_min_speed',
  'fan_max_speed',
]
const settingsKeys = new Set([
  ...bedKeys,
  ...tuningKeys,
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'enable_pressure_advance',
  'filament_deretraction_speed',
  'filament_z_hop',
  'filament_ironing_flow',
  'filament_ironing_speed',
  'filament_ironing_spacing',
  'filament_ironing_inset',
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
const calibration = {
  orca_flow_ratio: 'filament_flow_ratio',
  orca_pressure_advance: 'pressure_advance',
  orca_max_volumetric_speed: 'filament_max_volumetric_speed',
}
function object(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function validate(value: unknown): 'invalid-input' | 'input-limit' | null {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  let count = 0
  const seen = new Set<object>()
  while (stack.length) {
    const item = stack.pop()!
    if (++count > 10000 || item.depth > 16) return 'input-limit'
    const v = item.value
    if (typeof v === 'string') {
      if (v.length > 4096) return 'input-limit'
      continue
    }
    if (v === null || typeof v === 'boolean') continue
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'invalid-input'
      continue
    }
    if (typeof v !== 'object') return 'invalid-input'
    if (seen.has(v)) return 'invalid-input'
    seen.add(v)
    for (const [key, child] of Object.entries(v)) {
      if (key.length > 4096) return 'input-limit'
      stack.push({ value: child, depth: item.depth + 1 })
    }
  }
  return null
}
function positive(value: Json | undefined): number | null {
  return typeof value === 'number' && value > 0 ? value : null
}
// Round the exact IEEE-754 value, as Python's round and .4g do at ties.
function decimalInteger(value: number, places: number): bigint {
  const buffer = new ArrayBuffer(8)
  const view = new DataView(buffer)
  view.setFloat64(0, Math.abs(value))
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  let numerator = bits & ((1n << 52n) - 1n)
  if (exponent) numerator |= 1n << 52n
  const binaryShift = (exponent || 1) - 1023 - 52
  let denominator = 1n
  if (binaryShift >= 0) numerator <<= BigInt(binaryShift)
  else denominator <<= BigInt(-binaryShift)
  if (places >= 0) numerator *= 10n ** BigInt(places)
  else denominator *= 10n ** BigInt(-places)
  const quotient = numerator / denominator
  const remainder = numerator % denominator
  const twice = remainder * 2n
  return (
    quotient +
    (twice > denominator || (twice === denominator && quotient % 2n === 1n)
      ? 1n
      : 0n)
  )
}
function fmt(value: number): string {
  if (Number.isInteger(value)) return BigInt(value).toString()
  const sign = value < 0 ? '-' : ''
  let exponent = Number(Math.abs(value).toExponential().split('e')[1])
  let digits = decimalInteger(value, 3 - exponent)
  if (digits >= 10000n) {
    digits /= 10n
    exponent++
  }
  const text = digits.toString().padStart(4, '0')
  if (exponent < -4 || exponent >= 4) {
    const fraction = text.slice(1).replace(/0+$/, '')
    return `${sign}${text[0]}${fraction ? `.${fraction}` : ''}e${exponent < 0 ? '-' : '+'}${Math.abs(exponent).toString().padStart(2, '0')}`
  }
  const decimal = exponent + 1
  const result =
    decimal <= 0
      ? `0.${'0'.repeat(-decimal)}${text}`
      : decimal >= text.length
        ? text + '0'.repeat(decimal - text.length)
        : `${text.slice(0, decimal)}.${text.slice(decimal)}`
  return (
    sign +
    (result.includes('.')
      ? result.replace(/0+$/, '').replace(/\.$/, '')
      : result)
  )
}
function rounded(value: number): number {
  const cents = decimalInteger(value, 2).toString().padStart(3, '0')
  return Number(`${cents.slice(0, -2)}.${cents.slice(-2)}`)
}
function parsed(value: Json | undefined): Json | undefined {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as Json
  } catch {
    return undefined
  }
}
function numberText(value: string): number | null {
  const text = value.replace(/%+$/, '').trim()
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}
function hex(value: Json | undefined): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/^#+/, '')
  return /^(?:[\da-f]{6}|[\da-f]{8})$/i.test(text)
    ? text.slice(0, 6).toUpperCase()
    : ''
}
function settings(
  extra: ObjectValue,
  target: string,
): Record<string, string[]> {
  let data = parsed(extra.orca_settings)
  if (typeof data === 'string' && data.trim()) data = parsed(data)
  if (!object(data)) return {}
  const sections = Object.values(data).some(object) ? data : { '*': data }
  const selected = [
    sections['*'],
    ...Object.entries(sections)
      .filter(
        ([key]) =>
          key !== '*' && target.toLowerCase().includes(key.toLowerCase()),
      )
      .map(([, value]) => value),
  ]
  const result: Record<string, string[]> = {}
  for (const section of selected) {
    if (!object(section)) continue
    for (const [key, value] of Object.entries(section)) {
      const values = Array.isArray(value) ? value : [value]
      if (
        !settingsKeys.has(key) ||
        !values.length ||
        !values.every(
          (v) =>
            (typeof v === 'number' && Number.isFinite(v)) ||
            (typeof v === 'string' &&
              (key === 'filament_notes' ||
                v === 'nil' ||
                numberText(v) !== null)),
        )
      )
        continue
      result[key] = values.map((v) =>
        typeof v === 'string' ? v : fmt(Number(v)),
      )
    }
  }
  return result
}
/** Prepare one preset from explicit JSON records. No installation or I/O is performed. */
export function prepareFilamentProfilePreset(input: PresetInput): PresetResult {
  const error = validate(input)
  if (error) return { ok: false, reason: error }
  if (
    !object(input) ||
    !object(input.filament) ||
    !Array.isArray(input.spools) ||
    typeof input.name !== 'string' ||
    typeof input.parent !== 'string' ||
    typeof input.target !== 'string' ||
    (input.tune != null && !object(input.tune)) ||
    (input.parentConfig != null && !object(input.parentConfig))
  )
    return { ok: false, reason: 'invalid-input' }
  if (input.spools.length > 1000) return { ok: false, reason: 'input-limit' }
  const filament = input.filament
  const rates: number[] = []
  for (const spool of input.spools) {
    if (
      !object(spool) ||
      spool.archived ||
      !object(spool.filament) ||
      spool.filament.id !== filament.id ||
      filament.id == null
    )
      continue
    const price = positive(spool.price),
      weight = positive(spool.initial_weight) ?? positive(spool.filament.weight)
    if (price !== null && weight !== null) rates.push((price / weight) * 1000)
  }
  const cost = rates.length
    ? rates.reduce((a, b) => a + b, 0) / rates.length
    : null
  if (cost !== null && !Number.isFinite(cost))
    return { ok: false, reason: 'invalid-input' }
  const multi =
    typeof filament.multi_color_hexes === 'string'
      ? filament.multi_color_hexes.split(',')[0]?.trim()
      : undefined
  const colour = hex(filament.color_hex) || hex(multi) || 'FFFFFF'
  const preset: Record<string, string | string[]> = {
    type: 'filament',
    name: input.name,
    from: 'User',
    instantiation: 'true',
    inherits: input.parent,
    version: '1.0.0',
    compatible_printers: [input.target],
    compatible_printers_condition: '',
    filament_settings_id: [input.name],
    default_filament_colour: [`#${colour}`],
  }
  const vendor =
    object(filament.vendor) && typeof filament.vendor.name === 'string'
      ? filament.vendor.name.trim()
      : ''
  if (vendor) preset.filament_vendor = [vendor]
  const extruder = positive(filament.settings_extruder_temp),
    bed = positive(filament.settings_bed_temp)
  if (extruder !== null) {
    preset.nozzle_temperature = [fmt(extruder)]
    preset.nozzle_temperature_initial_layer = [fmt(extruder)]
  }
  if (bed !== null)
    for (const key of bedKeys) {
      const ref = key.endsWith('_initial_layer')
        ? 'hot_plate_temp_initial_layer'
        : 'hot_plate_temp'
      if (
        key === ref ||
        (input.parentConfig?.[ref] != null &&
          input.parentConfig[key] === input.parentConfig[ref])
      )
        preset[key] = [fmt(bed)]
    }
  for (const [key, field] of [
    ['filament_density', 'density'],
    ['filament_diameter', 'diameter'],
  ]) {
    const value = positive(filament[field!])
    if (value !== null) preset[key!] = [fmt(value)]
  }
  const price = positive(filament.price),
    weight = positive(filament.weight)
  const effectiveCost =
    price !== null && weight !== null ? (price / weight) * 1000 : cost
  if (effectiveCost !== null && !Number.isFinite(effectiveCost))
    return { ok: false, reason: 'invalid-input' }
  if (effectiveCost !== null && effectiveCost > 0)
    preset.filament_cost = [fmt(rounded(effectiveCost))]
  for (const key of tuningKeys) {
    const value = input.tune?.[key]
    if (typeof value === 'number') {
      preset[key] = [fmt(value)]
      if (key === 'pressure_advance') preset.enable_pressure_advance = ['1']
    }
  }
  const extra = object(filament.extra) ? filament.extra : {}
  for (const [field, key] of Object.entries(calibration)) {
    const raw = parsed(extra[field]),
      value =
        typeof raw === 'number' && Number.isFinite(raw)
          ? raw
          : typeof raw === 'string'
            ? numberText(raw)
            : null
    if (value !== null) {
      preset[key] = [fmt(value)]
      if (key === 'pressure_advance') preset.enable_pressure_advance = ['1']
    }
  }
  Object.assign(preset, settings(extra, input.target))
  return { ok: true, preset, spoolCostPerKg: cost }
}
