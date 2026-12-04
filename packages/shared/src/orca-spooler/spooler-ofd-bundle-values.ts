// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
//
// plugin/spooler/filmatch.py: safe_preset_name, ofd_values, own_filament_id and
// flatten_ofd. Records only: nothing is read, fetched, written or installed here.

const UPSTREAM = 'bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030'
export const OFD_LICENSE =
  'Open Filament Database, (c) OpenFilamentCollective, MIT licence'

const MAX_ENTRIES = 256
const MAX_TEXT = 4096
const MAX_PRESET_FIELDS = 128
const MAX_PARENT_FIELDS = 1024
const MAX_PARENT_TEXT = 64 * 1024
const MAX_VALUES = 128
const NAME_LIMIT = 100

const PLATE_KEYS = [
  'cool',
  'eng',
  'hot',
  'supertack',
  'textured_cool',
  'textured',
].flatMap((plate) =>
  ['', '_initial_layer'].map((layer) => `${plate}_plate_temp${layer}`),
)
const OFD_VALUE_KEYS: ReadonlySet<string> = new Set([
  ...PLATE_KEYS,
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_low',
  'nozzle_temperature_range_high',
  'filament_density',
  'filament_diameter',
  'filament_max_volumetric_speed',
  'fan_min_speed',
  'fan_max_speed',
  'filament_flow_ratio',
  'pressure_advance',
  'enable_pressure_advance',
  'filament_retraction_length',
  'filament_retraction_speed',
  'filament_deretraction_speed',
  'filament_z_hop',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'temperature_vitrification',
  'chamber_temperature',
  'overhang_fan_speed',
  'close_fan_the_first_x_layers',
  'full_fan_speed_layer',
  'additional_cooling_fan_speed',
  'filament_shrink',
  'filament_cost',
  'filament_notes',
  'filament_type',
  'filament_vendor',
  'default_filament_colour',
])
const OFD_TEXT_KEYS: ReadonlySet<string> = new Set([
  'filament_notes',
  'filament_type',
  'filament_vendor',
  'default_filament_colour',
])
const OFD_META_KEYS: ReadonlySet<string> = new Set([
  'name',
  'inherits',
  'from',
  'version',
  'is_custom_defined',
  'filament_settings_id',
  'type',
  'instantiation',
  'setting_id',
  'filament_id',
  'compatible_printers',
  'compatible_printers_condition',
])
// Settings a flattened copy never takes from its parent.
const FLAT_SKIP: ReadonlySet<string> = new Set([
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

// Python's str.isspace() set, which upstream's `\s` uses (JS `\s` differs).
const PY_SPACE =
  '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const UNSAFE_CHARS = /[\x00-\x1f​\\/:*?"<>|;@]/gu
const SPACES = new RegExp(`[${PY_SPACE}]+`, 'gu')
const EDGE = /^[ .]+|[ .]+$/gu
const WINDOWS_RESERVED =
  /^(?:CON|PRN|AUX|NUL|COM\p{Nd}|LPT\p{Nd})(?:\.[^\n]*)?$/iu
// OrcaSlicer refuses plugin writes to paths containing these words.
const DENIED_WORDS = /secret|cert|conf/giu
const LONE_SURROGATE = /\p{Cs}/u
const FIELD_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const PREFIX = /^[A-Z]{3}$/

/** Upstream safe_preset_name with its default limit of 100 characters. */
export function safePresetName(text: string): string {
  let name = text.normalize('NFC').replace(UNSAFE_CHARS, ' ')
  name = name.replace(SPACES, ' ').replace(EDGE, '')
  name = Array.from(name).slice(0, NAME_LIMIT).join('').replace(EDGE, '')
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`
  return name.replace(DENIED_WORDS, (word) => {
    const [first = '', ...rest] = Array.from(word)
    return `${first}​${rest.join('')}`
  })
}

/** Upstream own_filament_id: prefix plus 10 upper-case SHA-256 hex digits of key. */
export async function ownFilamentId(
  prefix: string,
  key: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(key),
  )
  const hex = Array.from(new Uint8Array(digest).subarray(0, 5), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return prefix + hex.toUpperCase()
}

export type FlatValue = string | readonly string[]

export interface OfdBundleEntry {
  /** Stable identity (for example the OFD id); hashed into the filament_id. */
  key: string
  /** The OFD preset snapshot, already fetched and validated by the caller. */
  preset: unknown
  /** The parent system preset's settings as OrcaSlicer serializes them. */
  parentConfig: unknown
  /** Name for the copy; the OFD preset's own name when absent or empty. */
  name?: string
}

export interface OfdBundleRecord {
  fileName: string
  name: string
  filamentId: string
  preset: Readonly<Record<string, FlatValue>>
  provenance: {
    upstream: string
    license: string
    key: string
    ofdName: string
    inherits: string
    ignoredKeys: readonly string[]
  }
}

export type OfdBundleRefusalCode =
  | 'invalid-input'
  | 'too-many-entries'
  | 'invalid-prefix'
  | 'invalid-key'
  | 'invalid-preset'
  | 'invalid-parent'
  | 'too-many-fields'
  | 'invalid-field'
  | 'invalid-value'
  | 'too-many-values'
  | 'unsafe-name'
  | 'duplicate-name'
  | 'duplicate-id'

export type OfdBundleResult =
  | { ok: true; records: readonly OfdBundleRecord[] }
  | {
      ok: false
      code: OfdBundleRefusalCode
      message: string
      index?: number
      field?: string
    }

type Refusal = Extract<OfdBundleResult, { ok: false }>

class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message)
  }
}

function refuse(
  code: OfdBundleRefusalCode,
  message: string,
  index?: number,
  field?: string,
): never {
  throw new Refused({
    ok: false,
    code,
    message,
    ...(index === undefined ? {} : { index }),
    ...(field === undefined ? {} : { field }),
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function boundedText(value: unknown, max = MAX_TEXT): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    !LONE_SURROGATE.test(value)
  )
}

function fieldsOf(
  value: unknown,
  max: number,
  index: number,
  code: OfdBundleRefusalCode,
  label: string,
): [string, unknown][] {
  if (!isRecord(value))
    refuse(code, `${label} da entrada ${index + 1} não é um objeto.`, index)
  const fields = Object.entries(value)
  if (fields.length > max)
    refuse(
      'too-many-fields',
      `${label} da entrada ${index + 1} tem mais de ${max} campos.`,
      index,
    )
  for (const [key] of fields)
    if (key.length > 128 || !FIELD_KEY.test(key))
      refuse(
        'invalid-field',
        `${label} da entrada ${index + 1} tem um campo com nome inválido.`,
        index,
      )
  return fields
}

/** Upstream ofd_values, keeping only well-formed lists of text. */
function ofdValues(
  fields: [string, unknown][],
  index: number,
): Map<string, readonly string[]> {
  const values = new Map<string, readonly string[]>()
  for (const [key, value] of fields) {
    if (!OFD_VALUE_KEYS.has(key)) continue
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > MAX_VALUES ||
      !value.every((item) => boundedText(item))
    )
      refuse(
        'invalid-value',
        `O valor de ${key} na entrada ${index + 1} não é uma lista de textos válida.`,
        index,
        key,
      )
    values.set(key, [...(value as string[])])
  }
  return values
}

async function prepareEntry(
  entry: unknown,
  index: number,
  prefix: string,
): Promise<OfdBundleRecord> {
  if (!isRecord(entry))
    refuse('invalid-input', `A entrada ${index + 1} não é um objeto.`, index)
  const { key, name: requested } = entry
  if (!boundedText(key) || key.length === 0)
    refuse(
      'invalid-key',
      `A identificação da entrada ${index + 1} está ausente ou é inválida.`,
      index,
    )
  const presetFields = fieldsOf(
    entry.preset,
    MAX_PRESET_FIELDS,
    index,
    'invalid-preset',
    'O preset OFD',
  )
  const preset = Object.fromEntries(presetFields)
  const { name: ofdName, inherits, version } = preset
  if (!boundedText(ofdName) || !boundedText(inherits) || inherits === '')
    refuse(
      'invalid-preset',
      `O preset OFD da entrada ${index + 1} não tem nome e preset pai válidos.`,
      index,
    )
  if (version != null && typeof version !== 'string')
    refuse(
      'invalid-preset',
      `A versão do preset OFD da entrada ${index + 1} não é um texto.`,
      index,
      'version',
    )
  if (requested !== undefined && !boundedText(requested))
    refuse(
      'unsafe-name',
      `O nome pedido para a entrada ${index + 1} é inválido.`,
      index,
    )
  const name = safePresetName(requested || ofdName)
  if (name === '')
    refuse(
      'unsafe-name',
      `A entrada ${index + 1} não tem um nome de preset seguro.`,
      index,
    )

  const parentFields = fieldsOf(
    entry.parentConfig,
    MAX_PARENT_FIELDS,
    index,
    'invalid-parent',
    'O preset pai',
  )
  const flat = new Map<string, FlatValue>()
  for (const [field, value] of parentFields)
    if (!FLAT_SKIP.has(field) && typeof value === 'string') {
      if (!boundedText(value, MAX_PARENT_TEXT))
        refuse(
          'invalid-value',
          `O valor de ${field} no preset pai da entrada ${index + 1} é longo demais.`,
          index,
          field,
        )
      flat.set(field, value)
    }
  for (let [field, value] of ofdValues(presetFields, index)) {
    const parent = flat.get(field)
    if (
      value.length === 1 &&
      !OFD_TEXT_KEYS.has(field) &&
      typeof parent === 'string'
    ) {
      const variants = Math.max(1, parent.split(',').length)
      if (variants > MAX_VALUES)
        refuse(
          'too-many-values',
          `O preset pai da entrada ${index + 1} tem variantes demais em ${field}.`,
          index,
          field,
        )
      value = Array.from({ length: variants }, () => value[0] as string)
    }
    flat.set(field, value)
  }
  const filamentId = await ownFilamentId(prefix, key)
  const meta: [string, FlatValue][] = [
    ['type', 'filament'],
    ['name', name],
    ['from', 'User'],
    ['instantiation', 'true'],
    ['inherits', ''],
    ['version', version || '1.0.0'],
    ['filament_id', filamentId],
    ['filament_settings_id', [name]],
    ['compatible_printers', []],
    ['compatible_printers_condition', ''],
    [
      'description',
      `Open Filament Database preset (untuned), a standalone copy of ${inherits} with OFD's values`,
    ],
  ]
  for (const [field, value] of meta) flat.set(field, value)

  const ignoredKeys = presetFields
    .map(([field]) => field)
    .filter((field) => !OFD_VALUE_KEYS.has(field) && !OFD_META_KEYS.has(field))
    .sort()
  return {
    fileName: `${name}.json`,
    name,
    filamentId,
    preset: Object.fromEntries(flat),
    provenance: {
      upstream: UPSTREAM,
      license: OFD_LICENSE,
      key,
      ofdName,
      inherits,
      ignoredKeys,
    },
  }
}

