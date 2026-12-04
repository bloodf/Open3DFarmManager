// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
// Source: src/orca_print_calculator/core.py (_invert_profiles, read_spooler_files, _read_small_json)
//
// Deviation from source: the Python reads `<datadir>/spooler/*` from disk. This port reads nothing;
// callers pass one explicit record per Spooler file (absent, unreadable, or file with size and parsed
// JSON). Spoolman URL normalization (core.py normalize_base_url) is not repeated here: the settings
// value is returned as an explicit candidate for the base-URL policy unit to normalize.

/** Files whose presence (any one) means Spooler runs in this OrcaSlicer data folder. Source order. */
export const SPOOLER_FILE_NAMES = [
  'presence.json',
  'spooler.log',
  'spooler_settings.json',
  'profiles.json',
] as const

export type SpoolerFileName = (typeof SPOOLER_FILE_NAMES)[number]

/** core.py JSON_FILE_CAP: JSON files larger than this are ignored, not parsed. */
export const SPOOLER_JSON_FILE_CAP = 5 * 1024 * 1024

/** Port bound (not in source): profile ids accepted per section. */
export const MAX_PROFILE_IDS_PER_SECTION = 10_000

/** Port bound (not in source): printer→preset entries scanned per section. */
export const MAX_PRESET_ENTRIES_PER_SECTION = 50_000

export type JsonContent =
  | { readonly kind: 'parsed'; readonly value: unknown }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'not-read' }

/**
 * One Spooler file as observed by the caller.
 * - `absent`: Path.is_file() is false (missing, not a regular file, or stat failed).
 * - `unreadable`: a regular file whose contents could not be read.
 * - `file`: a regular file; `json` is the caller's JSON.parse outcome (`not-read` when skipped).
 */
export type SpoolerFileRecord =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'file'
      readonly sizeBytes: number
      readonly json: JsonContent
    }

export type SpoolerSnapshot = {
  readonly files: Readonly<Record<SpoolerFileName, SpoolerFileRecord>>
}

export type SpoolerProfileSection = 'filaments' | 'spools'

declare const filamentIdBrand: unique symbol
declare const spoolIdBrand: unique symbol
/** Spoolman filament id from Spooler profiles.json `filaments`. Not a spool id. */
export type SpoolerFilamentId = number & { readonly [filamentIdBrand]: true }
/** Spoolman spool id from Spooler profiles.json `spools`. Not a filament id. */
export type SpoolerSpoolId = number & { readonly [spoolIdBrand]: true }

type SectionId<S extends SpoolerProfileSection> = S extends 'filaments'
  ? SpoolerFilamentId
  : SpoolerSpoolId

/** Outcome of reading one JSON file, matching core.py _read_small_json (dict or None). */
export type JsonFileOutcome =
  'object' | 'absent' | 'unreadable' | 'oversize' | 'malformed' | 'not-object'

export type SpoolmanUrlCandidate =
  | { readonly kind: 'unset' }
  | { readonly kind: 'needs-normalization'; readonly input: string }

export type SpoolerRefusalCode =
  | 'invalid-snapshot'
  | 'unsupported-profile-key'
  | 'profile-id-out-of-range'
  | 'limit-exceeded'

export type SpoolerRefusal = {
  readonly kind: 'refused'
  readonly code: SpoolerRefusalCode
  readonly message: string
}

export type ProfileInversion<S extends SpoolerProfileSection> =
  | { readonly kind: 'ok'; readonly presets: ReadonlyMap<string, SectionId<S>> }
  | SpoolerRefusal

export type SpoolerSnapshotResult =
  | { readonly kind: 'not-detected' }
  | {
      readonly kind: 'detected'
      readonly spoolmanUrl: SpoolmanUrlCandidate
      readonly presetToFilament: ReadonlyMap<string, SpoolerFilamentId>
      readonly presetToSpool: ReadonlyMap<string, SpoolerSpoolId>
      readonly profilesFile: JsonFileOutcome
      readonly settingsFile: JsonFileOutcome
    }
  | SpoolerRefusal

const MESSAGES: Readonly<Record<SpoolerRefusalCode, string>> = {
  'invalid-snapshot':
    'Os dados dos arquivos do Spooler estão incompletos ou inválidos.',
  'unsupported-profile-key':
    'O arquivo de perfis do Spooler tem um identificador com dígitos não suportados.',
  'profile-id-out-of-range':
    'O arquivo de perfis do Spooler tem um identificador grande demais.',
  'limit-exceeded':
    'O arquivo de perfis do Spooler tem entradas demais para ser lido.',
}

function refuse(code: SpoolerRefusalCode): SpoolerRefusal {
  return { kind: 'refused', code, message: MESSAGES[code] }
}

