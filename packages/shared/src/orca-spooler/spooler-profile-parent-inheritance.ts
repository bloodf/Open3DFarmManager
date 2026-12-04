// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filament_profiles.py
// (flat_preset, parent_configs, spooler_filament_id, FLAT_SKIP, PRESET_TEXT).
//
// Explicit-snapshot adapter: upstream parent_configs reads parent presets from the running OrcaSlicer
// (filaments.find_preset / get_selected_preset / config_value), where OrcaSlicer has already resolved each
// preset's "inherits" chain. This port performs no host, Orca or filesystem lookup. The caller supplies named
// configs as data; a supplied config may name another supplied config in `inherits`, and this adapter resolves
// that chain (ancestor values under descendant values) with bounded depth and typed cycle/missing refusals,
// standing in for the resolution OrcaSlicer does before config_value answers. Spooler's own decisions (which
// candidates are read, cache and selected-preset precedence, null skipping, the flat copy) follow the source.

export type ConfigValue = string | null

/** A named preset config supplied by the caller: its own values and, optionally, the supplied parent it inherits. */
export interface NamedConfig {
  readonly name: string
  readonly inherits?: string
  readonly values: Readonly<Record<string, ConfigValue>>
}

/** A parent candidate as upstream parent_candidates returns it (only the fields parent_configs reads). */
export interface ParentCandidate {
  readonly name: string
  readonly printers: readonly string[]
}

export type ResolvedConfig = Readonly<Record<string, string>>

export interface ParentConfigsInput {
  readonly candidates: readonly ParentCandidate[]
  readonly targets: readonly string[]
  /** Configs already read (name → values). Kept as is, first, like upstream's cache. */
  readonly cache: Readonly<Record<string, ResolvedConfig>>
  /** The saved copy of OrcaSlicer's selected filament preset, if any (upstream get_selected_preset). */
  readonly selected: NamedConfig | null
  /** Every other preset the caller snapshotted (upstream find_preset answers from these). */
  readonly presets: readonly NamedConfig[]
}

export type ChainProblem = 'missing-parent' | 'cycle' | 'depth'

export type InputProblem =
  | 'invalid-input'
  | 'invalid-name'
  | 'invalid-key'
  | 'invalid-value'
  | 'duplicate-name'
  | 'too-many-configs'
  | 'too-many-fields'

export interface ChainRefusal {
  readonly name: string
  readonly reason: ChainProblem
  /** The parent name that was missing or closed the cycle. */
  readonly at: string
  readonly message: string
}

export type ParentConfigsResult =
  | {
      readonly ok: true
      /** Upstream's returned dict(cache): cached entries first, then newly read ones in candidate order. */
      readonly configs: Readonly<Record<string, ResolvedConfig>>
      /** Candidates left out because their supplied chain could not be resolved. */
      readonly skipped: readonly ChainRefusal[]
    }
  | {
      readonly ok: false
      readonly reason: InputProblem
      readonly name: string
      readonly message: string
    }

export const PARENT_INHERITANCE_LIMITS = Object.freeze({
  configs: 512,
  fields: 4096,
  printers: 256,
  depth: 32,
  nameLength: 512,
  keyLength: 128,
  valueLength: 65536,
  keyParts: 3,
})

/** Upstream FLAT_SKIP: parent keys never copied into the flat preset. */
export const FLAT_SKIP: ReadonlySet<string> = new Set([
  'inherits',
  'compatible_printers',
  'compatible_printers_condition',
  'filament_settings_id',
  'filament_id',
  'name',
  'version',
  'from',
  'instantiation',
  'type',
  'setting_id',
  'description',
  'url',
  'is_custom_defined',
  'renamed_from',
  'includes',
])

/** Upstream PRESET_TEXT (with TEXT_KEYS): list settings held as text, never repeated per nozzle. */
export const PRESET_TEXT: ReadonlySet<string> = new Set([
  'compatible_printers',
  'filament_settings_id',
  'default_filament_colour',
  'filament_vendor',
  'filament_notes',
])

export const FILAMENT_ID_PREFIX = 'SPL'

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

const MESSAGES: Readonly<Record<InputProblem | ChainProblem, string>> = {
  'invalid-input': 'Os dados do perfil não estão no formato esperado.',
  'invalid-name': 'Um nome de perfil está vazio ou é longo demais.',
  'invalid-key': 'Uma configuração do perfil tem um nome inválido.',
  'invalid-value':
    'Uma configuração do perfil tem um valor inválido ou longo demais.',
  'duplicate-name': 'Há dois perfis com o mesmo nome.',
  'too-many-configs': 'Há perfis demais para processar de uma vez.',
  'too-many-fields': 'Um perfil tem configurações demais.',
  'missing-parent': 'O perfil herda de um perfil que não foi fornecido.',
  cycle: 'A herança do perfil forma um ciclo.',
  depth: 'A cadeia de herança do perfil é longa demais.',
}

class InputError extends Error {
  constructor(
    readonly reason: InputProblem,
    readonly at: string,
  ) {
    super(reason)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > PARENT_INHERITANCE_LIMITS.nameLength
  )
    throw new InputError('invalid-name', typeof value === 'string' ? value : '')
  return value
}

