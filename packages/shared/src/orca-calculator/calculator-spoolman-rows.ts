// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc,
// src/orca_print_calculator/core.py (_text, _money, _row_id, _extra_text, _filament_row,
// _spool_row, _rows, _currency and the result shape of spoolman_fetch).
//
// Deviation: the source fetches Spoolman over HTTP. This port performs no I/O. The caller
// supplies already-decoded JSON payloads as a snapshot, plus the farm/service identity the
// snapshot came from. A missing currency setting (HTTP 404 in the source) is supplied as
// `{ kind: 'not-found' }`; every other transport failure belongs to the caller.

/** Spoolman extra field Spooler and U1 Control write: the Orca preset a filament or spool fits. */
export const ORCA_PRESET_FIELD = 'orca_filament_preset'

const SOURCE_ID = /^[A-Za-z0-9._-]{1,128}$/
const HEX6 = /^[0-9A-Fa-f]{6}$/
const CURRENCY = /^[A-Za-z]{3}$/

/** Farm and Spoolman service the snapshot was read from. Rows from different sources never share a key. */
export interface SpoolmanSource {
  readonly farmId: string
  readonly serviceId: string
}

export type SpoolmanCurrencyResponse =
  | { readonly kind: 'payload'; readonly payload: unknown }
  | { readonly kind: 'not-found' }

/** Decoded JSON bodies of `/api/v1/info`, `/api/v1/setting/currency`, `/api/v1/filament`, `/api/v1/spool?allow_archived=true`. */
export interface SpoolmanInventorySnapshot {
  readonly source: SpoolmanSource
  readonly info: unknown
  readonly currency: SpoolmanCurrencyResponse
  readonly filaments: unknown
  readonly spools: unknown
}

/** Prices are in `SpoolmanCalculatorInventory.currency` (null: unknown), weights in grams. Null always means unknown, never zero. */
export interface CalculatorFilamentRow {
  readonly key: string
  readonly source: SpoolmanSource
  readonly id: number
  readonly name: string | null
  readonly vendor: string | null
  readonly material: string | null
  readonly price: number | null
  readonly weightGrams: number | null
  readonly colorHex: string | null
  readonly orcaPreset: string | null
}

export interface CalculatorSpoolRow {
  readonly key: string
  readonly filamentKey: string
  readonly source: SpoolmanSource
  readonly id: number
  readonly filamentId: number
  readonly price: number | null
  readonly initialWeightGrams: number | null
  readonly remainingWeightGrams: number | null
  readonly archived: boolean
  readonly lastUsed: string | null
  readonly orcaPreset: string | null
}

export interface SpoolmanCalculatorInventory {
  readonly ok: true
  readonly source: SpoolmanSource
  /** ISO 4217-shaped code in upper case, or null when unset or invalid. */
  readonly currency: string | null
  readonly version: string | null
  readonly filaments: readonly CalculatorFilamentRow[]
  readonly spools: readonly CalculatorSpoolRow[]
  /** Malformed filament and spool rows left out. */
  readonly skipped: number
}

export type SpoolmanRowsRefusalCode = 'invalid-source' | 'bad_json'

export interface SpoolmanRowsRefusal {
  readonly ok: false
  readonly code: SpoolmanRowsRefusalCode
  readonly path: 'source' | 'filament' | 'spool'
  readonly message: string
}

export type SpoolmanRowsResult =
  SpoolmanCalculatorInventory | SpoolmanRowsRefusal

type JsonObject = Readonly<Record<string, unknown>>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(row: JsonObject, key: string): unknown {
  return Object.hasOwn(row, key) ? row[key] : undefined
}

/** Python slices strings by code point; so does this. */
function text(value: unknown, limit: number): string | null {
  return typeof value === 'string'
    ? Array.from(value).slice(0, limit).join('')
    : null
}

/** Finite non-negative number or null. Booleans are not numbers. */
function money(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null
}

function rowId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

