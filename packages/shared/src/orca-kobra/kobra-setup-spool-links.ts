// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

/** Pure observations for print setup. These functions never issue printer commands. */
export type SetupResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'invalid-input' | 'limit-exceeded' }
export interface Spool {
  id: string | number
  vendor?: string | null
  name?: string | null
  material?: string | null
  remaining?: number | null
  initial?: number | null
}
export interface Binding {
  globalIndex: number
  spoolId: string | number
}
export interface SpoolLink {
  name: string
  fraction: number | null
}
export interface SetupSlot {
  global_index: number
  box_id: number
  box_pos: number
  index: number
  type: string
  color: readonly number[]
  usable?: boolean
  percent?: number | null
}
export interface PageSlot {
  tray: number
  global_index: number
  box_id: number
  index: number
  type: string
  family: string
  material: string
  colour: string
  usable: boolean
  spool: string
  fraction: number | null
}
const isArray = (value: unknown): boolean => Array.isArray(value)
const MAX_ITEMS = 4096
const MAX_TEXT = 1024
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
const families = [
  'PETG',
  'PLA',
  'ABS',
  'ASA',
  'TPU',
  'PVA',
  'HIPS',
  'PA',
  'PC',
  'PET',
]
const validId = (id: unknown): id is string | number =>
  (typeof id === 'string' && id.length <= MAX_TEXT) ||
  (typeof id === 'number' && Number.isFinite(id))
const validIndex = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const validText = (s: unknown) =>
  s == null || (typeof s === 'string' && s.length <= MAX_TEXT)
const fraction = (part: unknown, whole: unknown): number | null =>
  typeof part === 'number' &&
  Number.isFinite(part) &&
  typeof whole === 'number' &&
  Number.isFinite(whole) &&
  whole > 0
    ? Math.max(0, Math.min(1, part / whole))
    : null
const normalize = (s: string) => {
  const value = s.toUpperCase().trim().replace(/[-_]/g, ' ')
  return aliases[value] ?? value
}

/** Later duplicate spool IDs and bindings replace earlier ones, as in the source. */
export function spoolLinks(
  spools: readonly Spool[],
  bindings: readonly Binding[],
): SetupResult<Record<string, SpoolLink>> {
  if (!Array.isArray(spools) || !Array.isArray(bindings))
    return { ok: false, reason: 'invalid-input' }
  if (spools.length > MAX_ITEMS || bindings.length > MAX_ITEMS)
    return { ok: false, reason: 'limit-exceeded' }
  const byId = new Map<string | number, Spool>()
  for (const s of spools) {
    if (
      !s ||
      !validId(s.id) ||
      !validText(s.vendor) ||
      !validText(s.name) ||
      !validText(s.material)
    )
      return { ok: false, reason: 'invalid-input' }
    byId.set(s.id, s)
  }
  const out: Record<string, SpoolLink> = {}
  for (const binding of bindings) {
    if (
      !binding ||
      !validIndex(binding.globalIndex) ||
      !validId(binding.spoolId)
    )
      return { ok: false, reason: 'invalid-input' }
    const s = byId.get(binding.spoolId)
    if (s)
      out[String(binding.globalIndex)] = {
        name:
          [s.vendor, s.name].filter(Boolean).join(' ') ||
          s.material ||
          'Spoolman',
        fraction: fraction(s.remaining, s.initial),
      }
    else delete out[String(binding.globalIndex)]
  }
  return { ok: true, value: out }
}

/** Linked spool fraction takes precedence over the ACE percentage. */
export function pageSlots(
  slots: readonly SetupSlot[],
  links: Readonly<Record<string, SpoolLink>>,
): SetupResult<PageSlot[]> {
  if (
    !isArray(slots) ||
    !links ||
    typeof links !== 'object' ||
    Array.isArray(links)
  )
    return { ok: false, reason: 'invalid-input' }
  if (slots.length > MAX_ITEMS || Object.keys(links).length > MAX_ITEMS)
    return { ok: false, reason: 'limit-exceeded' }
  const out: PageSlot[] = []
  for (const s of slots) {
    if (
      !s ||
      !validIndex(s.global_index) ||
      !Number.isSafeInteger(s.box_id) ||
      !validIndex(s.box_pos) ||
      !validIndex(s.index) ||
      typeof s.type !== 'string' ||
      s.type.length > MAX_TEXT ||
      !Array.isArray(s.color) ||
      s.color.length < 3 ||
      s.color
        .slice(0, 3)
        .some((c) => !Number.isInteger(c) || c < 0 || c > 255) ||
      (s.usable !== undefined && typeof s.usable !== 'boolean')
    )
      return { ok: false, reason: 'invalid-input' }
    const tray = s.box_pos * 4 + s.index
    if (!Number.isSafeInteger(tray))
      return { ok: false, reason: 'invalid-input' }
    const link = links[String(s.global_index)]
    if (
      link &&
      (typeof link.name !== 'string' ||
        link.name.length > MAX_TEXT ||
        (link.fraction !== null &&
          (typeof link.fraction !== 'number' ||
            !Number.isFinite(link.fraction) ||
            link.fraction < 0 ||
            link.fraction > 1)))
    )
      return { ok: false, reason: 'invalid-input' }
    const material = s.type ? normalize(s.type) : ''
    const family = families.find((f) => material.startsWith(f)) ?? material
    const colour = `#${s.color
      .slice(0, 3)
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()}`
    out.push({
      tray,
      global_index: s.global_index,
      box_id: s.box_id,
      index: s.index,
      type: s.type,
      family,
      material,
      colour,
      usable: Boolean(s.usable),
      spool: link?.name ?? '',
      fraction: s.usable ? (link?.fraction ?? fraction(s.percent, 100)) : null,
    })
  }
  return { ok: true, value: out }
}

/** Preserve caller-owned job, filament, tray and option data without interpreting it. */
export function pageData<P, J, F, T, O, A>(input: {
  printer: P
  job: J
  filaments: F
  slots: readonly SetupSlot[]
  links: Readonly<Record<string, SpoolLink>>
  trays: Readonly<Record<string, T>>
  options: O
  auto_feed: A
  remember: boolean
}): SetupResult<{
  printer: P
  job: J
  filaments: F
  slots: PageSlot[]
  trays: Readonly<Record<string, T>>
  options: O
  auto_feed: A
  remember: boolean
}> {
  if (
    !input ||
    !input.trays ||
    typeof input.trays !== 'object' ||
    Array.isArray(input.trays) ||
    typeof input.remember !== 'boolean'
  )
    return { ok: false, reason: 'invalid-input' }
  if (Object.keys(input.trays).length > MAX_ITEMS)
    return { ok: false, reason: 'limit-exceeded' }
  const slots = pageSlots(input.slots, input.links)
  if (!slots.ok) return slots
  return {
    ok: true,
    value: {
      printer: input.printer,
      job: input.job,
      filaments: input.filaments,
      slots: slots.value,
      trays: { ...input.trays },
      options: input.options,
      auto_feed: input.auto_feed,
      remember: input.remember,
    },
  }
}