function checkFields(
  values: unknown,
  owner: string,
  allowNull: boolean,
): Record<string, unknown> {
  if (!isRecord(values)) throw new InputError('invalid-input', owner)
  const keys = Object.keys(values)
  if (keys.length > PARENT_INHERITANCE_LIMITS.fields)
    throw new InputError('too-many-fields', owner)
  for (const key of keys) {
    if (
      key.length > PARENT_INHERITANCE_LIMITS.keyLength ||
      !KEY_PATTERN.test(key)
    )
      throw new InputError('invalid-key', owner)
    const value = values[key]
    if (value === null && allowNull) continue
    if (
      typeof value !== 'string' ||
      value.length > PARENT_INHERITANCE_LIMITS.valueLength
    )
      throw new InputError('invalid-value', owner)
  }
  return values
}

function checkConfig(config: unknown): NamedConfig {
  if (!isRecord(config)) throw new InputError('invalid-input', '')
  const name = checkName(config.name)
  if (config.inherits !== undefined && config.inherits !== '')
    checkName(config.inherits)
  checkFields(config.values, name, true)
  return config as unknown as NamedConfig
}

function refuse(reason: InputProblem, name: string): ParentConfigsResult {
  return { ok: false, reason, name, message: MESSAGES[reason] }
}

/** Resolve a supplied config's inherits chain: ancestors first, each descendant's non-null values over them. */
function resolveChain(
  start: NamedConfig,
  byName: ReadonlyMap<string, NamedConfig>,
): { readonly config: ResolvedConfig } | { readonly refusal: ChainRefusal } {
  const chain: NamedConfig[] = [start]
  const seen = new Set([start.name])
  let current = start
  while (current.inherits) {
    const parentName = current.inherits
    if (seen.has(parentName))
      return {
        refusal: {
          name: start.name,
          reason: 'cycle',
          at: parentName,
          message: MESSAGES.cycle,
        },
      }
    if (chain.length >= PARENT_INHERITANCE_LIMITS.depth)
      return {
        refusal: {
          name: start.name,
          reason: 'depth',
          at: parentName,
          message: MESSAGES.depth,
        },
      }
    const parent = byName.get(parentName)
    if (!parent)
      return {
        refusal: {
          name: start.name,
          reason: 'missing-parent',
          at: parentName,
          message: MESSAGES['missing-parent'],
        },
      }
    seen.add(parentName)
    chain.push(parent)
    current = parent
  }
  const values = new Map<string, string>()
  for (const config of chain.reverse())
    for (const [key, value] of Object.entries(config.values))
      // upstream: values[str(key)] = str(value) for every value that is not None
      if (value !== null) values.set(key, value)
  return { config: Object.fromEntries(values) }
}

/**
 * Upstream parent_configs over supplied snapshots: {parent name: settings} for the candidates usable on
 * these printers, read once per name (cached names are kept untouched). The input is never mutated.
 */
export function parentConfigs(input: ParentConfigsInput): ParentConfigsResult {
  try {
    if (
      !isRecord(input) ||
      !Array.isArray(input.candidates) ||
      !Array.isArray(input.targets) ||
      !Array.isArray(input.presets) ||
      !isRecord(input.cache)
    )
      return refuse('invalid-input', '')
    const L = PARENT_INHERITANCE_LIMITS
    if (
      input.candidates.length > L.configs ||
      input.targets.length > L.printers ||
      input.presets.length > L.configs ||
      Object.keys(input.cache).length > L.configs
    )
      return refuse('too-many-configs', '')
    const targets = new Set(input.targets.map(checkName))
    const cache = new Map<string, ResolvedConfig>()
    for (const [name, values] of Object.entries(input.cache)) {
      checkName(name)
      checkFields(values, name, false)
      cache.set(name, values as ResolvedConfig)
    }
    const byName = new Map<string, NamedConfig>()
    for (const raw of input.presets) {
      const config = checkConfig(raw)
      if (byName.has(config.name))
        throw new InputError('duplicate-name', config.name)
      byName.set(config.name, config)
    }
    const selected =
      input.selected === null ? null : checkConfig(input.selected)
    const candidates = input.candidates.map((candidate) => {
      if (!isRecord(candidate) || !Array.isArray(candidate.printers))
        throw new InputError('invalid-input', '')
      if (candidate.printers.length > L.printers)
        throw new InputError('too-many-configs', String(candidate.name))
      return {
        name: checkName(candidate.name),
        printers: candidate.printers.map(checkName),
      }
    })

    const skipped: ChainRefusal[] = []
    const skippedNames = new Set<string>()
    for (const candidate of candidates) {
      const { name } = candidate
      if (
        cache.has(name) ||
        (candidate.printers.length > 0 &&
          !candidate.printers.some((p) => targets.has(p)))
      )
        continue
      // find_preset() answers the edited copy for the selected preset: upstream reads the saved one then.
      const preset = selected?.name === name ? selected : byName.get(name)
      if (!preset) continue
      // The selected preset's chain resolves against the other supplied presets, never itself.
      const lookup =
        preset === selected
          ? new Map([...byName].filter(([n]) => n !== name))
          : byName
      const resolved = resolveChain(preset, lookup)
      if ('refusal' in resolved) {
        if (!skippedNames.has(name)) skipped.push(resolved.refusal)
        skippedNames.add(name)
        continue
      }
      cache.set(name, resolved.config)
    }
    return { ok: true, configs: Object.fromEntries(cache), skipped }
  } catch (error) {
    if (error instanceof InputError) return refuse(error.reason, error.at)
    throw error
  }
}

