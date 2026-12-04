// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py
//
// Text-level XML span helpers used by Embedder project edits: `_object_span`, `_insert_before`,
// `_remove` and `_max_id`. XML is edited as text so every byte outside the edited range stays as it
// was. These helpers work on caller-supplied in-memory snapshots only: no ZIP, file, network or
// host access, and no entity resolution.
//
// Documented deviations from the source (safety refusals, see README in third_party):
// - Results are typed `{ ok, value } | { ok: false, refusal }` instead of raising ThreeMFError.
// - Duplicate matches are refused as `ambiguous` (source silently takes the first one).
// - Comments and CDATA sections are opaque: tags inside them are never matched or used as
//   insertion anchors (source regexes match inside comments too). `_max_id` keeps the source
//   behaviour and also counts ids inside comments, which can only raise the allocated id.
// - Unterminated comments/CDATA/start tags, nested same-name start tags before the closing tag,
//   and documents declaring a DOCTYPE are refused as `malformed` / `unsupported_dtd`.
// - `_remove` takes an arbitrary regex in the source; the port accepts only the three removal
//   targets the source uses (component by objectid, object by id, part by id).
// - Ids must be canonical decimal integers within Number.MAX_SAFE_INTEGER.
// - Inputs are bounded by MAX_XML_CHARS / MAX_TAG_CHARS / MAX_ID_TEXTS.

export const MAX_XML_CHARS = 32 * 1024 * 1024
export const MAX_TAG_CHARS = 64 * 1024
export const MAX_ID_TEXTS = 256

/** Half-open [start, end) character range into the supplied text, like Python's `match.span()`. */
export type XmlSpan = readonly [start: number, end: number]

export type XmlEditRefusalCode =
  | 'invalid_input'
  | 'too_large'
  | 'unsupported_dtd'
  | 'malformed'
  | 'not_found'
  | 'ambiguous'
  | 'invalid_id'

export interface XmlEditRefusal {
  readonly code: XmlEditRefusalCode
  /** Source ThreeMFError code when the source raises for the same input, otherwise null. */
  readonly sourceCode: 'xml_layout' | null
  /** Accessible pt-BR product copy. */
  readonly message: string
  /** Technical English detail (mirrors the source text where one exists). */
  readonly detail: string
}

export type XmlEditResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: XmlEditRefusal }

export type XmlRemovalTarget =
  | { readonly kind: 'component'; readonly objectId: string }
  | { readonly kind: 'object'; readonly id: string }
  | { readonly kind: 'part'; readonly id: string }

const MESSAGES: Readonly<Record<XmlEditRefusalCode, string>> = {
  invalid_input:
    'Os dados enviados para editar o XML do projeto são inválidos.',
  too_large: 'O XML do projeto é grande demais para ser editado com segurança.',
  unsupported_dtd:
    'O XML do projeto declara DTD ou entidades, o que não é aceito. Nada foi alterado.',
  malformed:
    'O XML do projeto está malformado no trecho a editar. Nada foi alterado.',
  not_found:
    'O trecho esperado não foi encontrado no XML do projeto. Nada foi alterado.',
  ambiguous:
    'Há mais de um trecho correspondente no XML do projeto. Nada foi alterado para evitar erros.',
  invalid_id: 'O identificador encontrado no XML do projeto é inválido.',
}

type Refused = { readonly ok: false; readonly refusal: XmlEditRefusal }

function refuse(
  code: XmlEditRefusalCode,
  detail: string,
  sourceCode: 'xml_layout' | null = null,
): Refused {
  return {
    ok: false,
    refusal: Object.freeze({
      code,
      sourceCode,
      message: MESSAGES[code],
      detail,
    }),
  }
}

function ok<T>(value: T): XmlEditResult<T> {
  return { ok: true, value }
}

const CANONICAL_ID = /^(?:0|[1-9][0-9]{0,15})$/
const CLOSING_TAG = /^<\/[A-Za-z_][A-Za-z0-9_.:-]{0,127}>$/
// Python `\w` on str: alphanumerics (Unicode letters/numbers) plus underscore.
const WORD_CHAR = /[\p{L}\p{N}_]/u

function validId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    CANONICAL_ID.test(id) &&
    Number(id) <= Number.MAX_SAFE_INTEGER
  )
}

function checkText(text: unknown): Refused | null {
  if (typeof text !== 'string')
    return refuse('invalid_input', 'text must be a string')
  if (text.length > MAX_XML_CHARS)
    return refuse('too_large', `text exceeds ${MAX_XML_CHARS} chars`)
  if (text.includes('<!DOCTYPE'))
    return refuse('unsupported_dtd', 'DOCTYPE declarations are refused')
  return null
}

function checkSpan(text: string, span: unknown): Refused | null {
  if (!Array.isArray(span) || span.length !== 2)
    return refuse('invalid_input', 'span must be [start, end]')
  const [a, b] = span as unknown[]
  if (!Number.isInteger(a) || !Number.isInteger(b))
    return refuse('invalid_input', 'span bounds must be integers')
  if (
    (a as number) < 0 ||
    (a as number) > (b as number) ||
    (b as number) > text.length
  ) {
    return refuse('invalid_input', 'span is outside the text')
  }
  return null
}

