// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

const meta = new Set([
  'type',
  'name',
  'from',
  'instantiation',
  'inherits',
  'version',
  'filament_id',
  'description',
  'compatible_printers_condition',
])
const textKeys = new Set([
  'compatible_printers',
  'filament_settings_id',
  'default_filament_colour',
  'filament_vendor',
  'filament_notes',
])
const settings = new Set([
  ...textKeys,
  ...['cool', 'eng', 'hot', 'supertack', 'textured_cool', 'textured'].flatMap(
    (plate) => [`${plate}_plate_temp`, `${plate}_plate_temp_initial_layer`],
  ),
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
  'nozzle_temperature_range_low',
  'nozzle_temperature_range_high',
  'chamber_temperature',
  'overhang_fan_speed',
  'close_fan_the_first_x_layers',
  'full_fan_speed_layer',
  'additional_cooling_fan_speed',
  'filament_minimal_purge_on_wipe_tower',
])

export type PresetValidation =
  { kind: 'suitable' } | { kind: 'refused'; reason: string }
export function presetProblem(
  preset: Record<string, unknown>,
): PresetValidation {
  const entries = Object.entries(preset)
  if (entries.length > 512)
    return { kind: 'refused', reason: 'preset exceeds 512 settings' }
  for (const [key, value] of entries) {
    if (key.length > 256)
      return { kind: 'refused', reason: 'setting name exceeds 256 characters' }
    if (typeof value === 'string' && value.length > 65536)
      return { kind: 'refused', reason: `${key} exceeds 65536 characters` }
    if (meta.has(key)) {
      if (typeof value !== 'string')
        return { kind: 'refused', reason: `${key} is not text` }
    } else if (typeof value === 'string' && preset.inherits === '') {
      continue
    } else if (!settings.has(key)) {
      return { kind: 'refused', reason: `${key} is not a filament setting` }
    } else if (
      !Array.isArray(value) ||
      !value.length ||
      value.length > 512 ||
      !value.every((v: unknown) => typeof v === 'string' && v.length <= 65536)
    ) {
      return { kind: 'refused', reason: `${key} is not a bounded list of text` }
    } else if (
      !textKeys.has(key) &&
      !value.every((v: string) => v === 'nil' || finiteText(v))
    ) {
      return { kind: 'refused', reason: `${key} is not a number` }
    }
  }
  return { kind: 'suitable' }
}
function finiteText(text: string): boolean {
  const number = text.replace(/%+$/, '').trim()
  return (
    /^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.test(number) &&
    Number.isFinite(Number(number))
  )
}

export type LinkHolder = {
  extra?: { orca_filament_preset?: unknown } | null
  filament?: { extra?: { orca_filament_preset?: unknown } | null } | null
}
export type LinkSnapshot = {
  selected: string
  userCompat: Record<
    string,
    { now: boolean; printers: readonly string[]; cond: string }
  >
}
export type SpoolIdentity = {
  farmSpoolId: string
  sourceId: string
  sourceSpoolId: string
}
export type LinkResult =
  | {
      kind: 'linked'
      identity: SpoolIdentity
      name: string
      origin: 'spool' | 'filament'
    }
  | {
      kind: 'refused'
      identity: SpoolIdentity
      reason:
        'no link' | 'preset unavailable' | 'incompatible' | 'snapshot limit'
    }
function linkText(raw: unknown): string {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      value = raw
    }
  }
  return typeof value === 'string'
    ? Array.from(value.trim()).slice(0, 256).join('')
    : ''
}
export function spoolLink(
  identity: SpoolIdentity,
  spool: LinkHolder | null,
  target: string,
  snapshot: LinkSnapshot,
): LinkResult {
  if (
    Object.keys(snapshot.userCompat).length > 500 ||
    target.length > 1024 ||
    Object.values(snapshot.userCompat).some(
      (info) => info.printers.length > 512,
    )
  )
    return { kind: 'refused', identity, reason: 'snapshot limit' }
  const own = linkText(spool?.extra?.orca_filament_preset)
  const name = own || linkText(spool?.filament?.extra?.orca_filament_preset)
  if (!name) return { kind: 'refused', identity, reason: 'no link' }
  const info = Object.hasOwn(snapshot.userCompat, name)
    ? snapshot.userCompat[name]
    : undefined
  if (name.startsWith('_local/') || !info)
    return { kind: 'refused', identity, reason: 'preset unavailable' }
  const fits =
    target === snapshot.selected
      ? info.now
      : info.printers.length
        ? info.printers.includes(target)
        : !info.cond
  return fits
    ? { kind: 'linked', identity, name, origin: own ? 'spool' : 'filament' }
    : { kind: 'refused', identity, reason: 'incompatible' }
}
