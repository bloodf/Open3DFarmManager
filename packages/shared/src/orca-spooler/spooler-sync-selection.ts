// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type Change = readonly [string | null, string | null]
export type Changes = Record<string, Change>
export type Preset = { name: string; values: Record<string, string | null> }
export type Presets = {
  edited: Preset
  selected: Preset | null
  saved: readonly Preset[]
}
export type Pick = {
  name: string
  linked: boolean
  own?: boolean
  where: readonly [number, string]
}
export type SelectionContext = {
  presets: Presets
  picks: readonly Pick[]
  settingsKeys: readonly string[]
  base: Record<string, string | string[]> | null
}
const prefix = '_local/spooler/'

export function unsavedChanges(presets: Presets, name: string): Changes {
  const { edited, selected } = presets
  if (!selected || selected.name !== name || edited.name !== name) return {}
  const changes: Changes = {}
  for (const key of Object.keys(edited.values)) {
    const value = edited.values[key] ?? null
    const saved = selected.values[key] ?? null
    if (value !== saved) changes[key] = [value, saved]
  }
  return changes
}

export function editedChanges(presets: Presets): {
  name: string
  changes: Changes
} {
  const name = presets.edited.name
  if (!name.startsWith(prefix) || presets.selected?.name !== name)
    throw new Error(
      "Open a Spooler preset in OrcaSlicer's filament settings and change it first.",
    )
  const short = name.slice(prefix.length)
  const changes = unsavedChanges(presets, name)
  if (!Object.keys(changes).length)
    throw new Error(`${short} has no unsaved changes to send.`)
  return { name: short, changes }
}

function items(text: string, key: string): string[] {
  if (key !== 'filament_notes')
    return text.split(',').map((item) => item.trim())
  const result: string[] = []
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|([^;]+)/g)) {
    const quoted = match[1] ?? ''
    const plain = match[2] ?? ''
    result.push(
      quoted || !plain
        ? quoted.replace(/\\(.)/g, (_, c: string) =>
            c === 'n' ? '\n' : c === 'r' ? '\r' : c,
          )
        : plain.trim(),
    )
  }
  return result.length ? result : ['']
}
function numeric(text: string): number | null {
  const value = text.replace(/%+$/, '').trim()
  if (
    !value ||
    !/^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)$/i.test(
      value,
    )
  )
    return null
  const n = Number(value)
  return Number.isNaN(n) ? null : n
}
function same(first: string[], second: string[]): boolean {
  if (first.length === 1) first = Array(second.length).fill(first[0])
  if (second.length === 1) second = Array(first.length).fill(second[0])
  return (
    first.length === second.length &&
    first.every((a, i) => {
      const b = second[i] ?? ''
      const x = numeric(a),
        y = numeric(b)
      return (
        a === b ||
        (x !== null && y !== null && x.toPrecision(6) === y.toPrecision(6))
      )
    })
  )
}
function orcaText(values: string[], key: string): string {
  if (key !== 'filament_notes') return values.join(',')
  return values
    .map(
      (v) =>
        `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`,
    )
    .join(';')
}
export function chosenChanges(
  context: SelectionContext,
  full: string,
): { name: string; changes: Changes; where: Pick['where'] | null } {
  const pick = context.picks.find((p) => p.name === full)
  if (!pick)
    throw new Error(
      "That preset is no longer one of this spool's. Refresh, then send it again.",
    )
  if (pick.own)
    throw new Error(
      `${full} is linked to this spool only, and Spoolman keeps settings on the filament every spool of it shares; nothing was sent. Save your changes in the preset itself, or link the filament instead.`,
    )
  const name = full.startsWith(prefix) ? full.slice(prefix.length) : full
  const changes = unsavedChanges(context.presets, full)
  if (!pick.linked) return { name, changes, where: null }
  if (Object.keys(changes).length) return { name, changes, where: pick.where }
  if (!pick.where[1])
    throw new Error('Select a printer in OrcaSlicer first, then send again.')
  const preset = context.presets.saved.find((p) => p.name === full)
  if (!preset || !context.base)
    throw new Error(
      `${name} can't be compared with a Spooler preset for this printer; nothing was sent.`,
    )
  for (const key of [...context.settingsKeys].sort()) {
    const was = context.base[key]
    const value = preset.values[key]
    if (was === undefined || value == null) continue
    const baseline = Array.isArray(was) ? was : items(was, key)
    if (!same(items(value, key), baseline))
      changes[key] = [value, orcaText(baseline, key)]
  }
  return { name, changes, where: pick.where }
}
export function sendable(context: SelectionContext | null): Set<string> | null {
  if (!context) return null
  const result = new Set<string>()
  for (const pick of context.picks) {
    try {
      if (Object.keys(chosenChanges(context, pick.name).changes).length)
        result.add(pick.name)
    } catch {
      result.add(pick.name)
    }
  }
  return result
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Settings = Record<string, Json>
const missing = Symbol('missing')
type Maybe = Json | typeof missing
function equal(a: Maybe, b: Maybe): boolean {
  if (a === missing || b === missing) return a === b
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equal(v, b[i] ?? null))
  if (isObject(a) && isObject(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(
        (k) => Object.hasOwn(b, k) && equal(a[k] ?? null, b[k] ?? null),
      )
    )
  return a === b
}
function isObject(v: Maybe): v is Settings {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function get(o: Settings, key: string): Maybe {
  return Object.hasOwn(o, key) ? (o[key] ?? null) : missing
}
export function mergeSettings(
  base: Settings,
  local: Settings,
  remote: Settings,
  target: string,
): { merged: Settings; conflicts: Set<string> } {
  const merged: Settings = structuredClone(remote)
  const conflicts = new Set<string>()
  for (const name of new Set([...Object.keys(base), ...Object.keys(local)])) {
    const old = get(base, name),
      next = get(local, name),
      now = get(remote, name)
    if (equal(old, next)) continue
    if (
      (isObject(old) || old === missing) &&
      (isObject(next) || next === missing) &&
      (isObject(now) || now === missing)
    ) {
      const before = old === missing ? {} : old,
        after = next === missing ? {} : next
      const section = now === missing ? {} : { ...now }
      for (const key of new Set([
        ...Object.keys(before),
        ...Object.keys(after),
      ])) {
        const was = get(before, key),
          want = get(after, key),
          has = get(section, key)
        if (equal(was, want)) continue
        if (!equal(has, was) && !equal(has, want)) conflicts.add(key)
        else if (want === missing) delete section[key]
        else section[key] = structuredClone(want)
      }
      if (Object.keys(section).length || now !== missing) merged[name] = section
    } else if (equal(now, old) || equal(now, next)) {
      if (next === missing) delete merged[name]
      else merged[name] = structuredClone(next)
    } else {
      for (const key of isObject(next) ? Object.keys(next) : [name])
        conflicts.add(key)
    }
  }
  if (Object.hasOwn(merged, target)) {
    const value = merged[target]
    delete merged[target]
    if (value !== undefined) merged[target] = value
  }
  return { merged, conflicts }
}
