// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Source: plugin/spooler/filament_profiles.py (_safe_name, _root_printer,
// target_printers, user_filament_compat), plugin/spooler/moonraker.py (moon_base)
// and plugin/spooler/plate_check.py (split_list).
//
// Boundary: the source reads OrcaSlicer's live preset bundle. This port accepts an
// explicit, bounded snapshot of those preset observations instead and performs no
// host discovery, disk reads, network access or writes. Unlike the source, an
// unresolvable printer root or unreadable collection is a typed refusal, never a
// silently skipped printer or an empty compatibility map.

/** One printer preset as OrcaSlicer reports it; config values are serialized text. */
export type PrinterPresetSnapshot = {
  readonly name: string
  readonly isSystem: boolean
  readonly isUser: boolean
  readonly isVisible: boolean
  readonly config: {
    readonly inherits?: string | null
    readonly print_host?: string | null
    readonly printer_model?: string | null
    readonly nozzle_diameter?: string | null
  }
}

/** One filament preset; `isCompatible` absent means the source default (true). */
export type FilamentPresetSnapshot = {
  readonly name: string
  readonly isUser: boolean
  readonly isCompatible?: boolean
  readonly config: {
    readonly compatible_printers?: string | null
    readonly compatible_printers_condition?: string | null
  }
}

export type PrinterTarget = {
  /** Root system preset name: the target's identity. */
  readonly target: string
  readonly hosts: readonly string[]
  /** Per host, the first user preset name that holds it. */
  readonly names: Readonly<Record<string, string>>
  readonly model: string
  readonly nozzle: string
  readonly label: string
}

export type UserFilamentCompatibility = {
  readonly now: boolean
  readonly printers: readonly string[]
  readonly cond: string
}

export type ProfileCompatibilityRefusalReason =
  | 'invalid-snapshot'
  | 'input-too-large'
  | 'duplicate-name'
  | 'unknown-preset'
  | 'missing-root'
  | 'inheritance-cycle'
  | 'inheritance-too-deep'

export type ProfileCompatibilityRefusal = {
  readonly kind: 'refused'
  readonly reason: ProfileCompatibilityRefusalReason
  /** The preset name the refusal is about, when one applies. */
  readonly preset: string | null
}

export type ProfileCompatibilityResult<T> =
  { readonly kind: 'ok'; readonly value: T } | ProfileCompatibilityRefusal

export const PROFILE_COMPATIBILITY_LIMITS = {
  presets: 4096,
  nameLength: 256,
  configLength: 4096,
  inheritanceDepth: 64,
} as const

const FALLBACK_LABEL = 'Printer' // source identity token, reused in preset names
const NAME_MAX = 60

// Python's str.isspace() / re `\s` set; JavaScript's `\s` and trim() differ (\x1c-\x1f, \x85, ﻿).
const PY_SPACE =
  '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'gu')
