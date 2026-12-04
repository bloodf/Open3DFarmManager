// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py
// (PART_NAME_RE, _part, Package.embedder_parts, MeshData.bbox, _value, _top_z).
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py
//
// Deviation: the source reads a 3MF zip and model_settings.config itself. This port reads nothing; the
// caller supplies an already-resolved snapshot (objects with their parts, names, subtypes and optional
// object-local mesh bounds) and layer tag strings. It never mutates, removes, inserts or writes anything.

/** Source `PART_NAME_RE`; Python `$` also matches before one trailing newline and `.` excludes only `\n`. */
const PART_NAME_RE = /^Embedder ([^\n]+) \((embedded|open)\)\n?$/

export const OWNED_PART_LIMITS = Object.freeze({
  maxObjects: 1000,
  maxParts: 10000,
  maxIdLength: 256,
  maxTextLength: 1024,
  maxTagLength: 4096,
})

export type OwnedPartMode = 'embedded' | 'open'
export type LocalBounds = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
]

/** Source `EmbedderPart`, plus the supplied mesh file and object-local bounds (unknown stays null). */
export interface OwnedPartRecord {
  readonly id: string
  readonly objectId: string
  readonly name: string
  readonly label: string
  readonly mode: OwnedPartMode
  readonly file: string | null
  readonly localBounds: LocalBounds | null
  /** maxZ - minZ of `localBounds` in the part's own mesh frame, not the plate frame; null when unknown. */
  readonly localHeight: number | null
}

export type OwnedPartRefusalCode =
  | 'malformed_snapshot'
  | 'too_many_objects'
  | 'too_many_parts'
  | 'duplicate_object'
  | 'text_too_long'
  | 'malformed_bounds'

export interface OwnedPartRefusal {
  readonly ok: false
  readonly code: OwnedPartRefusalCode
  /** Accessible pt-BR message for product surfaces. */
  readonly message: string
}

export type OwnedPartRecordsResult =
  | {
      readonly ok: true
      readonly records: readonly OwnedPartRecord[]
      readonly scannedParts: number
    }
  | OwnedPartRefusal

export type LayerTopZResult =
  | { readonly ok: true; readonly topZ: number; readonly known: boolean }
  | {
      readonly ok: false
      readonly code: 'text_too_long' | 'malformed_snapshot'
      readonly message: string
    }

