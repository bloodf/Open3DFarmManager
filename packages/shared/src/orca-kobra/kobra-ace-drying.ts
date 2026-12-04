// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

type ObjectValue = Record<string, unknown>
export type AceDryingUnit = {
  id: number
  status: number
  target_temp: number
  duration: number
  remain_time: number
  humidity: number | null
  current_temp: number | null
}
export type AceDryingState = Partial<Omit<AceDryingUnit, 'id'>> & {
  units?: AceDryingUnit[]
  [key: string]: unknown
}

function object(value: unknown): ObjectValue | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

// Python float accepts booleans and numeric strings, but not empty strings or arrays.
function numeric(value: unknown, fallback: number | null): number | null {
  if (
    typeof value !== 'number' &&
    typeof value !== 'string' &&
    typeof value !== 'boolean'
  )
    return fallback
  if (
    typeof value === 'string' &&
    !/^[+-]?(?:(?:\d(?:_?\d)*)?(?:\.(?:\d(?:_?\d)*)?)|(?:\d(?:_?\d)*))(?:[eE][+-]?\d(?:_?\d)*)?$/.test(
      value.trim(),
    )
  )
    return fallback
  const n = Number(
    typeof value === 'string' ? value.replaceAll('_', '') : value,
  )
  return Number.isFinite(n) ? n : fallback
}
function num(value: unknown, fallback = 0): number {
  return numeric(value, fallback) ?? fallback
}
function first(
  src: ObjectValue,
  keys: string[],
  fallback: number | null,
): number | null {
  for (const key of keys) {
    if (src[key] != null) return numeric(src[key], fallback)
  }
  return fallback
}
const humidityKeys = [
  'humidity',
  'current_humidity',
  'cur_humidity',
  'relative_humidity',
  'humidity_value',
]
const tempKeys = [
  'current_temp',
  'cur_temp',
  'temperature',
  'temp',
  'drying_temp',
  'chamber_temp',
]
function minutes(src: ObjectValue, key: string, fallback = 0): number {
  const n = num(key in src ? src[key] : fallback)
  return Math.max(0, n > 1440 ? Math.floor(n / 60 + 0.5) : Math.trunc(n))
}
function source(box: ObjectValue): ObjectValue | undefined {
  const status = box.drying_status
  // Python's `or` treats empty dictionaries, lists, strings and zero as false.
  const truthy =
    status && (typeof status !== 'object' || Object.keys(status).length > 0)
  return object(truthy ? status : box.drying_settings)
}

export function aggregateAceDryingState(
  data: ObjectValue,
  boxes: ObjectValue[],
  current: AceDryingState = {},
): AceDryingState {
  const units: AceDryingUnit[] = []
  for (const box of boxes) {
    const id = num(box.id, -1)
    if (id < 0) continue
    const bs = source(box) ?? {}
    const humidity = first(bs, humidityKeys, first(box, humidityKeys, null))
    const currentTemp = first(bs, tempKeys, first(box, tempKeys, null))
    if (Object.keys(bs).length || humidity !== null || currentTemp !== null) {
      units.push({
        id,
        status: num(bs.status),
        target_temp: num(bs.target_temp),
        duration: minutes(bs, 'duration'),
        remain_time: minutes(bs, 'remain_time'),
        humidity,
        current_temp: currentTemp,
      })
    }
  }
  const primary = units.find((unit) => unit.status !== 0) ?? units[0]
  const src = source(data)
  if (src) {
    return {
      status: num(src.status, current.status ?? 0),
      target_temp: num(src.target_temp, current.target_temp ?? 0),
      duration: minutes(src, 'duration', current.duration ?? 0),
      remain_time: minutes(src, 'remain_time', current.remain_time ?? 0),
      humidity: first(
        src,
        humidityKeys,
        primary ? primary.humidity : (current.humidity ?? null),
      ),
      current_temp: first(
        src,
        tempKeys,
        primary ? primary.current_temp : (current.current_temp ?? null),
      ),
      units,
    }
  }
  if (primary) {
    const { id: _id, ...state } = primary
    return { ...state, units }
  }
  return { ...current }
}

type Preset = { temp: number; duration_sec: number }
type CustomPreset = Preset & { name: string }
export type AceDryPresets = {
  pla: Preset
  pla_plus: Preset
  petg: Preset
  tpu: Preset
  abs_asa: Preset
  pa_pc: Preset
  custom_1: CustomPreset
  custom_2: CustomPreset
  custom_3: CustomPreset
}
export function defaultAceDryPresets(): AceDryPresets {
  return {
    pla: { temp: 45, duration_sec: 14400 },
    pla_plus: { temp: 45, duration_sec: 14400 },
    petg: { temp: 50, duration_sec: 14400 },
    tpu: { temp: 55, duration_sec: 14400 },
    abs_asa: { temp: 45, duration_sec: 28800 },
    pa_pc: { temp: 55, duration_sec: 43200 },
    custom_1: { name: 'Custom 1', temp: 45, duration_sec: 14400 },
    custom_2: { name: 'Custom 2', temp: 45, duration_sec: 14400 },
    custom_3: { name: 'Custom 3', temp: 45, duration_sec: 14400 },
  }
}
function integer(value: unknown, fallback: number): number {
  if (typeof value === 'string' && !/^[+-]?\d(?:_?\d)*$/.test(value.trim()))
    return fallback
  const n = numeric(value, fallback)
  return Math.trunc(n ?? fallback)
}
function pythonString(value: unknown): string {
  if (value === null) return 'None'
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (Array.isArray(value)) return `[${value.map(pythonRepr).join(', ')}]`
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .map(([key, item]) => `${pythonRepr(key)}: ${pythonRepr(item)}`)
      .join(', ')}}`
  return String(value)
}
function pythonRepr(value: unknown): string {
  if (typeof value === 'string')
    return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
  return pythonString(value)
}
export function sanitizeAceDryPresets(input: unknown): AceDryPresets {
  const result = defaultAceDryPresets()
  const presets = object(input) ?? {}
  for (const key of Object.keys(result) as (keyof AceDryPresets)[]) {
    const preset = result[key]
    const src = object(presets[key])
    if (!src) continue
    preset.temp = Math.max(
      30,
      Math.min(
        80,
        integer('temp' in src ? src.temp : preset.temp, preset.temp),
      ),
    )
    preset.duration_sec = Math.max(
      600,
      Math.min(
        86400,
        integer(
          'duration_sec' in src ? src.duration_sec : preset.duration_sec,
          preset.duration_sec,
        ),
      ),
    )
    if ('name' in preset && 'name' in src)
      preset.name = pythonString(src.name).trim() || preset.name
  }
  return result
}