function decodeJsonString(value: string): unknown {
  if (!value.startsWith('"')) return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

/** A Spoolman extra field as text. Extra values are JSON-encoded (`"\"Generic PLA\""`); blank or bad -> null. */
export function spoolmanExtraText(row: unknown, key: string): string | null {
  const extra = isObject(row) ? field(row, 'extra') : undefined
  const raw = isObject(extra) ? field(extra, key) : undefined
  const value = typeof raw === 'string' ? decodeJsonString(raw) : raw
  if (typeof value !== 'string') return null
  return text(value.trim(), 200) || null
}

export function spoolmanRowKey(
  source: SpoolmanSource,
  kind: 'filament' | 'spool',
  id: number,
): string {
  return `spoolman:${source.farmId}:${source.serviceId}:${kind}:${id}`
}

export function calculatorFilamentRow(
  source: SpoolmanSource,
  row: unknown,
): CalculatorFilamentRow | null {
  if (!isObject(row)) return null
  const id = rowId(field(row, 'id'))
  if (id === null) return null
  const vendor = field(row, 'vendor')
  const color = field(row, 'color_hex')
  return {
    key: spoolmanRowKey(source, 'filament', id),
    source,
    id,
    name: text(field(row, 'name'), 200),
    vendor: isObject(vendor) ? text(field(vendor, 'name'), 200) : null,
    material: text(field(row, 'material'), 100),
    price: money(field(row, 'price')),
    weightGrams: money(field(row, 'weight')),
    colorHex: typeof color === 'string' && HEX6.test(color) ? color : null,
    orcaPreset: spoolmanExtraText(row, ORCA_PRESET_FIELD),
  }
}

function spoolFilamentId(row: JsonObject): number | null {
  const direct = field(row, 'filament_id')
  const nested = field(row, 'filament')
  const value =
    (direct === undefined || direct === null) && isObject(nested)
      ? field(nested, 'id')
      : direct
  return rowId(value)
}

export function calculatorSpoolRow(
  source: SpoolmanSource,
  row: unknown,
): CalculatorSpoolRow | null {
  if (!isObject(row)) return null
  const id = rowId(field(row, 'id'))
  const filamentId = spoolFilamentId(row)
  if (id === null || filamentId === null) return null
  return {
    key: spoolmanRowKey(source, 'spool', id),
    filamentKey: spoolmanRowKey(source, 'filament', filamentId),
    source,
    id,
    filamentId,
    price: money(field(row, 'price')),
    initialWeightGrams: money(field(row, 'initial_weight')),
    remainingWeightGrams: money(field(row, 'remaining_weight')),
    archived: field(row, 'archived') === true,
    lastUsed: text(field(row, 'last_used'), 64),
    orcaPreset: spoolmanExtraText(row, ORCA_PRESET_FIELD),
  }
}

/** Spoolman stores the code JSON-encoded (`"\"BRL\""`). Unset, missing or invalid -> null. */
export function spoolmanCurrency(
  response: SpoolmanCurrencyResponse,
): string | null {
  if (response.kind === 'not-found') return null
  const payload = response.payload
  if (!isObject(payload) || field(payload, 'is_set') === false) return null
  const raw = field(payload, 'value')
  const value = typeof raw === 'string' ? decodeJsonString(raw) : raw
  if (typeof value !== 'string') return null
  const code = value.trim()
  return CURRENCY.test(code) ? code.toUpperCase() : null
}

const LIST_MESSAGES = {
  filament: 'A resposta de filamentos do Spoolman não é uma lista.',
  spool: 'A resposta de bobinas do Spoolman não é uma lista.',
} as const

function rows<T>(
  payload: unknown,
  convert: (row: unknown) => T | null,
  path: 'filament' | 'spool',
):
  | { readonly rows: readonly T[]; readonly skipped: number }
  | SpoolmanRowsRefusal {
  if (!Array.isArray(payload)) {
    return { ok: false, code: 'bad_json', path, message: LIST_MESSAGES[path] }
  }
  const good = payload.map(convert).filter((row): row is T => row !== null)
  return { rows: good, skipped: payload.length - good.length }
}

function validSource(source: unknown): source is SpoolmanSource {
  return (
    isObject(source) &&
    typeof source.farmId === 'string' &&
    typeof source.serviceId === 'string' &&
    SOURCE_ID.test(source.farmId) &&
    SOURCE_ID.test(source.serviceId)
  )
}

/**
 * Normalize a supplied Spoolman snapshot for the print calculator. Malformed rows are skipped and
 * counted; a filament or spool payload that is not a list refuses the whole snapshot.
 */
export function normalizeSpoolmanInventory(
  snapshot: SpoolmanInventorySnapshot,
): SpoolmanRowsResult {
  if (!validSource(snapshot.source)) {
    return {
      ok: false,
      code: 'invalid-source',
      path: 'source',
      message: 'Identificação da fazenda ou do serviço Spoolman inválida.',
    }
  }
  const source: SpoolmanSource = {
    farmId: snapshot.source.farmId,
    serviceId: snapshot.source.serviceId,
  }
  const currency = spoolmanCurrency(snapshot.currency)
  const filaments = rows(
    snapshot.filaments,
    (row) => calculatorFilamentRow(source, row),
    'filament',
  )
  if ('ok' in filaments) return filaments
  const spools = rows(
    snapshot.spools,
    (row) => calculatorSpoolRow(source, row),
    'spool',
  )
  if ('ok' in spools) return spools
  const info = snapshot.info
  return {
    ok: true,
    source,
    currency,
    version: isObject(info) ? text(field(info, 'version'), 50) : null,
    filaments: filaments.rows,
    spools: spools.rows,
    skipped: filaments.skipped + spools.skipped,
  }
}