function refuse(code: OwnedPartRefusalCode, message: string): OwnedPartRefusal {
  return { ok: false, code, message }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Optional<T> = { ok: true; value: T } | OwnedPartRefusal

function optionalText(
  value: unknown,
  fallback: string,
  where: string,
): Optional<string> {
  if (value === undefined) return { ok: true, value: fallback }
  if (typeof value !== 'string') {
    return refuse('malformed_snapshot', `Texto inválido em ${where}.`)
  }
  if (value.length > OWNED_PART_LIMITS.maxTextLength) {
    return refuse('text_too_long', `Texto longo demais em ${where}.`)
  }
  return { ok: true, value }
}

function requiredId(value: unknown, where: string): Optional<string> {
  if (typeof value !== 'string' || value.length === 0) {
    return refuse(
      'malformed_snapshot',
      `Identificador ausente ou inválido em ${where}.`,
    )
  }
  if (value.length > OWNED_PART_LIMITS.maxIdLength) {
    return refuse('text_too_long', `Identificador longo demais em ${where}.`)
  }
  return { ok: true, value }
}

/** Source `MeshData.bbox`: a six-number tuple, or `()` for an empty mesh (unknown height here). */
function bounds(value: unknown, where: string): Optional<LocalBounds | null> {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (!Array.isArray(value)) {
    return refuse('malformed_bounds', `Limites da malha inválidos em ${where}.`)
  }
  if (value.length === 0) return { ok: true, value: null }
  if (
    value.length !== 6 ||
    !value.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    value[0] > value[3] ||
    value[1] > value[4] ||
    value[2] > value[5]
  ) {
    return refuse('malformed_bounds', `Limites da malha inválidos em ${where}.`)
  }
  const copy = Object.freeze([...(value as number[])]) as unknown as LocalBounds
  return { ok: true, value: copy }
}

/**
 * Source `Package.embedder_parts`: negative parts whose name matches `Embedder <label> (embedded|open)`,
 * in object order then part order. Missing subtypes default to `normal_part` and missing names to "",
 * as in the source, so neither is ever treated as owned. Foreign negative parts and modifiers are skipped.
 * Repeated part ids (one mesh referenced by several components) are kept, one record each.
 */
export function embedderOwnedParts(snapshot: unknown): OwnedPartRecordsResult {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.objects)) {
    return refuse(
      'malformed_snapshot',
      'O instantâneo do projeto não tem a lista de objetos.',
    )
  }
  const objects: readonly unknown[] = snapshot.objects
  if (objects.length > OWNED_PART_LIMITS.maxObjects) {
    return refuse(
      'too_many_objects',
      'O projeto tem objetos demais para analisar.',
    )
  }
  const seen = new Set<string>()
  const records: OwnedPartRecord[] = []
  let scannedParts = 0
  for (const [i, object] of objects.entries()) {
    const where = `objeto ${i + 1}`
    if (!isRecord(object) || !Array.isArray(object.parts)) {
      return refuse('malformed_snapshot', `Lista de peças ausente em ${where}.`)
    }
    const objectId = requiredId(object.id, where)
    if (!objectId.ok) return objectId
    if (seen.has(objectId.value)) {
      return refuse(
        'duplicate_object',
        `O objeto ${objectId.value} aparece mais de uma vez.`,
      )
    }
    seen.add(objectId.value)
    const parts: readonly unknown[] = object.parts
    scannedParts += parts.length
    if (scannedParts > OWNED_PART_LIMITS.maxParts) {
      return refuse(
        'too_many_parts',
        'O projeto tem peças demais para analisar.',
      )
    }
    for (const [j, part] of parts.entries()) {
      const at = `peça ${j + 1} do ${where}`
      if (!isRecord(part))
        return refuse('malformed_snapshot', `Peça inválida em ${at}.`)
      const id = requiredId(part.id, at)
      if (!id.ok) return id
      const name = optionalText(part.name, '', at)
      if (!name.ok) return name
      const subtype = optionalText(part.subtype, 'normal_part', at)
      if (!subtype.ok) return subtype
      const file =
        part.file === undefined
          ? { ok: true as const, value: null }
          : requiredId(part.file, at)
      if (!file.ok) return file
      const box = bounds(part.bbox, at)
      if (!box.ok) return box
      const match = PART_NAME_RE.exec(name.value)
      if (subtype.value !== 'negative_part' || match === null) continue
      records.push(
        Object.freeze({
          id: id.value,
          objectId: objectId.value,
          name: name.value,
          label: match[1] as string,
          mode: match[2] as OwnedPartMode,
          file: file.value,
          localBounds: box.value,
          localHeight: box.value === null ? null : box.value[5] - box.value[2],
        }),
      )
    }
  }
  return { ok: true, records: Object.freeze(records), scannedParts }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Subset of Python `html.unescape`: numeric references and the XML/nbsp names; others stay literal. */
function unescape(text: string): string {
  return text.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|(amp|lt|gt|quot|apos|nbsp);)/g,
    (all, hex, dec, name) => {
      if (name !== undefined) return NAMED[name] ?? all
      const code = Number.parseInt(hex ?? dec, hex === undefined ? 10 : 16)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�'
    },
  )
}

const DIGITS = String.raw`\d(?:_?\d)*`
const PY_FLOAT = new RegExp(
  String.raw`^[+-]?(?:(?:${DIGITS}(?:\.(?:${DIGITS})?)?|\.${DIGITS})(?:[eE][+-]?${DIGITS})?|inf|infinity|nan)$`,
  'i',
)

/** Python `float()` over ASCII text: surrounding whitespace, digit underscores, inf/infinity/nan. */
function pyFloat(text: string): number | null {
  const s = text.trim()
  if (!PY_FLOAT.test(s)) return null
  const lower = s.toLowerCase().replace(/^\+/, '')
  if (lower === 'inf' || lower === 'infinity') return Infinity
  if (lower === '-inf' || lower === '-infinity') return -Infinity
  if (lower.endsWith('nan')) return Number.NaN
  return Number(s.replace(/_/g, ''))
}

/**
 * Source `_top_z`: the `top_z` attribute of one custom G-code `<layer .../>` start tag as a number, or
 * -Infinity (`known: false`) when it is missing or not a float. Read-only; the tag is never rewritten.
 */
export function layerTagTopZ(tag: unknown): LayerTopZResult {
  if (typeof tag !== 'string') {
    return {
      ok: false,
      code: 'malformed_snapshot',
      message: 'A marcação da camada não é um texto.',
    }
  }
  if (tag.length > OWNED_PART_LIMITS.maxTagLength) {
    return {
      ok: false,
      code: 'text_too_long',
      message: 'A marcação da camada é longa demais.',
    }
  }
  const m = /\stop_z\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag)
  const raw = m === null ? null : unescape((m[1] ?? m[2]) as string)
  const z = raw === null ? null : pyFloat(raw)
  return z === null
    ? { ok: true, topZ: -Infinity, known: false }
    : { ok: true, topZ: z, known: true }
}
