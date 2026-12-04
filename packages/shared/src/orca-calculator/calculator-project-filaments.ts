// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

/** Complete bytes of Metadata/project_settings.config, or an explicit missing member. */
export type ProjectSettingsSnapshot =
  | { readonly kind: 'present'; readonly bytes: Uint8Array }
  | { readonly kind: 'missing' }

/** Parallel arrays retain source slot positions and independent missing fields. */
export type ProjectFilaments = Readonly<{
  filament_presets: readonly string[] | null
  filament_cost: readonly (number | null)[] | null
  filament_notes: readonly string[] | null
  filament_colour: readonly string[] | null
  filament_type: readonly string[] | null
}>

export type ProjectFilamentsResult =
  | { readonly kind: 'ok'; readonly filaments: ProjectFilaments }
  | {
      readonly kind: 'refused'
      readonly reason:
        | 'missing'
        | 'input-too-large'
        | 'invalid-utf8'
        | 'invalid-json'
        | 'invalid-settings'
    }

const JSON_FILE_CAP = 5 * 1024 * 1024
const numeric =
  /^[+-]?(?:(?:\d(?:_?\d)*)?(?:\.(?:\d(?:_?\d)*)?)|\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/

function numberOrNull(text: string): number | null {
  const value = text.trim()
  if (!value || !/\d/.test(value) || !numeric.test(value)) return null
  const parsed = Number(value.replaceAll('_', ''))
  return Number.isFinite(parsed) ? parsed : null
}

/** Extract fields without reading a file or opening an archive. */
export function readCalculatorProjectFilaments(
  snapshot: ProjectSettingsSnapshot,
): ProjectFilamentsResult {
  if (snapshot.kind === 'missing') return { kind: 'refused', reason: 'missing' }
  if (snapshot.bytes.byteLength > JSON_FILE_CAP)
    return { kind: 'refused', reason: 'input-too-large' }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes)
  } catch {
    return { kind: 'refused', reason: 'invalid-utf8' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { kind: 'refused', reason: 'invalid-json' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    return { kind: 'refused', reason: 'invalid-settings' }

  const config = parsed
  const strings = (key: string): string[] | null => {
    if (!(key in config)) return null
    const value: unknown = Reflect.get(config, key)
    return Array.isArray(value)
      ? value.map((item: unknown) => (typeof item === 'string' ? item : ''))
      : null
  }
  const costs = strings('filament_cost')
  return {
    kind: 'ok',
    filaments: {
      filament_presets: strings('filament_settings_id'),
      filament_cost: costs === null ? null : costs.map(numberOrNull),
      filament_notes: strings('filament_notes'),
      filament_colour: strings('filament_colour'),
      filament_type: strings('filament_type'),
    },
  }
}
