// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Sources: src/kobracontrol/printsetup.py and src/kobracontrol/ace.py

export type KobraColour = string | readonly number[] | null
export interface KobraFilament {
  readonly index: number
  readonly type: string
  readonly colour: KobraColour
}
export interface KobraSlot {
  readonly status: number
  readonly box_id: number
  readonly box_pos: number
  readonly index: number
  readonly type: string
  readonly color: KobraColour
}
export type KobraMode = 'ace_hub' | 'ace_direct' | 'external'
export type KobraMatchResult =
  | {
      readonly kind: 'matched'
      readonly trays: Readonly<Record<number, number>>
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'invalid-input' | 'too-many-items'
    }

function parseHex(value: unknown): number[] | null {
  if (typeof value !== 'string' || value.length > 1024) return null
  const text = value.trim().replace(/^#+/, '')
  if (!/^(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(text)) return null
  return [0, 2, 4].map((i) => Number.parseInt(text.slice(i, i + 2), 16))
}

export function hex6(value: unknown): string {
  const rgb = parseHex(value)
  return rgb
    ? `#${rgb.map((n) => n.toString(16).padStart(2, '0').toUpperCase()).join('')}`
    : ''
}

export function colourDistance(a: KobraColour, b: KobraColour): number {
  if (!validColour(a) || !validColour(b)) return Number.NaN
  function rgb(value: KobraColour): readonly number[] {
    if (Array.isArray(value) && value.length >= 3)
      return value.slice(0, 3).map(Number)
    return parseHex(value) ?? [255, 255, 255]
  }
  const x = rgb(a)
  const y = rgb(b)
  return (
    Math.sqrt(
      ((x[0] ?? 0) - (y[0] ?? 0)) ** 2 +
        ((x[1] ?? 0) - (y[1] ?? 0)) ** 2 +
        ((x[2] ?? 0) - (y[2] ?? 0)) ** 2,
    ) / Math.sqrt(3 * 255 ** 2)
  )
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
function normalize(material: string): string {
  const name = material.toUpperCase().trim().replace(/[-_]/g, ' ')
  return aliases[name] ?? name
}
function family(material: string): string {
  const name = normalize(material)
  return (
    ['PETG', 'PLA', 'ABS', 'ASA', 'TPU', 'PVA', 'HIPS', 'PA', 'PC', 'PET'].find(
      (prefix) => name.startsWith(prefix),
    ) ?? name
  )
}
function usable(slot: KobraSlot, mode: KobraMode): boolean {
  return (
    slot.status === 5 &&
    (mode === 'ace_hub' ||
      (mode === 'ace_direct' ? slot.box_id >= 0 : slot.box_id === -1))
  )
}
function trayId(slot: KobraSlot): number {
  return slot.box_pos * 4 + slot.index
}
function cost(filament: KobraFilament, slot: KobraSlot): number {
  return (
    colourDistance(filament.colour, slot.color) +
    (normalize(filament.type) === normalize(slot.type)
      ? 0
      : family(filament.type) === family(slot.type)
        ? 10
        : 100)
  )
}
function validColour(value: KobraColour): boolean {
  if (typeof value === 'string') return value.length <= 1024
  if (value === null) return true
  return (
    Array.isArray(value) &&
    value.length <= 1024 &&
    (value.length < 3 ||
      value
        .slice(0, 3)
        .every(
          (component) =>
            Number.isFinite(component) && Math.abs(component) <= 1e150,
        ))
  )
}
function validate(
  filaments: readonly KobraFilament[],
  slots: readonly KobraSlot[],
  mode: KobraMode,
): KobraMatchResult | null {
  if (filaments.length > 256 || slots.length > 256)
    return { kind: 'refused', reason: 'too-many-items' }
  if (
    !['ace_hub', 'ace_direct', 'external'].includes(mode) ||
    filaments.some(
      (f) =>
        !Number.isSafeInteger(f.index) ||
        f.index < 0 ||
        typeof f.type !== 'string' ||
        f.type.length > 1024 ||
        !validColour(f.colour),
    ) ||
    slots.some(
      (s) =>
        ![s.status, s.box_id, s.box_pos, s.index, trayId(s)].every(
          Number.isSafeInteger,
        ) ||
        typeof s.type !== 'string' ||
        s.type.length > 1024 ||
        !validColour(s.color),
    )
  )
    return { kind: 'refused', reason: 'invalid-input' }
  return null
}
export function autoMatch(
  filaments: readonly KobraFilament[],
  slots: readonly KobraSlot[],
  mode: KobraMode,
): KobraMatchResult {
  const failure = validate(filaments, slots, mode)
  if (failure) return failure
  const available = slots.filter((slot) => usable(slot, mode))
  const trays: Record<number, number> = {}
  if (!available.length) {
    for (const f of filaments) trays[f.index] = -1
    return { kind: 'matched', trays }
  }
  const pairs = filaments.flatMap((f) =>
    available
      .filter((s) => !f.type || !s.type || family(f.type) === family(s.type))
      .map((s) => ({ cost: cost(f, s), index: f.index, tray: trayId(s) })),
  )
  pairs.sort((a, b) => a.cost - b.cost || a.index - b.index || a.tray - b.tray)
  const taken = new Set<number>()
  for (const pair of pairs) {
    if (!(pair.index in trays) && !taken.has(pair.tray)) {
      trays[pair.index] = pair.tray
      taken.add(pair.tray)
    }
  }
  for (const f of filaments) {
    if (!(f.index in trays)) {
      const best = [...available].sort(
        (a, b) => cost(f, a) - cost(f, b) || trayId(a) - trayId(b),
      )[0]
      if (best) trays[f.index] = trayId(best)
    }
  }
  return { kind: 'matched', trays }
}
export function initialTrays(
  orcaTrays: readonly number[],
  filaments: readonly KobraFilament[],
  slots: readonly KobraSlot[],
  mode: KobraMode,
): KobraMatchResult {
  const result = autoMatch(filaments, slots, mode)
  if (result.kind === 'refused') return result
  if (orcaTrays.length > 256)
    return { kind: 'refused', reason: 'too-many-items' }
  if (!orcaTrays.every(Number.isSafeInteger))
    return { kind: 'refused', reason: 'invalid-input' }
  const trays: Record<number, number> = {}
  for (const f of filaments) {
    const tray = orcaTrays[f.index] ?? -1
    const slot = tray >= 0 ? slots.find((s) => trayId(s) === tray) : undefined
    trays[f.index] =
      slot && usable(slot, mode) ? tray : (result.trays[f.index] ?? -1)
  }
  return { kind: 'matched', trays }
}
