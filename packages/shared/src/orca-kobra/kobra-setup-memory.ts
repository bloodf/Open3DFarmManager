// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

const OPTIONS = [
  'auto_leveling',
  'vibration_compensation',
  'flow_calibration',
  'timelapse',
] as const
export type KobraSetupOption = (typeof OPTIONS)[number]
export type KobraSetupOptions = Partial<Record<KobraSetupOption, boolean>>
export type KobraSetupMemory = Record<string, KobraSetupOptions>
export type KobraMemoryResult =
  | { ok: true; memory: KobraSetupMemory }
  | {
      ok: false
      reason: 'invalid-memory' | 'input-too-large' | 'unordered-printer-key'
    }
export type KobraTrayResult =
  | { ok: true; ids: number[]; filaments: { colour: string; type: string }[] }
  | { ok: false; reason: 'invalid-input' | 'input-too-large' }

const MAX_INPUT = 4096
const MAX_MEMORY = 16

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedEntries<T>(
  value: Readonly<Record<string, T>>,
): [string, T][] | null {
  const entries: [string, T][] = []
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (entries.length === MAX_INPUT) return null
    entries.push([key, value[key] as T])
  }
  return entries
}

// Array-index keys are reordered by JavaScript objects, losing Python dict order.
function unorderedPrinterKey(key: string): boolean {
  const number = Number(key)
  return (
    Number.isInteger(number) &&
    number >= 0 &&
    number < 4294967295 &&
    String(number) === key
  )
}

function isOption(key: string): key is KobraSetupOption {
  return OPTIONS.some((option) => option === key)
}

function pythonBool(value: unknown): boolean {
  if (
    value === null ||
    value === undefined ||
    value === false ||
    value === 0 ||
    value === ''
  )
    return false
  if (Array.isArray(value)) return value.length > 0
  if (record(value)) {
    for (const key in value) if (Object.hasOwn(value, key)) return true
    return false
  }
  return true
}

/** Drops malformed stored values, retaining the last 16 input entries as upstream does. */
export function cleanKobraSetupMemory(value: unknown): KobraMemoryResult {
  if (!record(value)) return { ok: false, reason: 'invalid-memory' }
  const entries = boundedEntries(value)
  if (entries === null) return { ok: false, reason: 'input-too-large' }
  if (entries.some(([key]) => unorderedPrinterKey(key)))
    return { ok: false, reason: 'unordered-printer-key' }
  const memory: KobraSetupMemory = Object.create(null)
  for (const [printer, options] of entries.slice(-MAX_MEMORY)) {
    if (!printer || !record(options)) continue
    const optionEntries = boundedEntries(options)
    if (optionEntries === null) return { ok: false, reason: 'input-too-large' }
    const clean: KobraSetupOptions = {}
    for (const [key, option] of optionEntries) {
      if (isOption(key) && typeof option === 'boolean') clean[key] = option
    }
    memory[Array.from(printer).slice(0, 120).join('')] = clean
  }
  return { ok: true, memory }
}

/** Returns a copy so callers cannot accidentally mutate saved choices. */
export function rememberedKobraSetupFor(
  memory: KobraSetupMemory,
  printer: string,
): KobraSetupOptions {
  return Object.hasOwn(memory, printer) ? { ...memory[printer] } : {}
}

/** Moves this printer to the newest position and discards its previous options. */
export function rememberKobraSetup(
  memory: KobraSetupMemory,
  printer: string,
  options: Record<string, unknown>,
): KobraMemoryResult {
  const entries = boundedEntries(memory)
  const optionEntries = boundedEntries(options)
  if (entries === null || optionEntries === null || printer.length > MAX_INPUT)
    return { ok: false, reason: 'input-too-large' }
  if (
    unorderedPrinterKey(printer) ||
    entries.some(([key]) => unorderedPrinterKey(key))
  )
    return { ok: false, reason: 'unordered-printer-key' }
  const kept = entries.filter(([key]) => key !== printer)
  const choice: KobraSetupOptions = {}
  for (const [key, value] of optionEntries)
    if (isOption(key)) choice[key] = pythonBool(value)
  kept.push([printer, choice])
  const result: KobraSetupMemory = Object.create(null)
  for (const [key, value] of kept.slice(-MAX_MEMORY)) result[key] = { ...value }
  return { ok: true, memory: result }
}

/** Builds a print setup observation, never a command. */
export function kobraTrayList(input: {
  trays: Readonly<Record<number, number>>
  filaments: readonly { index: number; colour: string; type: string }[]
  size: number
}): KobraTrayResult {
  const entries = boundedEntries(input.trays)
  if (
    entries === null ||
    input.filaments.length > MAX_INPUT ||
    input.size > MAX_INPUT
  )
    return { ok: false, reason: 'input-too-large' }
  if (!Number.isSafeInteger(input.size) || input.size < 0)
    return { ok: false, reason: 'invalid-input' }
  let length = input.size
  for (const [key, value] of entries) {
    const index = Number(key)
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      String(index) !== key ||
      !Number.isSafeInteger(value) ||
      value < -1
    )
      return { ok: false, reason: 'invalid-input' }
    if (index >= MAX_INPUT) return { ok: false, reason: 'input-too-large' }
    length = Math.max(length, index + 1)
  }
  const ids = Array.from({ length }, () => -1)
  const filaments = Array.from({ length }, () => ({
    colour: '#FFFFFF',
    type: '',
  }))
  for (const filament of input.filaments) {
    if (
      !Number.isSafeInteger(filament.index) ||
      filament.index < 0 ||
      filament.index >= length ||
      typeof filament.colour !== 'string' ||
      typeof filament.type !== 'string'
    )
      return { ok: false, reason: 'invalid-input' }
    ids[filament.index] = Object.hasOwn(input.trays, filament.index)
      ? (input.trays[filament.index] ?? -1)
      : -1
    filaments[filament.index] = { colour: filament.colour, type: filament.type }
  }
  return { ok: true, ids, filaments }
}
