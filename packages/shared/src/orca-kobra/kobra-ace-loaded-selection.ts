// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export interface AcePrintSlot {
  readonly status: number
  readonly box_id: number
  readonly global_index: number
}

export interface AceMaterialProfile {
  readonly vendor?: string
  readonly type?: string
  readonly name?: string
}

export type AceSelection<T> =
  | { kind: 'selected'; slots: T[]; warning: string | null }
  | { kind: 'invalid'; reason: string }

const MAX_ITEMS = 256
const MAX_TEXT = 256

function pythonRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return quote + escaped.replaceAll(quote, `\\${quote}`) + quote
}

/** Selects observations only. A warning identifies the source's auto fallback. */
export function selectLoadedSlotsForPrint<T extends AcePrintSlot>(
  slots: readonly T[],
  mode: string,
  defaultSlot: string | number = 'auto',
): AceSelection<T> {
  if (
    slots.length > MAX_ITEMS ||
    mode.length > MAX_TEXT ||
    (typeof defaultSlot === 'string' && defaultSlot.length > MAX_TEXT) ||
    slots.some(
      (s) =>
        !s ||
        !Number.isSafeInteger(s.status) ||
        !Number.isSafeInteger(s.box_id) ||
        !Number.isSafeInteger(s.global_index),
    )
  ) {
    return { kind: 'invalid', reason: 'invalid or oversized input' }
  }
  const usable = slots.filter(
    (s) =>
      s.status === 5 &&
      (mode === 'ace_hub' ||
        (mode === 'ace_direct' ? s.box_id >= 0 : s.box_id === -1)),
  )
  if (defaultSlot === 'auto')
    return { kind: 'selected', slots: usable, warning: null }
  const text = String(defaultSlot).trim()
  const want =
    typeof defaultSlot === 'number' ? Math.trunc(defaultSlot) : Number(text)
  if (
    (typeof defaultSlot === 'string' && !/^[+-]?\d+$/.test(text)) ||
    !Number.isSafeInteger(want)
  ) {
    return {
      kind: 'selected',
      slots: usable,
      warning: `default slot ${typeof defaultSlot === 'string' ? pythonRepr(defaultSlot) : String(defaultSlot)} is not a slot number, using auto`,
    }
  }
  const chosen = usable.filter((s) => s.global_index === want)
  return chosen.length
    ? { kind: 'selected', slots: chosen, warning: null }
    : {
        kind: 'selected',
        slots: usable,
        warning: `default slot ${want} is empty, falling back to auto`,
      }
}

const aliases: Readonly<Record<string, string>> = {
  PLAPLUS: 'PLA+',
  'PLA PLUS': 'PLA+',
  'SILK PLA': 'PLA SILK',
  PLASILK: 'PLA SILK',
  TPE: 'TPU',
  'PETG PLUS': 'PETG+',
  PA6: 'PA',
  PA12: 'PA',
  PA66: 'PA',
}

function aceMaterialFamily(material: string): string {
  const normalized = material.toUpperCase().trim().replace(/[-_]/g, ' ')
  const value = Object.hasOwn(aliases, normalized)
    ? (aliases[normalized] ?? normalized)
    : normalized
  return (
    ['PETG', 'PLA', 'ABS', 'ASA', 'TPU', 'PVA', 'HIPS', 'PA', 'PC', 'PET'].find(
      (family) => value.startsWith(family),
    ) ?? value
  )
}

export type AceProfileMatch<T> =
  | { kind: 'matched'; profile: T }
  | { kind: 'not-found' }
  | { kind: 'invalid'; reason: string }

/** Matches vendor case-insensitively and ranks variant tokens, keeping first ties. */
export function matchProfileByVendorFamily<T extends AceMaterialProfile>(
  profiles: readonly T[],
  vendor: string,
  family: string,
  variantTokens: readonly string[] = [],
): AceProfileMatch<T> {
  if (
    profiles.length > MAX_ITEMS ||
    variantTokens.length > MAX_ITEMS ||
    [vendor, family, ...variantTokens].some(
      (s) => typeof s !== 'string' || s.length > MAX_TEXT,
    ) ||
    profiles.some(
      (p) =>
        !p ||
        [p.vendor, p.type, p.name].some(
          (s) =>
            s !== undefined && (typeof s !== 'string' || s.length > MAX_TEXT),
        ),
    )
  ) {
    return { kind: 'invalid', reason: 'invalid or oversized input' }
  }
  let best: T | undefined
  let bestScore = -1
  for (const profile of profiles) {
    if (
      (profile.vendor ?? '').toLowerCase() !== vendor.toLowerCase() ||
      aceMaterialFamily(profile.type ?? '') !== family
    )
      continue
    const name = (profile.name ?? '').toLowerCase()
    const words = name.trim() ? name.trim().split(/\s+/) : []
    const score = variantTokens.reduce(
      (sum, token) =>
        sum +
        (words.some((word) => word.startsWith(token))
          ? 2
          : name.includes(token)
            ? 1
            : 0),
      0,
    )
    if (score > bestScore) {
      best = profile
      bestScore = score
    }
  }
  return best
    ? { kind: 'matched', profile: { ...best } }
    : { kind: 'not-found' }
}