function isPlainObject(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const ASCII_DIGITS = /^[0-9]+$/
// Python str.isdigit() also accepts non-ASCII digits; refuse those instead of guessing int() parity.
const UNICODE_DIGITLIKE = /^[\p{Nd}\p{No}]+$/u

/**
 * profiles.json `filaments` or `spools` ({"<id>": {"<printer>": "<preset>"}}) → preset → id, keyed by
 * full preset name and by its last `/` segment; first id wins. Iteration follows JS own-key order.
 */
export function invertSpoolerProfiles<S extends SpoolerProfileSection>(
  profiles: unknown,
  section: S,
): ProfileInversion<S> {
  const out = new Map<string, SectionId<S>>()
  const entries = isPlainObject(profiles) ? profiles[section] : undefined
  if (!isPlainObject(entries)) return { kind: 'ok', presets: out }
  const keys = Object.keys(entries)
  if (keys.length > MAX_PROFILE_IDS_PER_SECTION) return refuse('limit-exceeded')
  let scanned = 0
  for (const key of keys) {
    const printers = entries[key]
    if (!isPlainObject(printers)) continue
    if (!ASCII_DIGITS.test(key)) {
      if (UNICODE_DIGITLIKE.test(key)) return refuse('unsupported-profile-key')
      continue
    }
    const id = Number(key)
    if (!Number.isSafeInteger(id)) return refuse('profile-id-out-of-range')
    const values = Object.values(printers)
    scanned += values.length
    if (scanned > MAX_PRESET_ENTRIES_PER_SECTION)
      return refuse('limit-exceeded')
    for (const value of values) {
      if (typeof value !== 'string' || value === '') continue
      const sectionId = id as SectionId<S>
      if (!out.has(value)) out.set(value, sectionId)
      const tail = value.slice(value.lastIndexOf('/') + 1)
      if (!out.has(tail)) out.set(tail, sectionId)
    }
  }
  return { kind: 'ok', presets: out }
}

function validJsonContent(value: unknown): value is JsonContent {
  if (!isPlainObject(value)) return false
  if (value.kind === 'parsed') return 'value' in value
  return value.kind === 'malformed' || value.kind === 'not-read'
}

function validRecord(value: unknown): value is SpoolerFileRecord {
  if (!isPlainObject(value)) return false
  if (value.kind === 'absent' || value.kind === 'unreadable') return true
  return (
    value.kind === 'file' &&
    typeof value.sizeBytes === 'number' &&
    Number.isSafeInteger(value.sizeBytes) &&
    value.sizeBytes >= 0 &&
    validJsonContent(value.json)
  )
}

function readSmallJson(record: SpoolerFileRecord): {
  readonly outcome: JsonFileOutcome
  readonly value: Readonly<Record<string, unknown>> | null
} {
  if (record.kind !== 'file') return { outcome: record.kind, value: null }
  if (record.sizeBytes > SPOOLER_JSON_FILE_CAP)
    return { outcome: 'oversize', value: null }
  if (record.json.kind === 'not-read')
    return { outcome: 'unreadable', value: null }
  if (record.json.kind === 'malformed')
    return { outcome: 'malformed', value: null }
  if (!isPlainObject(record.json.value))
    return { outcome: 'not-object', value: null }
  return { outcome: 'object', value: record.json.value }
}

/**
 * Spooler plugin data snapshot → detection, Spoolman URL candidate and preset maps. Spool presets come
 * from profiles.json `spools` and, per source, win over the filament's when a consumer looks both up.
 */
export function readSpoolerSnapshot(snapshot: unknown): SpoolerSnapshotResult {
  const files = isPlainObject(snapshot) ? snapshot.files : undefined
  if (!isPlainObject(files)) return refuse('invalid-snapshot')
  const records = new Map<SpoolerFileName, SpoolerFileRecord>()
  for (const name of SPOOLER_FILE_NAMES) {
    const record = files[name]
    if (!validRecord(record)) return refuse('invalid-snapshot')
    records.set(name, record)
  }
  const isFile = (name: SpoolerFileName) => records.get(name)?.kind !== 'absent'
  if (!SPOOLER_FILE_NAMES.some(isFile)) return { kind: 'not-detected' }

  const profiles = readSmallJson(
    records.get('profiles.json') as SpoolerFileRecord,
  )
  const filaments = invertSpoolerProfiles(profiles.value, 'filaments')
  if (filaments.kind === 'refused') return filaments
  const spools = invertSpoolerProfiles(profiles.value, 'spools')
  if (spools.kind === 'refused') return spools

  const settings = readSmallJson(
    records.get('spooler_settings.json') as SpoolerFileRecord,
  )
  const url = settings.value?.spoolman_url
  return {
    kind: 'detected',
    spoolmanUrl:
      typeof url === 'string'
        ? { kind: 'needs-normalization', input: url }
        : { kind: 'unset' },
    presetToFilament: filaments.presets,
    presetToSpool: spools.presets,
    profilesFile: profiles.outcome,
    settingsFile: settings.outcome,
  }
}