const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`, 'gu')

function pyStrip(text: string): string {
  return text.replace(PY_STRIP, '')
}

function stripChars(text: string, chars: string): string {
  let start = 0
  let end = text.length
  while (start < end && chars.includes(text[start] as string)) start++
  while (end > start && chars.includes(text[end - 1] as string)) end--
  return text.slice(start, end)
}

type Refusal = ProfileCompatibilityRefusal
const refuse = (
  reason: ProfileCompatibilityRefusalReason,
  preset: string | null = null,
): Refusal => ({ kind: 'refused', reason, preset })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Checked<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }

function checkName(value: unknown): Checked<string> {
  if (typeof value !== 'string' || value.length === 0)
    return { ok: false, refusal: refuse('invalid-snapshot') }
  if (value.length > PROFILE_COMPATIBILITY_LIMITS.nameLength)
    return { ok: false, refusal: refuse('input-too-large') }
  return { ok: true, value }
}

function checkText(value: unknown): Checked<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (typeof value !== 'string')
    return { ok: false, refusal: refuse('invalid-snapshot') }
  if (value.length > PROFILE_COMPATIBILITY_LIMITS.configLength)
    return { ok: false, refusal: refuse('input-too-large') }
  return { ok: true, value }
}

function checkConfig<K extends string>(
  value: unknown,
  keys: readonly K[],
): Checked<Record<K, string | null>> {
  if (!isRecord(value))
    return { ok: false, refusal: refuse('invalid-snapshot') }
  const out = {} as Record<K, string | null>
  for (const key of keys) {
    const text = checkText(Object.hasOwn(value, key) ? value[key] : undefined)
    if (!text.ok) return text
    out[key] = text.value
  }
  return { ok: true, value: out }
}

function checkList<T>(
  value: unknown,
  item: (entry: unknown) => Checked<T & { name: string }>,
): Checked<ReadonlyMap<string, T & { name: string }>> {
  if (!Array.isArray(value))
    return { ok: false, refusal: refuse('invalid-snapshot') }
  if (value.length > PROFILE_COMPATIBILITY_LIMITS.presets)
    return { ok: false, refusal: refuse('input-too-large') }
  const index = new Map<string, T & { name: string }>()
  for (const entry of value) {
    const checked = item(entry)
    if (!checked.ok) return checked
    if (index.has(checked.value.name))
      return {
        ok: false,
        refusal: refuse('duplicate-name', checked.value.name),
      }
    index.set(checked.value.name, checked.value)
  }
  return { ok: true, value: index }
}

type Printer = {
  name: string
  isSystem: boolean
  isUser: boolean
  isVisible: boolean
  config: Record<
    'inherits' | 'print_host' | 'printer_model' | 'nozzle_diameter',
    string | null
  >
}

function checkPrinter(value: unknown): Checked<Printer> {
  if (!isRecord(value))
    return { ok: false, refusal: refuse('invalid-snapshot') }
  const name = checkName(value.name)
  if (!name.ok) return name
  const { isSystem, isUser, isVisible } = value
  if (
    typeof isSystem !== 'boolean' ||
    typeof isUser !== 'boolean' ||
    typeof isVisible !== 'boolean'
  )
    return { ok: false, refusal: refuse('invalid-snapshot', name.value) }
  const config = checkConfig(value.config, [
    'inherits',
    'print_host',
    'printer_model',
    'nozzle_diameter',
  ])
  if (!config.ok)
    return { ok: false, refusal: { ...config.refusal, preset: name.value } }
  return {
    ok: true,
    value: {
      name: name.value,
      isSystem,
      isUser,
      isVisible,
      config: config.value,
    },
  }
}

type Filament = {
  name: string
  isUser: boolean
  isCompatible: boolean
  config: Record<
    'compatible_printers' | 'compatible_printers_condition',
    string | null
  >
}

function checkFilament(value: unknown): Checked<Filament> {
  if (!isRecord(value))
    return { ok: false, refusal: refuse('invalid-snapshot') }
  const name = checkName(value.name)
  if (!name.ok) return name
  const { isUser } = value
  const isCompatible =
    value.isCompatible === undefined ? true : value.isCompatible
  if (typeof isUser !== 'boolean' || typeof isCompatible !== 'boolean')
    return { ok: false, refusal: refuse('invalid-snapshot', name.value) }
  const config = checkConfig(value.config, [
    'compatible_printers',
    'compatible_printers_condition',
  ])
  if (!config.ok)
    return { ok: false, refusal: { ...config.refusal, preset: name.value } }
  return {
    ok: true,
    value: { name: name.value, isUser, isCompatible, config: config.value },
  }
}

/** _root_printer: follow `inherits` from a supplied preset to its system root. */
function resolveRoot(
  printers: ReadonlyMap<string, Printer>,
  presetName: string,
): ProfileCompatibilityResult<Printer> {
  const seen = new Set<string>()
  let name = presetName
  for (
    let depth = 0;
    depth < PROFILE_COMPATIBILITY_LIMITS.inheritanceDepth;
    depth++
  ) {
    const preset = printers.get(name)
    if (!preset)
      return refuse(depth === 0 ? 'unknown-preset' : 'missing-root', name)
    if (preset.isSystem) return { kind: 'ok', value: preset }
    if (seen.has(name)) return refuse('inheritance-cycle', name)
    seen.add(name)
    const parent = pyStrip(preset.config.inherits ?? '')
    if (!parent) return refuse('missing-root', name)
    name = parent
  }
  return refuse('inheritance-too-deep', presetName)
}

/** moon_base: http://host[:port] from a print_host value, or '' when unusable. Syntax only. */
function moonBase(value: string | null): string {
  let text = pyStrip(value ?? '')
  if (!text) return ''
  if (!text.includes('://')) text = `http://${text}`
  // urllib.parse.urlsplit drops leading C0/space and any tab, CR or LF before parsing.
  text = text.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '')
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(text)
  if (!match) return ''
  const scheme = (match[1] as string).toLowerCase()
  const netloc = match[2] as string
  if (
    (scheme !== 'http' && scheme !== 'https') ||
    !/^[A-Za-z0-9.-]+(?::\p{Nd}{1,5})?$/u.test(netloc)
  )
    return ''
  return `${scheme}://${netloc}`
}

