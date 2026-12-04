// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export interface ParentPreset {
  name: string
  isSystem: boolean
  isDefault: boolean
  compatiblePrinters?: string | null
  compatiblePrintersCondition?: string | null
  filamentVendor?: string | null
  filamentType?: string | null
}
export interface ParentCandidate {
  name: string
  vendor: string
  type: string
  printers: string[]
  printerFacts: 'listed' | 'unspecified'
  materialFacts: 'known' | 'unknown'
}
export type ParentResult =
  | {
      kind: 'ok'
      candidates: ParentCandidate[]
      bases: { name: string; type: string }[]
    }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit-exceeded' }

const MAX_PRESETS = 10000
const MAX_TEXT = 4096

function splitList(value: string | null | undefined): string[] {
  const text = value ?? ''
  if (!text.includes('"')) return text.split(';').map((item) => item.trim())
  return Array.from(
    text.matchAll(/"([^"]*)"|([^;]+)/g),
    (match) => match[1] || (match[2] ?? '').trim(),
  )
}
function validText(value: unknown): value is string | null | undefined {
  return (
    value == null || (typeof value === 'string' && value.length <= MAX_TEXT)
  )
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function validPreset(value: unknown): value is ParentPreset {
  if (!isRecord(value)) return false
  const p = value
  return (
    typeof p.name === 'string' &&
    p.name.length > 0 &&
    p.name.length <= MAX_TEXT &&
    typeof p.isSystem === 'boolean' &&
    typeof p.isDefault === 'boolean' &&
    validText(p.compatiblePrinters) &&
    validText(p.compatiblePrintersCondition) &&
    validText(p.filamentVendor) &&
    validText(p.filamentType)
  )
}
function parentOk(name: string): boolean {
  const low = name.toLowerCase()
  return !(
    low.startsWith('fdm_') ||
    low.includes('@base') ||
    low.endsWith(' base') ||
    low.includes('template')
  )
}

/** Filters only the caller-supplied presets. Missing facts remain explicit. */
export function selectProfileParents(input: unknown): ParentResult {
  if (!Array.isArray(input)) return { kind: 'refused', reason: 'invalid-input' }
  if (input.length > MAX_PRESETS)
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (!input.every(validPreset))
    return { kind: 'refused', reason: 'invalid-input' }
  const candidates: ParentCandidate[] = []
  for (const preset of input) {
    if (!preset.isSystem || preset.isDefault || !parentOk(preset.name)) continue
    const printers = splitList(preset.compatiblePrinters).filter(Boolean)
    if (!printers.length && (preset.compatiblePrintersCondition ?? '').trim())
      continue
    const type = splitList(preset.filamentType)[0] ?? ''
    candidates.push({
      name: preset.name,
      vendor: splitList(preset.filamentVendor)[0] ?? '',
      type,
      printers,
      printerFacts: printers.length ? 'listed' : 'unspecified',
      materialFacts: type ? 'known' : 'unknown',
    })
  }
  const seen = new Map<string, string>()
  for (const candidate of candidates) {
    const base = (candidate.name.split('@')[0] ?? '').trim()
    if (base) seen.set(base, candidate.type)
  }
  const bases = [...seen]
    .sort(([a], [b]) => {
      const left = a.toLowerCase(),
        right = b.toLowerCase()
      return left < right ? -1 : left > right ? 1 : 0
    })
    .map(([name, type]) => ({ name, type }))
  return { kind: 'ok', candidates, bases }
}

/** A listed printer is matched exactly; no list or target means unknown. */
export function parentPrinterCompatibility(
  candidate: unknown,
  target: unknown,
):
  | { kind: 'ok'; compatibility: 'compatible' | 'incompatible' | 'unknown' }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit-exceeded' } {
  if (typeof target === 'string' && target.length > MAX_TEXT)
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (target !== null && typeof target !== 'string')
    return { kind: 'refused', reason: 'invalid-input' }
  if (!isRecord(candidate)) return { kind: 'refused', reason: 'invalid-input' }
  const c = candidate
  if (Array.isArray(c.printers) && c.printers.length > MAX_TEXT)
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (
    typeof c.name !== 'string' ||
    !c.name ||
    c.name.length > MAX_TEXT ||
    typeof c.vendor !== 'string' ||
    c.vendor.length > MAX_TEXT ||
    typeof c.type !== 'string' ||
    c.type.length > MAX_TEXT ||
    !Array.isArray(c.printers) ||
    !c.printers.every(
      (p: unknown) =>
        typeof p === 'string' && p.length > 0 && p.length <= MAX_TEXT,
    ) ||
    c.printerFacts !== (c.printers.length ? 'listed' : 'unspecified') ||
    c.materialFacts !== (c.type ? 'known' : 'unknown')
  )
    return { kind: 'refused', reason: 'invalid-input' }
  return {
    kind: 'ok',
    compatibility:
      !target || !c.printers.length
        ? 'unknown'
        : c.printers.includes(target)
          ? 'compatible'
          : 'incompatible',
  }
}
