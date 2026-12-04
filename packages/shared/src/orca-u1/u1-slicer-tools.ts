// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

/** Read-only U1 slicer metadata. This module does not authorize or execute G-code. */
export type U1SlicerConfig = Readonly<Record<string, string | undefined>>
export type U1Filament = Readonly<{
  index: number
  type: string
  colour: string | null
  softening: number | null
  weight: number | null
  name: string
  nozzle: string
}>
export type U1Summary = Readonly<{
  time: string
  weight: string
  layers: string
  printer: string
  process: string
  plate: string
}>
export type U1SlicerMetadata = Readonly<{
  isU1: boolean
  usedTools: readonly number[]
  slicedNozzles: readonly string[]
  filaments: readonly U1Filament[]
  summary: U1Summary
}>
export type U1SlicerResult =
  | { kind: 'ok'; metadata: U1SlicerMetadata }
  | { kind: 'refused'; reason: 'input-too-large' }

const MAX_LINES = 1_000_000
const MAX_CHARS = 16 * 1024 * 1024
const MAX_LINE = 64 * 1024
const MAX_CONFIG_ENTRIES = 1024
const MAX_FILAMENTS = 32
const TOOLHEADS = 4

/** Config values and lines must be complete; oversized inputs are refused, never silently truncated. */
export function readU1SlicerTools(
  lines: readonly string[],
  cfg: U1SlicerConfig,
): U1SlicerResult {
  if (lines.length > MAX_LINES)
    return { kind: 'refused', reason: 'input-too-large' }
  let chars = 0
  for (const line of lines) {
    chars += line.length
    if (line.length > MAX_LINE || chars > MAX_CHARS)
      return { kind: 'refused', reason: 'input-too-large' }
  }
  let entries = 0
  for (const key in cfg) {
    if (!Object.hasOwn(cfg, key)) continue
    const value = cfg[key]
    chars += key.length + (value?.length ?? 0)
    if (
      ++entries > MAX_CONFIG_ENTRIES ||
      chars > MAX_CHARS ||
      key.length > MAX_LINE ||
      (value?.length ?? 0) > MAX_LINE
    )
      return { kind: 'refused', reason: 'input-too-large' }
  }
  const usedTools = findUsedTools(lines)
  const slicedNozzles = findSlicedNozzles(cfg)
  const types = splitList(cfg.filament_type)
  const colours = splitList(cfg.filament_colour)
  const soft = splitList(cfg.temperature_vitrification, true)
  const weights = splitList(
    cfg['filament used [g]'] || cfg.filament_used_g,
    true,
  )
  const names = splitList(cfg.filament_settings_id)
  const used = usedTools.length
    ? usedTools
    : Array.from(
        { length: Math.min(types.length, TOOLHEADS) || 1 },
        (_, i) => i,
      )
  return {
    kind: 'ok',
    metadata: {
      isU1: /snapmaker\s*u1|\bu1\b/i.test(
        [
          cfg.printer_model ?? '',
          cfg.printer_settings_id ?? '',
          cfg.inherits ?? '',
        ].join(' '),
      ),
      usedTools,
      slicedNozzles,
      filaments: used.map((index) => ({
        index,
        type: types[index] ?? 'PLA',
        colour: normaliseColour(colours[index]),
        softening: numeric(soft[index]),
        weight: numeric(weights[index]),
        name: names[index] ?? '',
        nozzle: slicedNozzles[index] ?? '',
      })),
      summary: {
        time:
          cfg['estimated printing time (normal mode)'] ||
          cfg['total estimated time'] ||
          '',
        weight:
          cfg['total filament weight [g]'] ||
          cfg['total filament used [g]'] ||
          '',
        layers: cfg['total layer number'] || cfg.total_layer_count || '',
        printer: cfg.printer_settings_id ?? '',
        process: cfg.print_settings_id ?? '',
        plate: cfg.curr_bed_type ?? '',
      },
    },
  }
}

function splitList(value: string | undefined, numeric = false): string[] {
  const stripped = (value ?? '').trim().replace(/^"+|"+$/g, '')
  if (!stripped) return []
  const separator = numeric && !stripped.includes(';') ? ',' : ';'
  return stripped
    .split(separator)
    .slice(0, MAX_FILAMENTS)
    .map((v) => v.trim().replace(/^"+|"+$/g, ''))
}

function findUsedTools(lines: readonly string[]): number[] {
  const result: number[] = []
  for (const line of lines) {
    if (!line || !'T \t'.includes(line[0]!)) continue
    const match = /^\s*T(\d+)\s*(?:;.*)?$/.exec(line)
    if (!match) continue
    const index = Number(match[1])
    if (index < MAX_FILAMENTS && !result.includes(index)) result.push(index)
  }
  return result
}

function findSlicedNozzles(cfg: U1SlicerConfig): string[] {
  const kinds = splitList(cfg.nozzle_volume_type, true).map((value) =>
    value.trim().toLowerCase().split(/\s+/).join('_'),
  )
  const map = splitList(cfg.filament_map, true)
  return Array.from({ length: MAX_FILAMENTS }, (_, i) => {
    const value = map[i] ?? ''
    const number = /^\d+$/.test(value) ? Number(value) : 0
    const extruder = number >= 1 && number <= TOOLHEADS ? number - 1 : i
    return kinds[extruder] ?? ''
  })
}

function normaliseColour(value: string | undefined): string | null {
  const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec((value ?? '').trim())
  return match?.[1] ? `#${match[1].toUpperCase()}` : null
}

function numeric(value: string | undefined): number | null {
  if (value === undefined || !value.trim()) return null
  const text = value.trim()
  const digits = String.raw`\d(?:_?\d)*`
  const floatPattern = new RegExp(
    `^[+-]?(?:(?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:e[+-]?${digits})?|inf(?:inity)?|nan)$`,
    'i',
  )
  if (!floatPattern.test(text)) return null
  const n = Number(
    text.replaceAll('_', '').replace(/^([+-]?)inf$/i, '$1Infinity'),
  )
  return n
}
