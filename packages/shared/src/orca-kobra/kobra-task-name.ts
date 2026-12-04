// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export const KOBRA_SETUP_MAX_ITEMS = 256
export const KOBRA_SETUP_MAX_TEXT = 4096

export type KobraSetupFilament = { index: number; type: string }
export type KobraSetupSlot = {
  boxId: number
  boxPosition: number
  index: number
  status: number
  type: string
}
export type KobraSetupOption = { key: string; on: boolean; lock: string | null }
export type KobraSetupInput = {
  answer: unknown
  filaments: readonly KobraSetupFilament[]
  slots: readonly KobraSetupSlot[]
  mode: string
  trays: Readonly<Record<string, number>>
  options: readonly KobraSetupOption[]
  autoFeed: boolean | null
}
export type KobraSetupResult =
  | { kind: 'cancelled' }
  | {
      kind: 'refused'
      reason:
        'invalid-input' | 'no-usable-slot' | 'material' | 'warnings-unconfirmed'
      filament?: number
    }
  | {
      kind: 'plan'
      trays: Record<string, number>
      task: Record<string, boolean>
      autoFeed: boolean | null
      name: string | null
      remember: boolean | null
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
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const normalized = (value: string): string => {
  const name = value.toUpperCase().trim().replace(/[-_]/g, ' ')
  return aliases[name] ?? name
}
const family = (value: string): string => {
  const name = normalized(value)
  return families.find((item) => name.startsWith(item)) ?? name
}
const integer = (value: unknown): value is number => Number.isSafeInteger(value)
const truthy = (value: unknown): boolean | null => {
  if (Array.isArray(value)) return value.length > 0
  if (record(value)) {
    let visited = 0
    for (const key in value) {
      if (++visited > KOBRA_SETUP_MAX_ITEMS) return null
      if (Object.hasOwn(value, key)) return true
    }
    return false
  }
  return Boolean(value)
}

const boundedEntries = (
  value: Record<string, unknown>,
): [string, unknown][] | null => {
  const entries: [string, unknown][] = []
  let visited = 0
  for (const key in value) {
    if (++visited > KOBRA_SETUP_MAX_ITEMS) return null
    if (!Object.hasOwn(value, key)) continue
    if (
      entries.length === KOBRA_SETUP_MAX_ITEMS ||
      key.length > KOBRA_SETUP_MAX_TEXT
    )
      return null
    entries.push([key, value[key]])
  }
  return entries
}

/** Derive the printable source name, or return the unchanged fallback when blank. */
export function kobraTaskName(text: string | null, fallback: string): string {
  if (
    (text !== null && text.length > KOBRA_SETUP_MAX_TEXT) ||
    fallback.length > KOBRA_SETUP_MAX_TEXT
  )
    throw new RangeError('Text exceeds setup limit')
  if (text === null) return fallback
  const printable = Array.from(text)
    .filter(
      (character) => character === ' ' || !/[\p{C}\p{Z}]/u.test(character),
    )
    .join('')
  return (
    Array.from(printable.trim().split(/\s+/u).join(' '))
      .slice(0, 120)
      .join('') || fallback
  )
}

/** Validate an explicit dialog answer and return a plan, without sending commands. */
export function readKobraSetupAnswer(input: KobraSetupInput): KobraSetupResult {
  const { answer, filaments, slots, mode, trays, options, autoFeed } = input
  if (!record(answer)) return { kind: 'cancelled' }
  const cancelled = truthy(answer.cancelled)
  if (cancelled === null) return { kind: 'refused', reason: 'invalid-input' }
  if (cancelled) return { kind: 'cancelled' }
  const entries = boundedEntries(trays)
  const pickedEntries = record(answer.trays) ? boundedEntries(answer.trays) : []
  const optionEntries = record(answer.options)
    ? boundedEntries(answer.options)
    : []
  if (!entries || !pickedEntries || !optionEntries)
    return { kind: 'refused', reason: 'invalid-input' }
  if (
    filaments.length > KOBRA_SETUP_MAX_ITEMS ||
    slots.length > KOBRA_SETUP_MAX_ITEMS ||
    options.length > KOBRA_SETUP_MAX_ITEMS ||
    entries.length > KOBRA_SETUP_MAX_ITEMS ||
    mode.length > KOBRA_SETUP_MAX_TEXT ||
    filaments.some(
      (f) =>
        !integer(f.index) ||
        f.index < 0 ||
        typeof f.type !== 'string' ||
        f.type.length > KOBRA_SETUP_MAX_TEXT,
    ) ||
    slots.some(
      (s) =>
        !integer(s.boxId) ||
        !integer(s.boxPosition) ||
        !integer(s.index) ||
        !integer(s.status) ||
        typeof s.type !== 'string' ||
        s.type.length > KOBRA_SETUP_MAX_TEXT,
    ) ||
    options.some(
      (o) =>
        typeof o.key !== 'string' ||
        o.key.length > KOBRA_SETUP_MAX_TEXT ||
        typeof o.on !== 'boolean' ||
        (o.lock !== null &&
          (typeof o.lock !== 'string' || o.lock.length > KOBRA_SETUP_MAX_TEXT)),
    ) ||
    entries.some(
      ([key, value]) => !/^\d{1,15}$/.test(key) || !integer(value),
    ) ||
    (typeof answer.name === 'string' &&
      answer.name.length > KOBRA_SETUP_MAX_TEXT) ||
    (Array.isArray(answer.acknowledged) &&
      (answer.acknowledged.length > KOBRA_SETUP_MAX_ITEMS ||
        answer.acknowledged.some(
          (item: unknown) =>
            typeof item === 'string' && item.length > KOBRA_SETUP_MAX_TEXT,
        )))
  )
    return { kind: 'refused', reason: 'invalid-input' }
  const chosen: Record<string, number> = {}
  for (const [key, value] of entries) {
    if (!integer(value)) return { kind: 'refused', reason: 'invalid-input' }
    chosen[key] = value
  }
  for (const [key, value] of pickedEntries) {
    if (
      /^\d{1,15}$/.test(key) &&
      Object.hasOwn(chosen, String(Number(key))) &&
      integer(value)
    )
      chosen[String(Number(key))] = value
  }
  const warnings: string[] = []
  for (const filament of filaments) {
    const tray = chosen[String(filament.index)] ?? -1
    const slot =
      tray >= 0
        ? slots.find((item) => item.boxPosition * 4 + item.index === tray)
        : undefined
    if (
      tray < 0 ||
      !slot ||
      slot.status !== 5 ||
      (mode === 'ace_direct'
        ? slot.boxId < 0
        : mode !== 'ace_hub' && slot.boxId !== -1)
    )
      return {
        kind: 'refused',
        reason: 'no-usable-slot',
        filament: filament.index,
      }
    if (
      filament.type &&
      slot.type &&
      family(filament.type) !== family(slot.type)
    )
      return { kind: 'refused', reason: 'material', filament: filament.index }
    if (
      filament.type &&
      slot.type &&
      normalized(filament.type) !== normalized(slot.type)
    )
      warnings.push(`variant:${filament.index}:${tray}`)
  }
  if (warnings.length) {
    if (
      !Array.isArray(answer.acknowledged) ||
      answer.acknowledged.some((item: unknown) => typeof item !== 'string') ||
      [...answer.acknowledged].sort().join('\0') !== warnings.sort().join('\0')
    )
      return { kind: 'refused', reason: 'warnings-unconfirmed' }
  }
  const wanted = record(answer.options) ? answer.options : {}
  const task: Record<string, boolean> = {}
  for (const option of options) {
    const value = option.lock
      ? false
      : truthy(
          Object.hasOwn(wanted, option.key) ? wanted[option.key] : option.on,
        )
    if (value === null) return { kind: 'refused', reason: 'invalid-input' }
    Object.defineProperty(task, option.key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  const feed =
    autoFeed === null
      ? null
      : truthy(Object.hasOwn(answer, 'auto_feed') ? answer.auto_feed : autoFeed)
  if (autoFeed !== null && feed === null)
    return { kind: 'refused', reason: 'invalid-input' }
  return {
    kind: 'plan',
    trays: chosen,
    task,
    autoFeed: feed,
    name: typeof answer.name === 'string' ? answer.name : null,
    remember: typeof answer.remember === 'boolean' ? answer.remember : null,
  }
}
