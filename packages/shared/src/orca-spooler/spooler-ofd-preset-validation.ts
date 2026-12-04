// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

const metaKeys = new Set([
  'name',
  'inherits',
  'from',
  'version',
  'is_custom_defined',
  'filament_settings_id',
  'type',
  'instantiation',
  'setting_id',
  'filament_id',
  'compatible_printers',
  'compatible_printers_condition',
])
const textKeys = new Set([
  'filament_notes',
  'filament_type',
  'filament_vendor',
  'default_filament_colour',
])
const valueKeys = new Set([
  ...['cool', 'eng', 'hot', 'supertack', 'textured_cool', 'textured'].flatMap(
    (plate) => [`${plate}_plate_temp`, `${plate}_plate_temp_initial_layer`],
  ),
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_low',
  'nozzle_temperature_range_high',
  'filament_density',
  'filament_diameter',
  'filament_max_volumetric_speed',
  'fan_min_speed',
  'fan_max_speed',
  'filament_flow_ratio',
  'pressure_advance',
  'enable_pressure_advance',
  'filament_retraction_length',
  'filament_retraction_speed',
  'filament_deretraction_speed',
  'filament_z_hop',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'temperature_vitrification',
  'chamber_temperature',
  'overhang_fan_speed',
  'close_fan_the_first_x_layers',
  'full_fan_speed_layer',
  'additional_cooling_fan_speed',
  'filament_shrink',
  'filament_cost',
  ...textKeys,
])

const MAX_FIELDS = 128
const MAX_VALUES = 128
const MAX_TEXT = 4096
const MAX_SNAPSHOTS = 256

type Refusal = { kind: 'refused'; reason: string }
export type OfdPresetResult =
  Refusal | { kind: 'prepared'; values: Record<string, string[]> }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Python float accepts Unicode decimal digits and single underscores between digits.
function finite(text: string): boolean {
  const trimmed = text
    .replace(/%+$/, '')
    .replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, '')
  const normalized = Array.from(trimmed, (char) => {
    if (!/\p{Decimal_Number}/u.test(char)) return char
    const point = char.codePointAt(0)
    if (point === undefined) return char
    let start = point
    while (
      start > 0 &&
      /\p{Decimal_Number}/u.test(String.fromCodePoint(start - 1))
    )
      start--
    return String((point - start) % 10)
  }).join('')
  const digits = '[0-9](?:_?[0-9])*'
  const decimal = new RegExp(
    `^[+-]?(?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:[eE][+-]?${digits})?$`,
  )
  return (
    decimal.test(normalized) &&
    Number.isFinite(Number(normalized.replace(/_/g, '')))
  )
}

/** Validate a supplied OFD preset and return only supported values, without converting units. */
export function prepareOfdPreset(input: {
  profile: unknown
  preset: unknown
  parents?: unknown
}): OfdPresetResult {
  const { profile, preset, parents } = input
  if (
    !record(profile) ||
    typeof profile.profile_name !== 'string' ||
    typeof profile.inherits !== 'string' ||
    !profile.inherits ||
    profile.inherits.length > MAX_TEXT
  )
    return {
      kind: 'refused',
      reason: 'Perfil OFD inválido: informe nome e perfil pai.',
    }
  if (!record(preset))
    return { kind: 'refused', reason: 'O arquivo OFD não contém um preset.' }
  const name = preset.name
  if (
    typeof name !== 'string' ||
    name !== profile.profile_name ||
    !name.endsWith(' (OFD)') ||
    /[\x00-\x1f\\/:*?"<>|;@]/.test(name) ||
    Array.from(name).length > 120 ||
    /^[ .]|[ .]$/.test(name)
  )
    return {
      kind: 'refused',
      reason: 'Nome do preset OFD inválido ou diferente do índice.',
    }
  if (preset.inherits !== profile.inherits)
    return {
      kind: 'refused',
      reason: 'O perfil pai é diferente do índice OFD.',
    }
  if (parents !== undefined) {
    if (
      !Array.isArray(parents) ||
      parents.length > MAX_SNAPSHOTS ||
      !parents.every(
        (parent) => typeof parent === 'string' && parent.length <= MAX_TEXT,
      )
    )
      return {
        kind: 'refused',
        reason: 'Lista de perfis pais inválida ou extensa demais.',
      }
    if (!parents.includes(profile.inherits))
      return {
        kind: 'refused',
        reason: `O perfil pai ${profile.inherits} não está disponível.`,
      }
  }
  const entries = Object.entries(preset)
  if (entries.length > MAX_FIELDS)
    return { kind: 'refused', reason: 'O preset contém campos demais.' }
  const values: Record<string, string[]> = {}
  for (const [key, value] of entries) {
    if (metaKeys.has(key)) continue
    if (!valueKeys.has(key))
      return {
        kind: 'refused',
        reason: `Campo OFD desconhecido: ${key.slice(0, 120)}.`,
      }
    if (
      !Array.isArray(value) ||
      !value.length ||
      value.length > MAX_VALUES ||
      !value.every(
        (item) => typeof item === 'string' && item.length <= MAX_TEXT,
      )
    )
      return {
        kind: 'refused',
        reason: `${key} deve conter uma lista limitada de textos.`,
      }
    if (
      !textKeys.has(key) &&
      !value.every((item) => item === 'nil' || finite(item))
    )
      return {
        kind: 'refused',
        reason: `${key} deve conter números finitos ou nil.`,
      }
    values[key] = [...value]
  }
  return { kind: 'prepared', values }
}

/** Select an explicitly supplied cache snapshot by exact ID; never fetch or write a preset. */
export function prepareCachedOfdPreset(input: {
  profile: unknown
  snapshots: unknown
  parents?: unknown
}): OfdPresetResult {
  if (
    !record(input.profile) ||
    typeof input.profile.id !== 'string' ||
    !input.profile.id ||
    input.profile.id.length > MAX_TEXT
  )
    return { kind: 'refused', reason: 'Identificador do perfil OFD inválido.' }
  if (!Array.isArray(input.snapshots) || input.snapshots.length > MAX_SNAPSHOTS)
    return {
      kind: 'refused',
      reason: 'Lista de presets armazenados inválida ou extensa demais.',
    }
  const id = input.profile.id
  const matches = input.snapshots.filter(
    (snapshot) => record(snapshot) && snapshot.id === id,
  )
  if (matches.length > 1)
    return {
      kind: 'refused',
      reason: 'Há mais de um preset armazenado para este identificador.',
    }
  const match = matches[0]
  if (!record(match))
    return { kind: 'refused', reason: 'O preset ainda não foi fornecido.' }
  return prepareOfdPreset({
    profile: input.profile,
    preset: match.preset,
    parents: input.parents,
  })
}
