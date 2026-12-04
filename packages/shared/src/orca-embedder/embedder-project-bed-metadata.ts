// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { BedBounds, Point2 } from './embedder-variable-layers.ts'

/** Parsed project_settings.config; archive reading and JSON decoding are caller responsibilities. */
export type ProjectSnapshot =
  | { readonly kind: 'missing' }
  | { readonly kind: 'malformed' }
  | {
      readonly kind: 'parsed'
      readonly settings: Readonly<Record<string, unknown>>
    }

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }
export type Settings = Readonly<Record<string, JsonValue>>
export type MetadataRefusal =
  | 'malformed-project'
  | 'malformed-settings'
  | 'malformed-bed'
  | 'limit-exceeded'
export type ProjectMetadataResult =
  | {
      readonly ok: true
      readonly project: Settings
      readonly configSource: 'project' | 'preset'
    }
  | { readonly ok: false; readonly code: MetadataRefusal }
export type SettingResult =
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'value'
      readonly value: JsonValue
      readonly source: 'project' | 'preset'
    }
  | {
      readonly kind: 'invalid'
      readonly code: 'malformed-settings' | 'limit-exceeded'
    }
export type BedResult =
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'invalid'
      readonly code: 'malformed-settings' | 'malformed-bed' | 'limit-exceeded'
    }
  | {
      readonly kind: 'bed'
      readonly pointsMm: readonly Point2[]
      readonly boundsMm: BedBounds
      readonly source: 'project' | 'preset'
    }

const MAX_SETTINGS = 4096
const MAX_POINTS = 64
const MAX_POINT_LENGTH = 128
const MAX_KEY_LENGTH = 1024
const MAX_TEXT_LENGTH = 1024 * 1024
const MAX_DEPTH = 32

/** Validate parsed JSON without traversing unbounded structures. */
function validateSettings(
  settings: Readonly<Record<string, unknown>>,
): 'malformed-settings' | 'limit-exceeded' | null {
  if (
    settings === null ||
    typeof settings !== 'object' ||
    Array.isArray(settings)
  )
    return 'malformed-settings'
  const pending: { value: unknown; depth: number }[] = [
    { value: settings, depth: 0 },
  ]
  const seen = new Set<object>()
  let nodes = 0
  let textLength = 0
  while (pending.length) {
    const current = pending.pop()
    if (!current) break
    if (++nodes > MAX_SETTINGS || current.depth > MAX_DEPTH)
      return 'limit-exceeded'
    const value = current.value
    if (typeof value === 'string') {
      textLength += value.length
      if (textLength > MAX_TEXT_LENGTH) return 'limit-exceeded'
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) return 'malformed-settings'
    } else if (value !== null && typeof value === 'object') {
      if (seen.has(value)) return 'malformed-settings'
      seen.add(value)
      if (Array.isArray(value)) {
        if (value.length > MAX_SETTINGS - nodes - pending.length)
          return 'limit-exceeded'
        for (const item of value)
          pending.push({ value: item, depth: current.depth + 1 })
      } else {
        const prototype: unknown = Object.getPrototypeOf(value)
        if (prototype !== Object.prototype && prototype !== null)
          return 'malformed-settings'
        const keys = Object.keys(value)
        if (keys.length > MAX_SETTINGS - nodes - pending.length)
          return 'limit-exceeded'
        for (const key of keys) {
          if (key.length > MAX_KEY_LENGTH) return 'limit-exceeded'
          textLength += key.length
          if (textLength > MAX_TEXT_LENGTH) return 'limit-exceeded'
          pending.push({
            value: (value as Record<string, unknown>)[key],
            depth: current.depth + 1,
          })
        }
      }
    } else if (value !== null && typeof value !== 'boolean') {
      return 'malformed-settings'
    }
  }
  return null
}

const own = (record: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key)

/** The empty or absent project selects the preset source, as in _read. */
export function projectMetadata(
  snapshot: ProjectSnapshot,
): ProjectMetadataResult {
  if (snapshot.kind === 'malformed')
    return { ok: false, code: 'malformed-project' }
  const project = snapshot.kind === 'parsed' ? snapshot.settings : {}
  const refusal = validateSettings(project)
  if (refusal) return { ok: false, code: refusal }
  return {
    ok: true,
    project: project as Settings,
    configSource: Object.keys(project).length ? 'project' : 'preset',
  }
}

/** Package.setting selects the first list item, including an empty list as null. */
export function projectSetting(
  project: Readonly<Record<string, unknown>>,
  fallback: Readonly<Record<string, unknown>>,
  key: string,
): SettingResult {
  if (key.length > MAX_KEY_LENGTH)
    return { kind: 'invalid', code: 'limit-exceeded' }
  const refusal = validateSettings(project) ?? validateSettings(fallback)
  if (refusal) return { kind: 'invalid', code: refusal }
  const source = own(project, key) ? 'project' : 'preset'
  const record = source === 'project' ? project : fallback
  if (!own(record, key)) return { kind: 'missing' }
  const raw = record[key]
  return {
    kind: 'value',
    value: (Array.isArray(raw)
      ? raw.length
        ? raw[0]
        : null
      : raw) as JsonValue,
    source,
  }
}

/** _bed uses the complete printable_area list, not Package.setting's first item. */
export function projectBed(
  project: Readonly<Record<string, unknown>>,
  fallback: Readonly<Record<string, unknown>>,
): BedResult {
  const refusal = validateSettings(project) ?? validateSettings(fallback)
  if (refusal) return { kind: 'invalid', code: refusal }
  const source = own(project, 'printable_area') ? 'project' : 'preset'
  const record = source === 'project' ? project : fallback
  if (!own(record, 'printable_area')) return { kind: 'missing' }
  const raw = record['printable_area']
  if (
    typeof raw === 'string' &&
    raw.length > MAX_POINTS * (MAX_POINT_LENGTH + 1)
  )
    return { kind: 'invalid', code: 'limit-exceeded' }
  const entries: unknown[] =
    typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? raw : []
  if (entries.length > MAX_POINTS)
    return { kind: 'invalid', code: 'limit-exceeded' }
  if (entries.length < 3) return { kind: 'invalid', code: 'malformed-bed' }
  const points: Point2[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string')
      return { kind: 'invalid', code: 'malformed-bed' }
    if (entry.length > MAX_POINT_LENGTH)
      return { kind: 'invalid', code: 'limit-exceeded' }
    const components = entry.split('x')
    if (components.length !== 2)
      return { kind: 'invalid', code: 'malformed-bed' }
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
    const xText = components[0]?.trim() ?? ''
    const yText = components[1]?.trim() ?? ''
    if (!numeric.test(xText) || !numeric.test(yText))
      return { kind: 'invalid', code: 'malformed-bed' }
    const x = Number(xText)
    const y = Number(yText)
    if (!Number.isFinite(x) || !Number.isFinite(y))
      return { kind: 'invalid', code: 'malformed-bed' }
    points.push([x, y])
  }
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  return {
    kind: 'bed',
    pointsMm: points,
    boundsMm: [
      [Math.min(...xs), Math.min(...ys)],
      [Math.max(...xs), Math.max(...ys)],
    ],
    source,
  }
}