async function prepare(input: unknown): Promise<OfdBundleRecord[]> {
  if (!isRecord(input) || !Array.isArray(input.entries))
    refuse('invalid-input', 'Os dados do pacote OFD são inválidos.')
  const { prefix, entries } = input
  if (typeof prefix !== 'string' || !PREFIX.test(prefix))
    refuse(
      'invalid-prefix',
      'O prefixo do filament_id deve ter exatamente três letras maiúsculas.',
    )
  if (entries.length === 0 || entries.length > MAX_ENTRIES)
    refuse(
      'too-many-entries',
      `O pacote OFD deve ter entre 1 e ${MAX_ENTRIES} entradas.`,
    )
  const records: OfdBundleRecord[] = []
  const names = new Set<string>()
  const ids = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const record = await prepareEntry(entry, index, prefix)
    // Preset names are file names, and many file systems ignore case.
    const folded = record.fileName.toLowerCase()
    if (names.has(folded))
      refuse(
        'duplicate-name',
        `O nome de arquivo ${record.fileName} se repete no pacote.`,
        index,
      )
    if (ids.has(record.filamentId))
      refuse(
        'duplicate-id',
        `O filament_id ${record.filamentId} se repete no pacote.`,
        index,
      )
    names.add(folded)
    ids.add(record.filamentId)
    records.push(record)
  }
  return records
}

/**
 * Standalone (flattened) OFD filament presets for an offline export, in input
 * order: the parent's settings, OFD's supported values over them, upstream's
 * safe name and stable own filament_id. Callers validate OFD presets first.
 */
export async function prepareOfdBundle(input: {
  prefix: string
  entries: readonly OfdBundleEntry[]
}): Promise<OfdBundleResult> {
  try {
    return { ok: true, records: await prepare(input) }
  } catch (error) {
    if (error instanceof Refused) return error.refusal
    throw error
  }
}
