// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { createHash } from 'node:crypto'

export type CacheJson =
  null | boolean | number | string | CacheJson[] | CacheSpool
export interface CacheSpool {
  [key: string]: CacheJson
}
export interface SourceIdentity {
  farm: string
  originKey: string
  archived: boolean
}
export interface CacheMemory {
  farm: string
  key: string
  spools: CacheSpool[]
  sig: string
  at: number
}
export interface PersistPlan {
  farm: string
  key: string
  spools: CacheSpool[]
}
export type CacheReason =
  | 'invalid-identity'
  | 'invalid-time'
  | 'invalid-snapshot'
  | 'identity-mismatch'
  | 'limit-exceeded'
export type KeyResult =
  { kind: 'key'; key: string } | { kind: 'refused'; reason: CacheReason }
export type CacheResult =
  | { kind: 'stored'; memory: CacheMemory; persist: PersistPlan | null }
  | {
      kind: 'hit'
      memory: CacheMemory
      spools: CacheSpool[]
      source: 'memory' | 'persisted'
    }
  | { kind: 'miss'; memory: CacheMemory | null }
  | { kind: 'refused'; reason: CacheReason; memory: CacheMemory | null }

const hash = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex')
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null)
const time = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

function field(value: unknown, key: string): unknown {
  if (!record(value)) return fail('invalid-snapshot')
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  if (!descriptor) return undefined
  if (!('value' in descriptor)) return fail('invalid-snapshot')
  return descriptor.value
}
function parseIdentity(value: unknown): SourceIdentity | null {
  const farm = field(value, 'farm'),
    originKey = field(value, 'originKey'),
    archived = field(value, 'archived')
  if (
    typeof farm !== 'string' ||
    !farm ||
    farm.length > 256 ||
    typeof originKey !== 'string' ||
    !originKey ||
    originKey.length > 4096 ||
    !originKey.isWellFormed() ||
    typeof archived !== 'boolean'
  )
    return null
  return { farm, originKey, archived }
}
export function listKey(identity: SourceIdentity): KeyResult {
  try {
    const parsed = parseIdentity(identity)
    if (!parsed) return { kind: 'refused', reason: 'invalid-identity' }
    return {
      kind: 'key',
      key: hash(
        `${parsed.originKey}\n${parsed.archived ? 'True' : 'False'}`,
      ).slice(0, 16),
    }
  } catch {
    return { kind: 'refused', reason: 'invalid-identity' }
  }
}

class InvalidSnapshot extends Error {
  constructor(readonly reason: CacheReason) {
    super(reason)
  }
}
const fail = (reason: CacheReason): never => {
  throw new InvalidSnapshot(reason)
}

// Clone and bound external JSON before serializing. No getters, toJSON or cycles run.
function snapshot(value: unknown): CacheJson {
  let nodes = 0,
    chars = 0
  const ancestors = new Set<object>()
  function visit(item: unknown, depth: number): CacheJson {
    if (++nodes > 20000 || depth > 16) return fail('limit-exceeded')
    if (item === null || typeof item === 'boolean') return item
    if (typeof item === 'string') {
      chars += item.length
      if (chars > 1048576) return fail('limit-exceeded')
      return item
    }
    if (typeof item === 'number') {
      if (
        !Number.isFinite(item) ||
        (Number.isInteger(item) && !Number.isSafeInteger(item))
      )
        return fail('invalid-snapshot')
      return item
    }
    if (typeof item !== 'object' || !item || ancestors.has(item))
      return fail('invalid-snapshot')
    ancestors.add(item)
    let result: CacheJson
    if (Array.isArray(item)) {
      if (item.length > 1000) return fail('limit-exceeded')
      const out: CacheJson[] = []
      for (let i = 0; i < item.length; i++) {
        const field = Object.getOwnPropertyDescriptor(item, String(i))
        if (!field || !('value' in field)) return fail('invalid-snapshot')
        out.push(visit(field.value, depth + 1))
      }
      result = out
    } else {
      if (!record(item)) return fail('invalid-snapshot')
      const out: CacheSpool = {}
      let count = 0
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue
        if (++count > 1000) return fail('limit-exceeded')
        chars += key.length
        if (chars > 1048576) return fail('limit-exceeded')
        const field = Object.getOwnPropertyDescriptor(item, key)
        if (!field || !('value' in field)) return fail('invalid-snapshot')
        Object.defineProperty(out, key, {
          value: visit(field.value, depth + 1),
          enumerable: true,
        })
      }
      result = out
    }
    ancestors.delete(item)
    return result
  }
  return visit(value, 0)
}

function spools(value: CacheJson, filter: boolean): CacheSpool[] {
  if (!Array.isArray(value)) return fail('invalid-snapshot')
  const out: CacheSpool[] = []
  for (const entry of value) {
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry))
      out.push(entry)
    else if (!filter) return fail('invalid-snapshot')
  }
  return out
}
const quoted = (value: string): string =>
  JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
