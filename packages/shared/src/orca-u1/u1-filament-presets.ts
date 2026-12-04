// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee, src/u1control/trays.py.

/** A snapshot supplied by the caller; file keys are normalized POSIX paths without symlinks. */
export interface U1PresetSnapshot {
  index: Readonly<Record<string, unknown>>
  files: Readonly<Record<string, unknown>>
}

export type U1FilamentPresetResult =
  | { kind: 'resolved'; filamentId: string; filamentType: string }
  | { kind: 'refused'; reason: 'input-too-long' | 'invalid-index-entry' }

const MAX_TEXT = 4096
const MAX_DEPTH = 6

type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): RecordValue | undefined {
  return isRecord(value) ? value : undefined
}

function own(object: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

function first(value: unknown): string | null {
  const candidate = Array.isArray(value) ? value[0] : value
  if (typeof candidate !== 'string') return ''
  return candidate.length > MAX_TEXT ? null : candidate.trim()
}

function truthy(value: unknown): boolean | null {
  if (value !== null && typeof value === 'object') return null
  if (typeof value === 'string' && value.length > MAX_TEXT) return null
  return Boolean(value)
}

// Resolve lexical POSIX path components in the caller's symlink-free snapshot.
function normalizePath(path: string): string {
  const absolute = path.startsWith('/')
  const doubleSlash = path.startsWith('//') && !path.startsWith('///')
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts[parts.length - 1] !== '..')
      parts.pop()
    else if (part !== '..' || !absolute) parts.push(part)
  }
  const prefix = doubleSlash ? '//' : absolute ? '/' : ''
  return prefix + parts.join('/') || '.'
}

function parentPath(path: string, parent: string): string {
  const slash = path.lastIndexOf('/')
  const directory = slash < 0 ? '' : path.slice(0, slash + 1)
  return normalizePath(
    parent.startsWith('/') ? `${parent}.json` : `${directory}${parent}.json`,
  )
}

/** Resolve the source's nearest-first fields, following at most six preset files. */
export function resolveU1FilamentPreset(
  name: string,
  snapshot: U1PresetSnapshot,
): U1FilamentPresetResult {
  if (name.length > MAX_TEXT)
    return { kind: 'refused', reason: 'input-too-long' }
  let entry = name ? record(own(snapshot.index, name)) : undefined
  const user = entry ? truthy(own(entry, 'user')) : false
  if (user === null) return { kind: 'refused', reason: 'invalid-index-entry' }
  const inherits = entry && user ? truthy(own(entry, 'inherits')) : false
  if (inherits === null)
    return { kind: 'refused', reason: 'invalid-index-entry' }
  if (entry && user && inherits) {
    if (typeof entry.inherits !== 'string')
      return { kind: 'refused', reason: 'invalid-index-entry' }
    if (entry.inherits.length > MAX_TEXT)
      return { kind: 'refused', reason: 'input-too-long' }
    entry = record(own(snapshot.index, entry.inherits))
  }
  const file = entry?.file
  if (
    file === undefined ||
    file === null ||
    file === '' ||
    file === false ||
    file === 0
  ) {
    return { kind: 'resolved', filamentId: '', filamentType: '' }
  }
  if (typeof file !== 'string')
    return { kind: 'refused', reason: 'invalid-index-entry' }
  if (file.length > MAX_TEXT)
    return { kind: 'refused', reason: 'input-too-long' }
  let path = normalizePath(file)
  let filamentId = ''
  let filamentType = ''
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (path.length > MAX_TEXT)
      return { kind: 'refused', reason: 'input-too-long' }
    const doc = record(own(snapshot.files, path))
    if (!doc) break
    const id = first(own(doc, 'filament_id'))
    const type = first(own(doc, 'filament_type'))
    const parent = first(own(doc, 'inherits'))
    if (id === null || type === null || parent === null) {
      return { kind: 'refused', reason: 'input-too-long' }
    }
    filamentId ||= id
    filamentType ||= type
    if ((filamentId && filamentType) || !parent) break
    path = parentPath(path, parent)
  }
  return { kind: 'resolved', filamentId, filamentType }
}