/** Next `<` in [from, end) that is not inside a comment or CDATA section, or -1. */
function nextMarkup(
  text: string,
  from: number,
  end: number,
  opaque?: number[][],
): number | Refused {
  let i = from
  for (;;) {
    const lt = text.indexOf('<', i)
    if (lt < 0 || lt >= end) return -1
    const close = text.startsWith('<!--', lt)
      ? '-->'
      : text.startsWith('<![CDATA[', lt)
        ? ']]>'
        : null
    if (close === null) return lt
    const c = text.indexOf(close, lt + 4)
    if (c < 0 || c + close.length > end)
      return refuse('malformed', 'unterminated comment or CDATA section')
    opaque?.push([lt, c + close.length])
    i = c + close.length
  }
}

function startsName(text: string, at: number, name: string): boolean {
  if (!text.startsWith(`<${name}`, at)) return false
  const next = text[at + 1 + name.length]
  return next === undefined || !WORD_CHAR.test(next) // Python `\b` after the name
}

function attrPattern(attr: string, id: string): RegExp {
  // Source `_is`: `\sNAME\s*=\s*(?:"V"|'V')`; id is validated digits, so no escaping is needed.
  return new RegExp(`\\s${attr}\\s*=\\s*(?:"${id}"|'${id}')`)
}

interface Found {
  readonly start: number
  readonly end: number
}

/** Elements `<name ... attr="id">...</name>` (or self-closing when `empty`) fully inside [a, b). */
function findElements(
  text: string,
  a: number,
  b: number,
  name: string,
  attr: string,
  id: string,
  empty: boolean,
): readonly Found[] | Refused {
  const pattern = attrPattern(attr, id)
  const found: Found[] = []
  let i = a
  while (found.length < 2) {
    const lt = nextMarkup(text, i, b)
    if (typeof lt !== 'number') return lt
    if (lt < 0) break
    if (!startsName(text, lt, name)) {
      i = lt + 1
      continue
    }
    const gt = text.indexOf('>', lt)
    if (gt < 0 || gt >= b)
      return refuse('malformed', `unterminated <${name}> start tag`)
    if (gt - lt > MAX_TAG_CHARS)
      return refuse(
        'too_large',
        `<${name}> start tag exceeds ${MAX_TAG_CHARS} chars`,
      )
    const attrs = text.slice(lt + 1 + name.length, gt)
    const selfClosing = attrs.endsWith('/')
    if (!pattern.test(attrs) || selfClosing !== empty) {
      i = lt + 1
      continue
    }
    if (empty) {
      found.push({ start: lt, end: gt + 1 })
      i = gt + 1
      continue
    }
    const close = findClosing(text, gt + 1, b, name)
    if (typeof close !== 'number') return close
    found.push({ start: lt, end: close })
    i = close
  }
  return found
}

/** End index of the first `</name>` after `from`, refusing nested `<name` start tags. */
function findClosing(
  text: string,
  from: number,
  b: number,
  name: string,
): number | Refused {
  const closing = `</${name}>`
  let i = from
  for (;;) {
    const lt = nextMarkup(text, i, b)
    if (typeof lt !== 'number') return lt
    if (lt < 0)
      return refuse('malformed', `<${name}> has no ${closing} inside the span`)
    if (text.startsWith(closing, lt) && lt + closing.length <= b)
      return lt + closing.length
    if (startsName(text, lt, name))
      return refuse('malformed', `nested <${name}> before ${closing}`)
    i = lt + 1
  }
}

function single(
  found: readonly Found[] | Refused,
  notFound: string,
  what: string,
): XmlEditResult<Found> {
  if (!Array.isArray(found)) return found as Refused
  const [first, second] = found as readonly Found[]
  if (first === undefined) return refuse('not_found', notFound, 'xml_layout')
  if (second !== undefined)
    return refuse('ambiguous', `more than one ${what} matches`)
  return ok(first)
}

/**
 * Source `_object_span`: the span of the `<object>` element with this id, whatever other attributes
 * its start tag carries. Refuses missing, duplicated or malformed targets.
 */
export function objectSpan(text: string, oid: string): XmlEditResult<XmlSpan> {
  const bad = checkText(text)
  if (bad) return bad
  if (!validId(oid))
    return refuse('invalid_id', 'object id must be a canonical decimal integer')
  const r = single(
    findElements(text, 0, text.length, 'object', 'id', oid, false),
    `object ${oid} not found where expected`,
    `object ${oid}`,
  )
  return r.ok ? ok(Object.freeze([r.value.start, r.value.end] as const)) : r
}