function canonical(value: CacheJson): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return quoted(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '-0.0'
    if (Number.isInteger(value)) return String(value)
    const text = String(value)
    if (Math.abs(value) < 0.0001) {
      const [coefficient, exponent = '0'] = value.toExponential().split('e')
      const n = Number(exponent)
      return `${coefficient}e${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`
    }
    return text
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  // Python sorts Unicode code points; JS's default sort compares UTF-16 units.
  const keys = Object.keys(value).sort((a, b) => {
    const x = Array.from(a),
      y = Array.from(b)
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const delta = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0)
      if (delta) return delta
    }
    return x.length - y.length
  })
  return `{${keys.map((key) => `${quoted(key)}:${canonical(value[key] ?? null)}`).join(',')}}`
}
function memory(value: unknown): CacheMemory | null {
  if (value === null || value === undefined) return null
  const doc = snapshot(value)
  if (
    !record(doc) ||
    typeof doc.farm !== 'string' ||
    !doc.farm ||
    doc.farm.length > 256 ||
    typeof doc.key !== 'string' ||
    !/^[a-f0-9]{16}$/.test(doc.key) ||
    typeof doc.sig !== 'string' ||
    (doc.sig !== '' && !/^[a-f0-9]{64}$/.test(doc.sig)) ||
    !time(doc.at)
  )
    return fail('invalid-snapshot')
  const rows = spools(doc.spools ?? null, false)
  if (doc.sig && doc.sig !== hash(canonical(rows)))
    return fail('invalid-snapshot')
  return {
    farm: doc.farm,
    key: doc.key,
    sig: doc.sig,
    at: doc.at,
    spools: rows,
  }
}
function refusal(error: unknown, prior: CacheMemory | null): CacheResult {
  if (error instanceof InvalidSnapshot)
    return { kind: 'refused', reason: error.reason, memory: prior }
  return { kind: 'refused', reason: 'invalid-snapshot', memory: prior }
}
export function listedPut(input: {
  identity: SourceIdentity
  spools: unknown
  now: number
  priorMemory?: unknown
}): CacheResult {
  let prior: CacheMemory | null = null
  try {
    prior = memory(field(input, 'priorMemory'))
    const identity = parseIdentity(field(input, 'identity'))
    if (!identity)
      return { kind: 'refused', reason: 'invalid-identity', memory: prior }
    const key = listKey(identity)
    if (key.kind === 'refused') return { ...key, memory: prior }
    const now = field(input, 'now')
    if (!time(now))
      return { kind: 'refused', reason: 'invalid-time', memory: prior }
    const rows = spools(snapshot(field(input, 'spools')), false)
    const sig = hash(canonical(rows))
    const next = {
      farm: identity.farm,
      key: key.key,
      spools: rows,
      sig,
      at: now,
    }
    const changed =
      prior?.farm !== next.farm || prior.key !== next.key || prior.sig !== sig
    return {
      kind: 'stored',
      memory: next,
      persist: changed
        ? { farm: next.farm, key: next.key, spools: rows }
        : null,
    }
  } catch (error) {
    return refusal(error, prior)
  }
}
export function listedGet(input: {
  identity: SourceIdentity
  priorMemory?: unknown
  persisted?: unknown
  persistedAt?: number
}): CacheResult {
  let prior: CacheMemory | null = null
  try {
    prior = memory(field(input, 'priorMemory'))
    const identity = parseIdentity(field(input, 'identity'))
    if (!identity)
      return { kind: 'refused', reason: 'invalid-identity', memory: prior }
    const key = listKey(identity)
    if (key.kind === 'refused') return { ...key, memory: prior }
    if (prior?.farm === identity.farm && prior.key === key.key)
      return {
        kind: 'hit',
        memory: prior,
        spools: prior.spools,
        source: 'memory',
      }
    const persisted = field(input, 'persisted')
    if (persisted === null || persisted === undefined)
      return { kind: 'miss', memory: prior }
    const doc = snapshot(persisted)
    if (
      !record(doc) ||
      typeof doc.farm !== 'string' ||
      typeof doc.key !== 'string' ||
      !Array.isArray(doc.spools)
    )
      return { kind: 'refused', reason: 'invalid-snapshot', memory: prior }
    if (doc.farm !== identity.farm || doc.key !== key.key)
      return { kind: 'refused', reason: 'identity-mismatch', memory: prior }
    const persistedAt = field(input, 'persistedAt')
    if (!time(persistedAt))
      return { kind: 'refused', reason: 'invalid-time', memory: prior }
    const next = {
      farm: doc.farm,
      key: doc.key,
      spools: spools(doc.spools, true),
      sig: '',
      at: persistedAt,
    }
    return {
      kind: 'hit',
      memory: next,
      spools: next.spools,
      source: 'persisted',
    }
  } catch (error) {
    return refusal(error, prior)
  }
}
