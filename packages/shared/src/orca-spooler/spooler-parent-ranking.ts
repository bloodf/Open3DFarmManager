// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type ParentReason = readonly [
  (
    | 'material'
    | 'variant'
    | 'vendor'
    | 'generic'
    | 'other_vendor'
    | 'word'
    | 'extra_word'
    | 'printer'
  ),
  string,
]
export type RankedParent = {
  index: number
  name: string
  score: number
  reasons: ParentReason[]
}
export type ParentRanking =
  | {
      kind: 'refused'
      reason:
        | 'malformed'
        | 'unknown-material'
        | 'unsupported-material'
        | 'unknown-printer'
        | 'bounds'
    }
  | {
      kind: 'ranked'
      parents: RankedParent[]
      best: RankedParent | null
      confident: boolean
      ambiguity: 'none' | 'no-match' | 'margin' | 'identity-collision'
    }

type Candidate = {
  name: string
  vendor: string
  type: string
  printers: string[]
}
type Filament = { name: string; material: string; vendor: string }
const aliases: Record<string, string> = {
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
const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9+]/g, '')
// Families and aliases are the material names recognized in upstream filmatch.py.
const knownMaterial = (s: string) =>
  Object.hasOwn(aliases, key(s)) ||
  /(^|[^A-Z0-9])(PLA|ABS|ASA|PETG|PET|PCTG|PA|NYLON|PPA|PC|PE|PP|PVA|HIPS|BVOH|TPU|EVA|PHA|COPE|SBS)(?=$|[^A-Z0-9])/i.test(
    s,
  )
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, '')
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9+]+/)
      .filter(Boolean),
  )
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 4096

/** Rank explicitly supplied presets. Missing material, target, or candidate compatibility is refused. */
export function rankParents(input: unknown): ParentRanking {
  if (
    !isRecord(input) ||
    !isRecord(input.filament) ||
    !Array.isArray(input.parents) ||
    !isText(input.target)
  )
    return { kind: 'refused', reason: 'malformed' }
  if (
    input.parents.length > 1000 ||
    (input.limit !== undefined &&
      (!Number.isSafeInteger(input.limit) ||
        typeof input.limit !== 'number' ||
        input.limit < 0 ||
        input.limit > 1000))
  )
    return { kind: 'refused', reason: 'bounds' }
  if (!input.target.trim())
    return { kind: 'refused', reason: 'unknown-printer' }
  const raw = input.filament
  if (!isText(raw.material) || !key(raw.material))
    return { kind: 'refused', reason: 'unknown-material' }
  if (!knownMaterial(raw.material))
    return { kind: 'refused', reason: 'unsupported-material' }
  if (
    !isText(raw.name) ||
    (raw.vendor !== null &&
      raw.vendor !== undefined &&
      (!isRecord(raw.vendor) || !isText(raw.vendor.name)))
  )
    return { kind: 'refused', reason: 'malformed' }
  const filament: Filament = {
    name: raw.name,
    material: raw.material,
    vendor:
      isRecord(raw.vendor) && isText(raw.vendor.name) ? raw.vendor.name : '',
  }
  const parents: RankedParent[] = []
  for (const [index, value] of input.parents.entries()) {
    if (
      !isRecord(value) ||
      !isText(value.name) ||
      !value.name.trim() ||
      !isText(value.vendor) ||
      !isText(value.type) ||
      !Array.isArray(value.printers) ||
      value.printers.length > 1000 ||
      !value.printers.every(isText)
    )
      return { kind: 'refused', reason: 'malformed' }
    if (!key(value.type)) return { kind: 'refused', reason: 'unknown-material' }
    if (value.printers.some((printer: string) => !printer.trim()))
      return { kind: 'refused', reason: 'unknown-printer' }
    const candidate: Candidate = {
      name: value.name,
      vendor: value.vendor,
      type: value.type,
      printers: value.printers,
    }
    const specific = candidate.printers.includes(input.target)
    if (candidate.printers.length && !specific) continue
    const want = [
      key(filament.material),
      key(aliases[key(filament.material)] ?? filament.material),
    ]
    const have = key(candidate.type)
    let score = want.includes(have)
      ? 6
      : have &&
          want.some((w) => w && (w.startsWith(have) || have.startsWith(w)))
        ? 1
        : -1
    if (score < 0) continue
    const reasons: ParentReason[] = [
      [score === 6 ? 'material' : 'variant', candidate.type],
    ]
    const vendor = norm(filament.vendor),
      theirs = norm(candidate.vendor)
    if (vendor && theirs === vendor) {
      score += 5
      reasons.push(['vendor', candidate.vendor])
    } else if (theirs === 'generic') {
      score += 1
      reasons.push(['generic', ''])
    } else if (theirs) {
      score -= 2
      reasons.push(['other_vendor', candidate.vendor])
    }
    const vendorWords = words(candidate.vendor),
      typeWords = words(candidate.type)
    const extra = [...words(candidate.name.split('@')[0] ?? '')]
      .filter(
        (w) => !vendorWords.has(w) && !typeWords.has(w) && w !== 'generic',
      )
      .sort()
    const named = new Set([
      ...words(filament.name),
      ...words(filament.material),
    ])
    for (const word of extra) {
      const match = named.has(word)
      score += match ? 2 : -3
      reasons.push([match ? 'word' : 'extra_word', word])
    }
    if (specific) {
      score += 3
      reasons.push(['printer', ''])
    }
    parents.push({ index, name: candidate.name, score, reasons })
  }
  parents.sort(
    (a, b) =>
      b.score - a.score ||
      Array.from(a.name).length - Array.from(b.name).length ||
      a.index - b.index,
  )
  const best = parents[0] ?? null
  const collision =
    best !== null &&
    input.parents.filter((v) => isRecord(v) && v.name === best.name).length > 1
  const ambiguity = !best
    ? 'no-match'
    : collision
      ? 'identity-collision'
      : parents.length > 1 && best.score - parents[1]!.score < 3
        ? 'margin'
        : 'none'
  const limit =
    typeof input.limit === 'number' && input.limit > 0
      ? input.limit
      : parents.length
  return {
    kind: 'ranked',
    parents: parents.slice(0, limit),
    best,
    confident: ambiguity === 'none',
    ambiguity,
  }
}