// --- flat_preset -----------------------------------------------------------------------------------

export type PresetValue = string | readonly string[]
export type Preset = Readonly<Record<string, PresetValue>>
/** (filament id, printer preset[, spool id]) as upstream's key tuple. */
export type PresetKey = readonly (string | number)[]

export type FlatPresetResult =
  | {
      readonly ok: true
      readonly preset: Readonly<Record<string, PresetValue>>
    }
  | {
      readonly ok: false
      readonly reason: InputProblem | 'not-inheriting'
      readonly message: string
    }

function keyText(key: PresetKey): string {
  if (
    !Array.isArray(key) ||
    key.length < 2 ||
    key.length > PARENT_INHERITANCE_LIMITS.keyParts
  )
    throw new InputError('invalid-input', '')
  return key
    .map((part) => {
      if (typeof part === 'number' && Number.isSafeInteger(part))
        return String(part)
      if (
        typeof part === 'string' &&
        part.length <= PARENT_INHERITANCE_LIMITS.nameLength
      )
        return part
      throw new InputError('invalid-input', '')
    })
    .join('|')
}

/** Upstream spooler_filament_id: "SPL" + the first 10 upper-case hex digits of sha256("|".join(key)). */
export async function spoolerFilamentId(key: PresetKey): Promise<string> {
  const bytes = new TextEncoder().encode(keyText(key))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest.subarray(0, 5), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  return FILAMENT_ID_PREFIX + hex.toUpperCase()
}

function checkPreset(preset: unknown): Preset {
  if (!isRecord(preset)) throw new InputError('invalid-input', '')
  const keys = Object.keys(preset)
  if (keys.length > PARENT_INHERITANCE_LIMITS.fields)
    throw new InputError('too-many-fields', '')
  for (const key of keys) {
    if (
      key.length > PARENT_INHERITANCE_LIMITS.keyLength ||
      !KEY_PATTERN.test(key)
    )
      throw new InputError('invalid-key', '')
    const value = preset[key]
    const items = Array.isArray(value) ? value : [value]
    if (
      items.length > PARENT_INHERITANCE_LIMITS.fields ||
      !items.every(
        (item) =>
          typeof item === 'string' &&
          item.length <= PARENT_INHERITANCE_LIMITS.valueLength,
      )
    )
      throw new InputError('invalid-value', '')
  }
  return preset as Preset
}

/**
 * Upstream flat_preset: Spooler's preset (which inherits its parent) as a root preset — the parent's text
 * settings minus FLAT_SKIP, then the preset's own values over them. A one-item non-text list is repeated for
 * every comma-separated nozzle variant the parent has. "inherits" becomes empty and filament_id Spooler's own.
 * Neither input is mutated.
 */
export async function flatPreset(
  preset: Preset,
  parentConfig: Readonly<Record<string, unknown>>,
  key: PresetKey,
): Promise<FlatPresetResult> {
  try {
    checkPreset(preset)
    if (!isRecord(parentConfig)) throw new InputError('invalid-input', '')
    if (Object.keys(parentConfig).length > PARENT_INHERITANCE_LIMITS.fields)
      throw new InputError('too-many-fields', '')
    const inherits = preset.inherits
    if (typeof inherits !== 'string' || inherits === '')
      return {
        ok: false,
        reason: 'not-inheriting',
        message: 'O perfil não herda de nenhum perfil pai.',
      }
    const filamentId = await spoolerFilamentId(key)
    const flat = new Map<string, PresetValue>()
    for (const [k, v] of Object.entries(parentConfig))
      if (!FLAT_SKIP.has(k) && typeof v === 'string') flat.set(k, v)
    for (const [k, v] of Object.entries(preset)) {
      const parent = flat.get(k)
      flat.set(
        k,
        Array.isArray(v) &&
          v.length === 1 &&
          !PRESET_TEXT.has(k) &&
          typeof parent === 'string'
          ? Array<string>(Math.max(1, parent.split(',').length)).fill(
              v[0] as string,
            )
          : Array.isArray(v)
            ? [...v]
            : v,
      )
    }
    flat.set('inherits', '')
    flat.set('filament_id', filamentId)
    flat.set(
      'description',
      `Spooler: standalone copy of ${inherits}, refreshed on Sync Presets`,
    )
    return { ok: true, preset: Object.fromEntries(flat) }
  } catch (error) {
    if (error instanceof InputError)
      return {
        ok: false,
        reason: error.reason,
        message: MESSAGES[error.reason],
      }
    throw error
  }
}
