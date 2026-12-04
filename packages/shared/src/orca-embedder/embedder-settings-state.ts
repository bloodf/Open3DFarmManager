// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/settings.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/settings.py
import { PresetError, upsert, type PresetData } from './embedder-presets-edit'

export type SettingKey =
  | 'ui_language'
  | 'xy_clearance'
  | 'z_clearance'
  | 'cover_magnet'
  | 'cover_nfc'
  | 'magnet_grade'
  | 'fridge_surface'
  | 'user_presets'
  | 'pocket_shapes'
export interface Settings {
  ui_language: string
  xy_clearance: number
  z_clearance: number
  cover_magnet: number
  cover_nfc: number
  magnet_grade: string
  fridge_surface: string
  user_presets: PresetData[]
  pocket_shapes: Record<string, string>
}
export type Cleaning =
  | { kind: 'ok'; value: unknown; idsUsed: number }
  | { kind: 'unknown-key' }
  | { kind: 'invalid-value' }
  | { kind: 'missing-generated-id' }
export type StateResult =
  | {
      kind: 'ok'
      saved: Record<string, unknown>
      effective: Settings
      changed: boolean
      idsUsed: number
    }
  | { kind: 'missing-generated-id' }

export function defaultSettings(): Settings {
  return {
    ui_language: 'auto',
    xy_clearance: 0.2,
    z_clearance: 0.2,
    cover_magnet: 1,
    cover_nfc: 0.6,
    magnet_grade: 'N35',
    fridge_surface: 'steel',
    user_presets: [],
    pocket_shapes: {},
  }
}
const keys: SettingKey[] = [
  'ui_language',
  'xy_clearance',
  'z_clearance',
  'cover_magnet',
  'cover_nfc',
  'magnet_grade',
  'fridge_surface',
  'user_presets',
  'pocket_shapes',
]
const choices: Partial<Record<SettingKey, readonly string[]>> = {
  ui_language: ['auto', 'en', 'pt-BR', 'es', 'de', 'zh-CN', 'pl'],
  magnet_grade: ['N35', 'N42', 'N52', 'ferrite'],
  fridge_surface: ['steel', 'stainless', 'board'],
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function presets(value: unknown, ids: readonly string[]): Cleaning {
  if (!Array.isArray(value)) return { kind: 'invalid-value' }
  const out: PresetData[] = []
  const seen = new Set<unknown>()
  let used = 0
  for (const raw of value) {
    const missing = record(raw) && raw.id == null
    try {
      let candidate = raw
      if (missing && record(raw)) {
        // Source generates the ID after validating the name, before dimensions.
        upsert([], {
          ...raw,
          id: 'user-00000000',
          kind: 'magnet',
          shape: 'disc',
          d: 1,
          t: 1,
        })
        const id = ids[used]
        if (id === undefined || !/^user-[0-9a-f]{8}$/u.test(id))
          return { kind: 'missing-generated-id' }
        used++
        candidate = { ...raw, id }
      }
      const item = upsert([], candidate)[0]
      if (!item) continue
      if (!seen.has(item.id) && out.length < 200) {
        seen.add(item.id)
        out.push(item)
      }
    } catch (error) {
      if (!(error instanceof PresetError)) throw error
    }
  }
  return { kind: 'ok', value: out, idsUsed: used }
}
export function cleanSetting(
  key: string,
  value: unknown,
  generatedIds: readonly string[] = [],
): Cleaning {
  if (!keys.some((item) => item === key)) return { kind: 'unknown-key' }
  const setting = keys.find((item) => item === key)
  if (!setting) return { kind: 'unknown-key' }
  const allowed = choices[setting]
  if (allowed)
    return typeof value === 'string' && allowed.includes(value)
      ? { kind: 'ok', value, idsUsed: 0 }
      : { kind: 'invalid-value' }
  if (setting === 'user_presets') return presets(value, generatedIds)
  if (setting === 'pocket_shapes') {
    if (!record(value)) return { kind: 'invalid-value' }
    const entries = Object.entries(value)
      .filter(
        ([id, shape]) =>
          [...id].length > 0 &&
          [...id].length <= 40 &&
          typeof shape === 'string' &&
          ['circle', 'hexagon', 'square', 'rectangle'].includes(shape),
      )
      .slice(-500)
    return { kind: 'ok', value: Object.fromEntries(entries), idsUsed: 0 }
  }
  const high = setting === 'xy_clearance' || setting === 'z_clearance' ? 1 : 10
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= high
    ? { kind: 'ok', value, idsUsed: 0 }
    : { kind: 'invalid-value' }
}
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'boolean' && typeof b === 'number') return Number(a) === b
  if (typeof b === 'boolean' && typeof a === 'number') return a === Number(b)
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  if (record(a) && record(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    )
  return false
}
function derive(
  saved: Record<string, unknown>,
  defaults: Settings,
  ids: readonly string[],
): StateResult {
  const effective = structuredClone(defaults)
  effective.user_presets = []
  effective.pocket_shapes = {}
  let used = 0
  for (const key of keys) {
    if (!Object.hasOwn(saved, key)) continue
    const result = cleanSetting(key, saved[key], ids.slice(used))
    if (result.kind === 'missing-generated-id') return result
    if (result.kind === 'ok') {
      // The key determines the validated value type in cleanSetting.
      Object.assign(effective, { [key]: result.value })
      used += result.idsUsed
    }
  }
  return {
    kind: 'ok',
    saved: structuredClone(saved),
    effective,
    changed: false,
    idsUsed: used,
  }
}
export function effectiveSettings(input: {
  saved: Record<string, unknown>
  defaults: Settings
  generatedIds?: readonly string[]
}): StateResult {
  return derive(input.saved, input.defaults, input.generatedIds ?? [])
}
export function updateSettings(input: {
  saved: Record<string, unknown>
  defaults: Settings
  changes: unknown
  generatedIds?: readonly string[]
}): StateResult {
  const data = structuredClone(input.saved)
  const ids = input.generatedIds ?? []
  let used = 0
  for (const [key, value] of Object.entries(
    record(input.changes) ? input.changes : {},
  )) {
    const result = cleanSetting(key, value, ids.slice(used))
    if (result.kind === 'missing-generated-id') return result
    if (result.kind === 'ok') {
      data[key] = result.value
      used += result.idsUsed
    }
  }
  const changed = !equal(data, input.saved)
  const result = derive(
    changed ? data : input.saved,
    input.defaults,
    ids.slice(used),
  )
  if (result.kind !== 'ok') return result
  return {
    ...result,
    changed,
    idsUsed: used + result.idsUsed,
  }
}
