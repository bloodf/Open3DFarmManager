// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc, src/orca_print_calculator/core.py.

/** Parsed direct children of a plate, supplied in document order. No XML or archive is read here. */
export interface CalculatorPlateRecord {
  metadata: ReadonlyArray<{ key: string; value?: string }>
  filaments: ReadonlyArray<{
    id?: string
    used_g?: string
    used_m?: string
    type?: string
    color?: string
  }>
}

export interface CalculatorSlicePlate {
  /** Zero-based index used by the calculator. */
  index: number
  /** Original one-based index, or the one-based position when absent or below one. */
  source_index: number
  /** Estimated print time in seconds, rounded to the nearest integer. */
  prediction: number | null
  filaments: ReadonlyArray<{
    id: number | null
    used_g: number | null
    used_m: number | null
    type: string | null
    color: string | null
  }>
}

export type CalculatorSliceResult =
  | { kind: 'success'; plates: CalculatorSlicePlate[] }
  | { kind: 'refused'; reason: 'malformed-record' | 'limit-exceeded' }

const MAX_PLATES = 256
const MAX_ITEMS = 256
const MAX_VALUE_LENGTH = 4096
const MAX_NUMBER = 1_000_000_000
const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

type Refusal = Extract<CalculatorSliceResult, { kind: 'refused' }>
const malformed: Refusal = { kind: 'refused', reason: 'malformed-record' }
const limited: Refusal = { kind: 'refused', reason: 'limit-exceeded' }

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function numberValue(value: string | undefined): number | null | 'invalid' {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (!NUMERIC.test(trimmed)) return 'invalid'
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && Math.abs(parsed) <= MAX_NUMBER
    ? parsed
    : 'invalid'
}

/** Python's round uses ties to even. */
function roundEven(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor
  if (fraction === 0.5) return floor % 2 === 0 ? floor : floor + 1
  return Math.round(value)
}

/** Normalize explicit parsed records. Malformed or oversized snapshots are refused as a whole. */
export function normalizeCalculatorSliceMetadata(
  input: unknown,
): CalculatorSliceResult {
  if (!Array.isArray(input)) return malformed
  if (input.length > MAX_PLATES) return limited
  const plates: CalculatorSlicePlate[] = []
  for (const [position, record] of input.entries()) {
    if (
      !object(record) ||
      !Array.isArray(record.metadata) ||
      !Array.isArray(record.filaments)
    )
      return malformed
    if (
      record.metadata.length > MAX_ITEMS ||
      record.filaments.length > MAX_ITEMS
    )
      return limited
    let index: string | undefined
    let prediction: string | undefined
    for (const entry of record.metadata) {
      if (!object(entry) || typeof entry.key !== 'string' || !text(entry.value))
        return malformed
      if (
        entry.key.length > MAX_VALUE_LENGTH ||
        (entry.value?.length ?? 0) > MAX_VALUE_LENGTH
      )
        return limited
      if (entry.key === 'index') index = entry.value
      if (entry.key === 'prediction') prediction = entry.value
    }
    const parsedIndex = numberValue(index)
    const parsedPrediction = numberValue(prediction)
    if (parsedIndex === 'invalid' || parsedPrediction === 'invalid')
      return malformed
    const original =
      parsedIndex === null || Math.trunc(parsedIndex) < 1
        ? position + 1
        : Math.trunc(parsedIndex)
    const filaments: CalculatorSlicePlate['filaments'][number][] = []
    for (const item of record.filaments) {
      if (
        !object(item) ||
        !text(item.id) ||
        !text(item.used_g) ||
        !text(item.used_m) ||
        !text(item.type) ||
        !text(item.color)
      )
        return malformed
      if (
        [item.id, item.used_g, item.used_m, item.type, item.color].some(
          (v) => (v?.length ?? 0) > MAX_VALUE_LENGTH,
        )
      )
        return limited
      const id = numberValue(item.id)
      const grams = numberValue(item.used_g)
      const meters = numberValue(item.used_m)
      if (
        id === 'invalid' ||
        grams === 'invalid' ||
        meters === 'invalid' ||
        (grams !== null && grams < 0) ||
        (meters !== null && meters < 0)
      )
        return malformed
      filaments.push({
        id: id === null ? null : Math.trunc(id),
        used_g: grams,
        used_m: meters,
        type: item.type?.slice(0, 50) || null,
        color:
          item.color && /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(item.color)
            ? item.color
            : null,
      })
    }
    plates.push({
      index: original - 1,
      source_index: original,
      prediction:
        parsedPrediction === null ? null : roundEven(parsedPrediction),
      filaments,
    })
  }
  if (new Set(plates.map((plate) => plate.index)).size !== plates.length) {
    return {
      kind: 'success',
      plates: plates.map((plate, index) => ({ ...plate, index })),
    }
  }
  return { kind: 'success', plates }
}
