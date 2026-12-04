// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Pure I/O boundary: callers supply generated JSON profiles, an optional state file,
 * and the already-enumerated regular files of an installed bundle. No paths are read. */
export type ProfileValue =
  | null
  | boolean
  | number
  | string
  | ProfileValue[]
  | { [key: string]: ProfileValue }
export type BundleFile = { path: string; contents: Uint8Array }
export type BundleInput = {
  profiles: readonly { name: string; value: ProfileValue }[]
  state: string | null
  bundle: readonly BundleFile[] | null
  force: boolean
}
export type BundleResult =
  | {
      kind: 'ok'
      digest: string
      syncedDigest: string
      changed: boolean
      bundle: BundleFile[] | null
    }
  | { kind: 'refused'; reason: string }

const maxEntries = 4096
const maxBytes = 8 * 1024 * 1024
const encoder = new TextEncoder()

function quote(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}
function compare(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0) ?? 0)
  const y = Array.from(b, (c) => c.codePointAt(0) ?? 0)
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0)
    if (difference) return difference
  }
  return x.length - y.length
}
function canonical(value: ProfileValue, depth: number): string {
  if (depth > 32) throw new Error('profile nesting exceeds limit')
  if (value === null) return 'null'
  if (typeof value === 'string') return quote(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0))
      throw new Error('unsupported profile number')
    return String(value)
  }
  if (Array.isArray(value))
    return `[${value.map((v) => canonical(v, depth + 1)).join(', ')}]`
  if (
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error('invalid profile value')
  return `{${Object.keys(value)
    .sort(compare)
    .map((key) => `${quote(key)}: ${canonical(value[key]!, depth + 1)}`)
    .join(', ')}}`
}
function syncedDigest(state: string | null): string {
  if (state === null) return ''
  try {
    const parsed: unknown = JSON.parse(state)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return ''
    const hash: unknown = Reflect.get(parsed, 'hash')
    if (!hash) return ''
    if (typeof hash === 'string') return hash
    if (typeof hash === 'boolean') return 'True'
    if (typeof hash === 'number' && Number.isSafeInteger(hash))
      return String(hash)
    throw new Error('unsupported state hash')
  } catch (error) {
    if (error instanceof SyntaxError) return ''
    throw error
  }
}
function validPath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path
      .split('/')
      .every((part) => part !== '' && part !== '.' && part !== '..')
  )
}
export async function bundleSignatures(
  input: BundleInput,
): Promise<BundleResult> {
  try {
    if (
      input.profiles.length > maxEntries ||
      (input.bundle?.length ?? 0) > maxEntries
    )
      throw new Error('entry limit exceeded')
    const profiles: Record<string, ProfileValue> = Object.create(null)
    let bytes = encoder.encode(input.state ?? '').length
    for (const entry of input.profiles) {
      if (
        !validPath(entry.name) ||
        entry.name.includes('/') ||
        Object.hasOwn(profiles, entry.name)
      )
        throw new Error('invalid or duplicate profile name')
      profiles[entry.name] = entry.value
    }
    const json = canonical(profiles, 0)
    bytes += encoder.encode(json).length
    const seen = new Set<string>()
    const bundle =
      input.bundle?.map((file) => {
        if (!validPath(file.path) || seen.has(file.path))
          throw new Error('invalid or duplicate bundle path')
        seen.add(file.path)
        bytes += encoder.encode(file.path).length + file.contents.byteLength
        return { path: file.path, contents: file.contents.slice() }
      }) ?? null
    if (bytes > maxBytes) throw new Error('byte limit exceeded')
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(json))
    const digest = Array.from(new Uint8Array(hash), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join('')
    const previous = syncedDigest(input.state)
    return {
      kind: 'ok',
      digest,
      syncedDigest: previous,
      changed: input.force || previous !== digest,
      bundle,
    }
  } catch (error) {
    return {
      kind: 'refused',
      reason: error instanceof Error ? error.message : 'invalid input',
    }
  }
}