/** Last occurrence of `closing` fully inside [a, b) and outside comments/CDATA, or -1. */
function lastOutside(
  text: string,
  a: number,
  b: number,
  closing: string,
): number | Refused {
  const opaque: number[][] = []
  let i = a
  for (;;) {
    const lt = nextMarkup(text, i, b, opaque)
    if (typeof lt !== 'number') return lt
    if (lt < 0) break
    i = lt + 1
  }
  const inOpaque = (at: number): boolean => {
    let lo = 0
    let hi = opaque.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const [s, e] = opaque[mid] as [number, number]
      if (at < s) hi = mid - 1
      else if (at >= e) lo = mid + 1
      else return true
    }
    return false
  }
  let from = b - closing.length
  while (from >= a) {
    const at = text.lastIndexOf(closing, from)
    if (at < a) return -1
    if (!inOpaque(at)) return at
    from = at - 1
  }
  return -1
}

/**
 * Source `_insert_before`: insert `block` (whole lines) at the start of the line holding the last
 * `closing` tag inside `span`; for one-line XML, right before the tag itself.
 */
export function insertBefore(
  text: string,
  span: XmlSpan,
  closing: string,
  block: string,
): XmlEditResult<string> {
  const bad = checkText(text) ?? checkSpan(text, span)
  if (bad) return bad
  if (typeof closing !== 'string' || !CLOSING_TAG.test(closing)) {
    return refuse(
      'invalid_input',
      'closing must be a single closing tag like </resources>',
    )
  }
  if (typeof block !== 'string')
    return refuse('invalid_input', 'block must be a string')
  if (text.length + block.length > MAX_XML_CHARS) {
    return refuse('too_large', `result would exceed ${MAX_XML_CHARS} chars`)
  }
  const [a, b] = span
  const at = lastOutside(text, a, b, closing)
  if (typeof at !== 'number') return at
  if (at < 0)
    return refuse(
      'not_found',
      `${closing} not found where expected`,
      'xml_layout',
    )
  const nl = at > a ? text.lastIndexOf('\n', at - 1) : -1
  const line = nl >= a ? nl + 1 : at
  return ok(text.slice(0, line) + block + text.slice(line))
}

/**
 * Source `_remove` restricted to its three call-site patterns: remove the first (and only) matching
 * entry inside `span`, with the spaces/tabs before it and spaces/tabs plus one `\n` after it.
 */
export function removeEntry(
  text: string,
  span: XmlSpan,
  target: XmlRemovalTarget,
): XmlEditResult<string> {
  const bad = checkText(text) ?? checkSpan(text, span)
  if (bad) return bad
  const spec =
    target?.kind === 'component'
      ? {
          name: 'component',
          attr: 'objectid',
          id: target.objectId,
          empty: true,
        }
      : target?.kind === 'object' || target?.kind === 'part'
        ? { name: target.kind, attr: 'id', id: target.id, empty: false }
        : null
  if (spec === null) return refuse('invalid_input', 'unknown removal target')
  if (!validId(spec.id))
    return refuse('invalid_id', 'target id must be a canonical decimal integer')
  const [a, b] = span
  const r = single(
    findElements(text, a, b, spec.name, spec.attr, spec.id, spec.empty),
    'entry not found for removal',
    `<${spec.name}> ${spec.id}`,
  )
  if (!r.ok) return r
  let start = r.value.start
  while (start > a && (text[start - 1] === ' ' || text[start - 1] === '\t'))
    start--
  let end = r.value.end
  while (end < b && (text[end] === ' ' || text[end] === '\t')) end++
  if (end < b && text[end] === '\n') end++
  return ok(text.slice(0, start) + text.slice(end))
}

// Source: (?<![\w:])(?:id|objectid)\s*=\s*["'](\d+)["'] — Python `\d` also matches non-ASCII
// decimal digits, so they are captured here and refused instead of being misread.
const ID_ATTR = /(?<![\p{L}\p{N}_:])(?:id|objectid)\s*=\s*["'](\p{Nd}+)["']/gu
const ASCII_DIGITS = /^[0-9]+$/

/** Source `_max_id`: the largest `id` / `objectid` value across the supplied texts, or 0. */
export function maxId(texts: readonly string[]): XmlEditResult<number> {
  if (!Array.isArray(texts))
    return refuse('invalid_input', 'texts must be an array')
  if (texts.length > MAX_ID_TEXTS)
    return refuse('too_large', `more than ${MAX_ID_TEXTS} texts`)
  let max = 0
  for (const text of texts) {
    const bad = checkText(text)
    if (bad) return bad
    for (const m of text.matchAll(ID_ATTR)) {
      const digits = m[1] as string
      const value = ASCII_DIGITS.test(digits) ? Number(digits) : Number.NaN
      if (!Number.isSafeInteger(value))
        return refuse(
          'invalid_id',
          `id value ${digits.slice(0, 32)} is not a safe integer`,
        )
      if (value > max) max = value
    }
  }
  return ok(max)
}

/** The id the source allocates for a new object: `_max_id(texts) + 1`. */
export function nextId(texts: readonly string[]): XmlEditResult<number> {
  const r = maxId(texts)
  if (!r.ok) return r
  if (r.value + 1 > Number.MAX_SAFE_INTEGER)
    return refuse('invalid_id', 'next id would not be a safe integer')
  return ok(r.value + 1)
}
