// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type FilamentFacts = {
  uid?: string | null
  sku?: string | null
  vendor?: string | null
  manufacturer?: string | null
  type?: string | null
  sub_type?: string | null
}
export type Observation = {
  sourceId: string
  printerId: string
  toolId: string
  spoolId?: string | number | null
  head: FilamentFacts
  tag?: FilamentFacts | null
}
export type ObservationResult =
  | {
      kind: 'resolved'
      sourceId: string
      printerId: string
      toolId: string
      keys: string[]
      override: string | null
    }
  | {
      kind: 'refused'
      reason:
        | 'missing-identity'
        | 'limit-exceeded'
        | 'malformed'
        | 'snapshot-not-found'
        | 'ambiguous-snapshot'
    }

const MAX_ITEMS = 10_000
const MAX_TEXT = 4_096

function facts(
  head: FilamentFacts,
  tag: FilamentFacts = {},
): { vendor: string; material: string; subtype: string } {
  return {
    vendor: tag.vendor || tag.manufacturer || head.vendor || '',
    material: tag.type || head.type || '',
    subtype: tag.sub_type || head.sub_type || '',
  }
}

export function observationKeys(input: {
  spoolId?: string | number | null
  uid?: string | null
  sku?: string | null
  vendor?: string | null
  material?: string | null
  subtype?: string | null
}): string[] {
  const keys: string[] = []
  if (
    input.spoolId !== null &&
    input.spoolId !== undefined &&
    input.spoolId !== ''
  )
    keys.push(`spool:${input.spoolId}`)
  for (const [prefix, value] of [
    ['tag', input.uid],
    ['sku', input.sku],
  ] as const) {
    if (value?.trim()) keys.push(`${prefix}:${value.trim().toLowerCase()}`)
  }
  if (input.material?.trim()) {
    const kind = `${input.vendor || ''}|${input.material}|`.toLowerCase()
    keys.push(`mat:${kind}${(input.subtype || '').toLowerCase()}`)
    if (input.subtype) keys.push(`mat:${kind}`)
  }
  return keys
}

export function toolheadKeys(
  head: FilamentFacts,
  tag: FilamentFacts = {},
  spoolId?: string | number | null,
): string[] {
  return observationKeys({
    spoolId: spoolId ?? null,
    uid: tag.uid ?? null,
    sku: tag.sku ?? null,
    ...facts(head, tag),
  })
}

export function overrideName(
  names: readonly string[],
  head: FilamentFacts,
  tag: FilamentFacts,
  overrides: Readonly<Record<string, unknown>>,
): string | null {
  const pins = new Map(
    Object.entries(overrides).map(([key, value]) => [
      key.trim().toLowerCase(),
      value,
    ]),
  )
  const { vendor, material, subtype } = facts(head, tag)
  for (const key of [
    `uid:${tag.uid || ''}`,
    `sku:${tag.sku || ''}`,
    `${vendor}|${material}|${subtype}`,
    `${vendor}|${material}|`,
  ]) {
    const name = pins.get(key.toLowerCase())
    if (typeof name === 'string' && names.includes(name)) return name
  }
  return null
}

export function overridesAsMatches(
  overrides: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const result: Record<string, string> = Object.create(null)
  for (const [raw, value] of Object.entries(overrides)) {
    const key = raw.trim().toLowerCase()
    if (typeof value !== 'string' || !value.trim()) continue
    if (key.startsWith('uid:') && key.slice(4))
      result[`tag:${key.slice(4)}`] = value.trim()
    else if (key.startsWith('sku:') && key.slice(4)) result[key] = value.trim()
    else if (key.includes('|')) result[`mat:${key}`] = value.trim()
  }
  return result
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function filamentFacts(value: unknown): value is FilamentFacts {
  if (!record(value)) return false
  return ['uid', 'sku', 'vendor', 'manufacturer', 'type', 'sub_type'].every(
    (key) => value[key] == null || typeof value[key] === 'string',
  )
}

function observation(value: unknown): value is Observation {
  return (
    record(value) &&
    typeof value.sourceId === 'string' &&
    typeof value.printerId === 'string' &&
    typeof value.toolId === 'string' &&
    (value.spoolId == null ||
      typeof value.spoolId === 'string' ||
      (typeof value.spoolId === 'number' && Number.isFinite(value.spoolId))) &&
    filamentFacts(value.head) &&
    (value.tag == null || filamentFacts(value.tag))
  )
}

export function resolveObservation(input: unknown): ObservationResult {
  if (
    !record(input) ||
    !observation(input.observation) ||
    !Array.isArray(input.names) ||
    !input.names.every((name: unknown) => typeof name === 'string') ||
    !record(input.overrides)
  )
    return { kind: 'refused', reason: 'malformed' }
  const o = input.observation
  const names: string[] = input.names
  const overrides = input.overrides
  if (!o.sourceId.trim() || !o.printerId.trim() || !o.toolId.trim())
    return { kind: 'refused', reason: 'missing-identity' }
  if (names.length > MAX_ITEMS || Object.keys(overrides).length > MAX_ITEMS)
    return { kind: 'refused', reason: 'limit-exceeded' }
  const strings = [
    o.sourceId,
    o.printerId,
    o.toolId,
    String(o.spoolId ?? ''),
    ...Object.values(o.head),
    ...Object.values(o.tag || {}),
    ...names,
    ...Object.keys(overrides),
    ...Object.values(overrides),
  ]
  if (strings.some((v) => typeof v === 'string' && v.length > MAX_TEXT))
    return { kind: 'refused', reason: 'limit-exceeded' }
  return {
    kind: 'resolved',
    sourceId: o.sourceId,
    printerId: o.printerId,
    toolId: o.toolId,
    keys: toolheadKeys(o.head, o.tag || {}, o.spoolId),
    override: overrideName(names, o.head, o.tag || {}, overrides),
  }
}

/** Select a supplied snapshot only by its exact source, printer and tool identity. */
export function resolveScopedObservation(input: unknown): ObservationResult {
  if (
    !record(input) ||
    !observation(input.observation) ||
    !Array.isArray(input.snapshots)
  )
    return { kind: 'refused', reason: 'malformed' }
  if (input.snapshots.length > MAX_ITEMS)
    return { kind: 'refused', reason: 'limit-exceeded' }
  const o = input.observation
  if (!o.sourceId.trim() || !o.printerId.trim() || !o.toolId.trim())
    return { kind: 'refused', reason: 'missing-identity' }
  const matches: Record<string, unknown>[] = []
  for (const snapshot of input.snapshots) {
    if (
      !record(snapshot) ||
      typeof snapshot.sourceId !== 'string' ||
      typeof snapshot.printerId !== 'string' ||
      typeof snapshot.toolId !== 'string'
    )
      return { kind: 'refused', reason: 'malformed' }
    if (
      snapshot.sourceId === o.sourceId &&
      snapshot.printerId === o.printerId &&
      snapshot.toolId === o.toolId
    )
      matches.push(snapshot)
  }
  if (!matches.length) return { kind: 'refused', reason: 'snapshot-not-found' }
  if (matches.length > 1)
    return { kind: 'refused', reason: 'ambiguous-snapshot' }
  return resolveObservation({
    observation: o,
    names: matches[0]?.names,
    overrides: matches[0]?.overrides,
  })
}