/** filament_profiles._safe_name. */
function safeName(text: string): string {
  let name = text.normalize('NFC').replace(/[\x00-\x1f​\\/:*?"<>|;@]/g, ' ')
  name = stripChars(name.replace(PY_SPACE_RUN, ' '), ' .')
  name = stripChars(Array.from(name).slice(0, NAME_MAX).join(''), ' .')
  if (/^(?:CON|PRN|AUX|NUL|COM\p{Nd}|LPT\p{Nd})(?:\..*)?$/iu.test(name))
    name = `_${name}`
  return name.replace(/secret|cert|conf/giu, (word) => {
    const [first = '', ...rest] = Array.from(word)
    return `${first}​${rest.join('')}`
  })
}

/** plate_check.split_list: a slicer list such as `"a";"b"` or `a;b` into its items. */
function splitList(text: string): string[] {
  if (text.includes('"'))
    return [...text.matchAll(/"([^"]*)"|([^;]+)/g)].map(
      (m) => m[1] || pyStrip(m[2] ?? ''),
    )
  return text.split(';').map(pyStrip)
}

function parsePrinters(value: unknown): Checked<ReadonlyMap<string, Printer>> {
  return checkList(value, checkPrinter)
}

/** The system printer preset `presetName` comes from, resolved within the supplied snapshot only. */
export function rootPrinter(input: {
  readonly printers: readonly PrinterPresetSnapshot[]
  readonly presetName: string
}): ProfileCompatibilityResult<string> {
  if (!isRecord(input)) return refuse('invalid-snapshot')
  const printers = parsePrinters(input.printers)
  if (!printers.ok) return printers.refusal
  const name = checkName(input.presetName)
  if (!name.ok) return name.refusal
  const root = resolveRoot(printers.value, name.value)
  return root.kind === 'ok' ? { kind: 'ok', value: root.value.name } : root
}

type MutableTarget = {
  target: string
  hosts: string[]
  names: Record<string, string>
  model: string
  nozzle: string
}

/**
 * target_printers: the system roots behind every visible printer preset with a usable host
 * address (input order), then behind the selected preset, each with its hosts, per-host user
 * preset name, model, first nozzle diameter and a label disambiguated by nozzle when models clash.
 * `selectedPreset: null` means no selected printer was supplied.
 */
export function targetPrinters(input: {
  readonly printers: readonly PrinterPresetSnapshot[]
  readonly selectedPreset: string | null
}): ProfileCompatibilityResult<readonly PrinterTarget[]> {
  if (!isRecord(input)) return refuse('invalid-snapshot')
  const parsed = parsePrinters(input.printers)
  if (!parsed.ok) return parsed.refusal
  const printers = parsed.value
  const candidates: { preset: string; host: string }[] = []
  for (const preset of printers.values()) {
    const host = moonBase(preset.config.print_host)
    if (host && preset.isVisible) candidates.push({ preset: preset.name, host })
  }
  if (input.selectedPreset !== null) {
    const selected = checkName(input.selectedPreset)
    if (!selected.ok) return selected.refusal
    candidates.push({ preset: selected.value, host: '' })
  }
  const found = new Map<string, MutableTarget>()
  for (const { preset, host } of candidates) {
    const root = resolveRoot(printers, preset)
    if (root.kind === 'refused') return root
    const { name, config } = root.value
    let entry = found.get(name)
    if (!entry) {
      entry = {
        target: name,
        hosts: [],
        names: Object.create(null) as Record<string, string>,
        model: pyStrip(config.printer_model ?? ''),
        nozzle: pyStrip((config.nozzle_diameter ?? '').split(/[,;]/)[0] ?? ''),
      }
      found.set(name, entry)
    }
    if (host && !entry.hosts.includes(host)) entry.hosts.push(host)
    if (
      host &&
      printers.get(preset)?.isUser &&
      !Object.hasOwn(entry.names, host)
    )
      entry.names[host] = pyStrip(preset.replace(/[\x00-\x1f]/g, ' '))
  }
  const entries = [...found.values()]
  return {
    kind: 'ok',
    value: entries.map((entry) => {
      const model = entry.model || entry.target
      const clash =
        entries.filter((other) => other.model === entry.model).length > 1 &&
        entry.nozzle
      const label =
        safeName(clash ? `${model} ${entry.nozzle}` : model) || FALLBACK_LABEL
      return {
        ...entry,
        hosts: [...entry.hosts],
        names: { ...entry.names },
        label,
      }
    }),
  }
}

/**
 * user_filament_compat: for each user filament preset (not `_local/`), its supplied
 * current-printer compatibility, compatible printer list and trimmed condition. Conditions are
 * returned as text, never evaluated.
 */
export function userFilamentCompat(input: {
  readonly filaments: readonly FilamentPresetSnapshot[]
}): ProfileCompatibilityResult<
  Readonly<Record<string, UserFilamentCompatibility>>
> {
  if (!isRecord(input)) return refuse('invalid-snapshot')
  const parsed = checkList(input.filaments, checkFilament)
  if (!parsed.ok) return parsed.refusal
  const out: Record<string, UserFilamentCompatibility> = Object.create(null)
  for (const preset of parsed.value.values()) {
    if (!preset.isUser || preset.name.startsWith('_local/')) continue
    out[preset.name] = {
      now: preset.isCompatible,
      printers: splitList(preset.config.compatible_printers ?? '').filter(
        Boolean,
      ),
      cond: pyStrip(preset.config.compatible_printers_condition ?? ''),
    }
  }
  return { kind: 'ok', value: { ...out } }
}
