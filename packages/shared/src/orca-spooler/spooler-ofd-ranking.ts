// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

const MAX_PROFILES = 10000
const MAX_TEXT = 512
const fields = [
  'id',
  'brand',
  'material',
  'filament',
  'profile_name',
  'inherits',
  'path',
] as const
type Field = (typeof fields)[number]
type Profile = Record<Field, string>
export type OfdReason = ['material' | 'variant' | 'vendor' | 'word', string]
export interface OfdRankedProfile {
  name: string
  score: number
  reasons: OfdReason[]
  source: 'ofd'
  id: string
  path: string
  inherits: string
  brand: string
  material: string
}
export type OfdRankingResult =
  | { kind: 'success'; profiles: OfdRankedProfile[] }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit-exceeded' }

const aliases: Readonly<Record<string, string>> = {
  'PLA+': 'PLA',
  PLAPLUS: 'PLA',
  PLAPRO: 'PLA',
  HSPLA: 'PLA',
  PLAHS: 'PLA',
  SILKPLA: 'PLA',
  PLASILK: 'PLA',
  MATTEPLA: 'PLA',
  PLAMATTE: 'PLA',
  'PETG+': 'PETG',
  HSPETG: 'PETG',
  PETGHS: 'PETG',
  PETGHF: 'PETG',
  'ABS+': 'ABS',
  NYLON: 'PA',
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_TEXT
}
function profile(value: unknown): Profile | null {
  if (!record(value)) return null
  const result: Partial<Profile> = {}
  for (const field of fields) {
    const item = value[field]
    if (!text(item) || !item.trim()) return null
    result[field] = item
  }
  const { id, brand, material, filament, profile_name, inherits, path } = result
  if (
    id === undefined ||
    brand === undefined ||
    material === undefined ||
    filament === undefined ||
    profile_name === undefined ||
    inherits === undefined ||
    path === undefined
  )
    return null
  return { id, brand, material, filament, profile_name, inherits, path }
}
function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+]/g, '')
}
function words(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .split(/[^a-z0-9+]+/)
      .filter(Boolean),
  )
}
function materialKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9+]/g, '')
}
function typeScore(candidate: string, material: string): number {
  const key = materialKey(material)
  const want = [key, materialKey(aliases[key] ?? material)]
  const have = materialKey(candidate)
  if (want.includes(have)) return 6
  return have &&
    want.some((w) => w && (w.startsWith(have) || have.startsWith(w)))
    ? 1
    : -1
}
function compareCodePoints(a: string, b: string): number {
  const aa = Array.from(a, (c) => c.codePointAt(0) ?? 0)
  const bb = Array.from(b, (c) => c.codePointAt(0) ?? 0)
  for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
    const diff = (aa[i] ?? 0) - (bb[i] ?? 0)
    if (diff) return diff
  }
  return aa.length - bb.length
}

/** Rank supplied OFD records only. Color and printer suitability are not evaluated by upstream rank_ofd. */
export function rankOfd(input: unknown): OfdRankingResult {
  if (!record(input) || !Array.isArray(input.profiles))
    return { kind: 'refused', reason: 'invalid-input' }
  if (input.profiles.length > MAX_PROFILES)
    return { kind: 'refused', reason: 'limit-exceeded' }
  const vendor = input.vendor ?? ''
  const material = input.material ?? ''
  const name = input.name ?? ''
  const limit = input.limit ?? 5
  if (
    !text(vendor) ||
    !text(material) ||
    !text(name) ||
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    limit > MAX_PROFILES
  )
    return { kind: 'refused', reason: 'invalid-input' }
  const profiles: Profile[] = []
  for (const item of input.profiles) {
    const parsed = profile(item)
    if (!parsed) return { kind: 'refused', reason: 'invalid-input' }
    profiles.push(parsed)
  }
  const want = norm(vendor)
  if (want.length < 3 || !material.trim())
    return { kind: 'success', profiles: [] }
  const wantedWords = new Set([...words(name), ...words(material)])
  const result: OfdRankedProfile[] = []
  for (const p of profiles) {
    const brand = norm(p.brand)
    if (!(
      brand === want ||
      brand.startsWith(want) ||
      (brand.length >= 3 && want.startsWith(brand))
    ))
      continue
    const kind = typeScore(p.material, material)
    if (kind < 0) continue
    let score = kind === 6 ? 50 : 35
    const reasons: OfdReason[] = [
      [kind === 6 ? 'material' : 'variant', p.material],
      ['vendor', p.brand],
    ]
    const brandWords = words(p.brand)
    const materialWords = words(p.material)
    const shared = [...words(p.filament)]
      .filter(
        (w) =>
          !brandWords.has(w) && !materialWords.has(w) && wantedWords.has(w),
      )
      .sort(compareCodePoints)
    score += 4 * shared.length
    for (const word of shared) reasons.push(['word', word])
    result.push({
      name: p.profile_name,
      score,
      reasons,
      source: 'ofd',
      id: p.id,
      path: p.path,
      inherits: p.inherits,
      brand: p.brand,
      material: p.material,
    })
  }
  result.sort(
    (a, b) =>
      b.score - a.score ||
      Array.from(a.name).length - Array.from(b.name).length ||
      compareCodePoints(a.name, b.name),
  )
  return { kind: 'success', profiles: limit ? result.slice(0, limit) : result }
}
