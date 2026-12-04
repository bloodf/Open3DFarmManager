// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py
//
// Ported functions: `_layers`, `_indexes`, `_has_layer_range`, `_has_connectors`, and the
// `Package.profile` / `Package.ranges` / `Package.cut` values `_read` derives from them.
//
// This module reads nothing. Upstream `_read` opens a zip archive and pulls
// `Metadata/layer_config_ranges.xml`, `Metadata/cut_information.xml`,
// `Metadata/custom_gcode_per_layer.xml` and `Metadata/layer_heights_profile.txt` out of it. Here the
// caller supplies those bytes as data, so the caller owns the archive. Nothing is extracted, written
// or edited, and no project is modified by this module.
//
// Documented deviations from upstream, all in the refusing direction:
//
// - Upstream lets `ET.ParseError`, `TypeError` and `ValueError` escape and `_read` wraps them in
//   `ThreeMFError("bad_package", ...)`. Here every one of those becomes a typed refusal, and a
//   refusal never resolves to "unrestricted". The detail text is ours; expat's wording is not
//   reproduced.
// - Upstream has no size limit. `Bounds` caps the characters and elements accepted per document and
//   refuses with `too_large` beyond them.
// - Upstream accepts a document type declaration. Here one is refused as `bad_xml`, which also
//   removes entity declarations and entity expansion from the accepted grammar.
// - `int()` and `float()` are matched for ASCII decimal input, sign, surrounding whitespace and
//   digit-group underscores. Python also accepts Unicode decimal digits and, for `int()`, a base
//   prefix only via an explicit radix; those are refused rather than guessed. An integer outside
//   the safe range is refused as `bad_id` / `bad_plate_id` / `bad_connector_count` rather than
//   silently losing precision, because Python's `int()` is arbitrary precision.
// - Python `str.strip()` and JavaScript `String.trim()` agree on the whitespace that matters for
//   `bool(_text(zf, PROFILE).strip())`; they are not proven identical for every code point.

import { variableLayers, type LayerState } from './embedder-variable-layers'

/** `RANGES` in threemf.py. */
export const RANGES_ENTRY = 'Metadata/layer_config_ranges.xml'
/** `CUT` in threemf.py. */
export const CUT_ENTRY = 'Metadata/cut_information.xml'
/** `GCODES` in threemf.py. */
export const GCODES_ENTRY = 'Metadata/custom_gcode_per_layer.xml'
/** `PROFILE` in threemf.py. */
export const PROFILE_ENTRY = 'Metadata/layer_heights_profile.txt'
/** `PAUSE_PREFIX` in threemf.py. */
export const PAUSE_PREFIX = 'Embedder:'

export type RefusalCode =
  | 'bad_xml'
  | 'bad_id'
  | 'bad_plate_id'
  | 'bad_top_z'
  | 'bad_connector_count'
  | 'too_large'

/** A bounded success or a typed refusal. Refusals are data; this module throws nothing. */
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: RefusalCode; readonly detail: string }

function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

function refusal<T>(code: RefusalCode, detail: string): Result<T> {
  return { ok: false, code, detail }
}

export interface Bounds {
  /** Largest accepted document, in UTF-16 code units. */
  readonly maxChars?: number
  /** Largest accepted element count per document. */
  readonly maxElements?: number
}

export const DEFAULT_MAX_CHARS = 2_000_000
export const DEFAULT_MAX_ELEMENTS = 100_000

/**
 * One element, as `xml.etree.ElementTree` exposes it. `tag` is the plain local name only when the
 * element carries no namespace; a namespaced element is `{uri}local`, so an `iter('plate')` or
 * `find('plate_info')` lookup misses it exactly as upstream does. `attributes` omits `xmlns` and
 * `xmlns:*` declarations, which ElementTree also hides.
 */
export interface XmlElement {
  readonly tag: string
  readonly attributes: ReadonlyMap<string, string>
  readonly children: readonly XmlElement[]
}

/** `element.find(tag)`: the first direct child with this exact tag, or `undefined`. */
export function findChild(
  node: XmlElement,
  tag: string,
): XmlElement | undefined {
  return node.children.find((child) => child.tag === tag)
}

/** `element.iter(tag)`: this element then every descendant, in document order. */
export function* iterElements(
  node: XmlElement,
  tag: string,
): Generator<XmlElement> {
  if (node.tag === tag) yield node
  for (const child of node.children) yield* iterElements(child, tag)
}

/** `element.get(name)`: `undefined` stands for upstream's `None`. */
function attribute(node: XmlElement, name: string): string | undefined {
  return node.attributes.get(name)
}

/** `element.get(name, fallback)`. */
function attributeOr(node: XmlElement, name: string, fallback: string): string {
  return node.attributes.get(name) ?? fallback
}

// ---------------------------------------------------------------- numbers

// Python `int()` on a string: optional sign, ASCII digit groups, optional
// single underscores between digits, surrounding whitespace allowed.
const PY_INT = /^[+-]?[0-9]+(?:_[0-9]+)*$/
// Python `float()` on a string: the decimal forms plus inf/infinity/nan.
const PY_FLOAT =
  /^[+-]?(?:[0-9]+(?:_[0-9]+)*(?:\.(?:[0-9]+(?:_[0-9]+)*)?)?|\.[0-9]+(?:_[0-9]+)*)(?:[eE][+-]?[0-9]+(?:_[0-9]+)*)?$/
const PY_INF = /^[+-]?(?:inf|infinity)$/i
const PY_NAN = /^[+-]?nan$/i

function pythonInt(raw: string): number | null {
  const text = raw.trim()
  if (!PY_INT.test(text)) return null
  const value = Number(text.replaceAll('_', ''))
  return Number.isSafeInteger(value) ? value : null
}

function pythonFloat(raw: string): number | null {
  const text = raw.trim()
  if (PY_NAN.test(text)) return Number.NaN
  if (PY_INF.test(text)) return text.startsWith('-') ? -Infinity : Infinity
  if (!PY_FLOAT.test(text)) return null
  return Number(text.replaceAll('_', ''))
}

// ---------------------------------------------------------------- xml

const NAME_START = /[A-Za-z_:\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]/
const NAME_CHAR = /[-.0-9A-Za-z_:\u00B7\u00C0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]/
const WHITESPACE = /[\t\n\r ]/

class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    readonly detail: string,
  ) {
    super(detail)
    this.name = 'Refusal'
  }
}

function badXml(detail: string): Refusal {
  return new Refusal('bad_xml', detail)
}

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
])

function codePoint(digits: string, radix: number): string {
  const value = Number.parseInt(digits, radix)
  if (
    !Number.isInteger(value) ||
    value <= 0 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff)
  )
    throw badXml('character reference is out of range')
  return String.fromCodePoint(value)
}

/** Expand the five predefined entities and numeric character references. */
function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw
  let out = ''
  let index = 0
  while (index < raw.length) {
    const ampersand = raw.indexOf('&', index)
    if (ampersand === -1) {
      out += raw.slice(index)
      break
    }
    out += raw.slice(index, ampersand)
    const semicolon = raw.indexOf(';', ampersand + 1)
    if (semicolon === -1) throw badXml('unterminated entity reference')
    const body = raw.slice(ampersand + 1, semicolon)
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const digits = body.slice(2)
      if (!/^[0-9a-fA-F]+$/.test(digits))
        throw badXml('malformed character reference')
      out += codePoint(digits, 16)
    } else if (body.startsWith('#')) {
      const digits = body.slice(1)
      if (!/^[0-9]+$/.test(digits))
        throw badXml('malformed character reference')
      out += codePoint(digits, 10)
    } else {
      const named = NAMED_ENTITIES.get(body)
      if (named === undefined) throw badXml(`undefined entity: &${body};`)
      out += named
    }
    index = semicolon + 1
  }
  return out
}

interface MutableElement {
  tag: string
  attributes: Map<string, string>
  children: MutableElement[]
}

function readName(text: string, start: number): [string, number] {
  const first = text[start]
  if (first === undefined || !NAME_START.test(first))
    throw badXml('expected an element or attribute name')
  let index = start + 1
  while (index < text.length && NAME_CHAR.test(text[index] as string)) index++
  return [text.slice(start, index), index]
}

function skipWhitespace(text: string, start: number): [boolean, number] {
  let index = start
  while (index < text.length && WHITESPACE.test(text[index] as string)) index++
  return [index > start, index]
}

/**
 * Expand a raw name to ElementTree's tag form. An unprefixed name takes the default namespace when
 * one is in scope; a prefixed name must have a bound prefix. An unprefixed *attribute* never takes
 * the default namespace, which is why attributes are resolved separately.
 */
function resolveTag(rawName: string, scope: Map<string, string>): string {
  const colon = rawName.indexOf(':')
  if (colon === -1) {
    const uri = scope.get('')
    return uri !== undefined && uri !== '' ? `{${uri}}${rawName}` : rawName
  }
  const prefix = rawName.slice(0, colon)
  const uri = scope.get(prefix)
  if (uri === undefined) throw badXml(`unbound namespace prefix: ${prefix}`)
  return `{${uri}}${rawName.slice(colon + 1)}`
}

/**
 * `ET.fromstring`, narrowed to the grammar these metadata files use. Throws `Refusal` rather than
 * `ParseError`; `parseXml` is the only caller that converts it.
 */
function parseDocument(text: string, bounds: Bounds): XmlElement {
  const maxChars = bounds.maxChars ?? DEFAULT_MAX_CHARS
  const maxElements = bounds.maxElements ?? DEFAULT_MAX_ELEMENTS
  if (text.length > maxChars)
    throw new Refusal(
      'too_large',
      `${text.length} characters exceed the ${maxChars} character limit`,
    )

  const root: MutableElement = { tag: '', attributes: new Map(), children: [] }
  const stack: MutableElement[] = [root]
  const scopes: Map<string, string>[] = [new Map()]
  let elements = 0
  let sawRoot = false
  let index = 0

  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open === -1) {
      const rest = text.slice(index)
      if (stack.length > 1) throw badXml('unclosed element')
      if (rest.trim() !== '') throw badXml('junk after the document element')
      break
    }
    const before = text.slice(index, open)
    if (before !== '') {
      if (stack.length > 1) {
        if (before.includes(']]>'))
          throw badXml('"]]>" must not appear in character data')
        decodeEntities(before)
      } else if (before.trim() !== '')
        throw badXml(
          sawRoot
            ? 'junk after the document element'
            : 'text outside the document element',
        )
    }

    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4)
      if (end === -1) throw badXml('unterminated comment')
      index = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9)
      if (end === -1) throw badXml('unterminated CDATA section')
      index = end + 3
      continue
    }
    if (text.startsWith('<?', open)) {
      const end = text.indexOf('?>', open + 2)
      if (end === -1) throw badXml('unterminated processing instruction')
      index = end + 2
      continue
    }
    if (text.startsWith('<!', open))
      throw badXml('document type declarations are not accepted')

    if (text.startsWith('</', open)) {
      const [name, afterName] = readName(text, open + 2)
      const [, afterSpace] = skipWhitespace(text, afterName)
      if (text[afterSpace] !== '>') throw badXml('malformed end tag')
      const current = stack[stack.length - 1]
      // The scope pushed with the open element also governs its end tag.
      const tag = resolveTag(
        name,
        scopes[scopes.length - 1] as Map<string, string>,
      )
      if (stack.length === 1 || current?.tag !== tag)
        throw badXml(`mismatched end tag: ${name}`)
      stack.pop()
      scopes.pop()
      index = afterSpace + 1
      continue
    }

    if (sawRoot && stack.length === 1)
      throw badXml('more than one document element')
    const [rawName, afterName] = readName(text, open + 1)
    const declared = new Map<string, string>()
    const rawAttributes: [string, string][] = []
    let cursor = afterName
    let selfClosing = false
    for (;;) {
      const [spaced, afterSpace] = skipWhitespace(text, cursor)
      cursor = afterSpace
      if (text.startsWith('/>', cursor)) {
        selfClosing = true
        cursor += 2
        break
      }
      if (text[cursor] === '>') {
        cursor += 1
        break
      }
      if (cursor >= text.length) throw badXml('unterminated start tag')
      if (!spaced) throw badXml('expected whitespace before an attribute')
      const [attrName, afterAttr] = readName(text, cursor)
      const [, beforeEquals] = skipWhitespace(text, afterAttr)
      if (text[beforeEquals] !== '=')
        throw badXml('expected "=" after an attribute')
      const [, afterEquals] = skipWhitespace(text, beforeEquals + 1)
      const quote = text[afterEquals]
      if (quote !== '"' && quote !== "'")
        throw badXml('attribute values must be quoted')
      const close = text.indexOf(quote, afterEquals + 1)
      if (close === -1) throw badXml('unterminated attribute value')
      const rawValue = text.slice(afterEquals + 1, close)
      if (rawValue.includes('<'))
        throw badXml('"<" is not allowed in an attribute value')
      if (attrName === 'xmlns' || attrName.startsWith('xmlns:')) {
        const prefix = attrName === 'xmlns' ? '' : attrName.slice(6)
        if (declared.has(prefix))
          throw badXml(`duplicate namespace declaration: ${attrName}`)
        declared.set(prefix, decodeEntities(rawValue))
      } else rawAttributes.push([attrName, decodeEntities(rawValue)])
      cursor = close + 1
    }

    if (++elements > maxElements)
      throw new Refusal('too_large', `more than ${maxElements} elements`)

    const scope = new Map(scopes[scopes.length - 1])
    for (const [prefix, uri] of declared) scope.set(prefix, uri)
    const tag = resolveTag(rawName, scope)

    const attributes = new Map<string, string>()
    for (const [attrName, value] of rawAttributes) {
      const attrColon = attrName.indexOf(':')
      let key = attrName
      if (attrColon !== -1) {
        const uri = scope.get(attrName.slice(0, attrColon))
        if (uri === undefined)
          throw badXml(
            `unbound namespace prefix: ${attrName.slice(0, attrColon)}`,
          )
        key = `{${uri}}${attrName.slice(attrColon + 1)}`
      }
      if (attributes.has(key)) throw badXml(`duplicate attribute: ${attrName}`)
      attributes.set(key, value)
    }

    const element: MutableElement = { tag, attributes, children: [] }
    stack[stack.length - 1]?.children.push(element)
    if (stack.length === 1) sawRoot = true
    if (!selfClosing) {
      stack.push(element)
      scopes.push(scope)
    }
    index = cursor
  }

  if (stack.length > 1) throw badXml('unclosed element')
  const document = root.children[0]
  if (document === undefined) throw badXml('no document element')
  return document
}

/**
 * Parse a metadata document. `bad_xml` covers every well-formedness failure; `too_large` covers the
 * `Bounds` guard. This is the one exported entry point that can refuse on syntax alone.
 */
export function parseXml(
  text: string,
  bounds: Bounds = {},
): Result<XmlElement> {
  try {
    return ok(parseDocument(text, bounds))
  } catch (error) {
    if (error instanceof Refusal) return refusal(error.code, error.detail)
    throw error
  }
}

// ---------------------------------------------------------------- _indexes

/** `_indexes(text, child_test)`'s `child_test`, returning a refusal instead of raising. */
export type ChildTest = (object: XmlElement) => Result<boolean>

/**
 * `_indexes`: the model object indexes whose `<object>` passes `childTest`.
 *
 * Upstream's generator evaluates `child_test(o)` before `int(o.get("id"))`, so an `<object>` that
 * fails the test never has its `id` parsed and cannot raise. That order is kept. Indexes are
 * deduplicated; a set carries no order.
 */
export function extractIndexes(
  text: string,
  childTest: ChildTest,
  bounds: Bounds = {},
): Result<ReadonlySet<number>> {
  if (!text) return ok(new Set<number>())
  const parsed = parseXml(text, bounds)
  if (!parsed.ok) return parsed
  const indexes = new Set<number>()
  for (const object of iterElements(parsed.value, 'object')) {
    const passes = childTest(object)
    if (!passes.ok) return passes
    if (!passes.value) continue
    const raw = attribute(object, 'id')
    const id = raw === undefined ? null : pythonInt(raw)
    if (id === null)
      return refusal(
        'bad_id',
        raw === undefined
          ? 'an <object> has no id attribute'
          : `object id is not an integer: ${raw}`,
      )
    indexes.add(id)
  }
  return ok(indexes)
}

// ---------------------------------------------------------------- _has_layer_range

/** `_has_layer_range`: any `<option opt_key="layer_height">` at any depth under the object. */
export function hasLayerRange(object: XmlElement): Result<boolean> {
  for (const option of iterElements(object, 'option'))
    if (attribute(option, 'opt_key') === 'layer_height') return ok(true)
  return ok(false)
}

// ---------------------------------------------------------------- _has_connectors

/**
 * `_has_connectors`: a direct `<connectors>` child, or a direct `<cut_id>` whose
 * `connectors_cnt` is above zero.
 *
 * Upstream's `or` short-circuits, so `connectors_cnt` is only parsed when there is no
 * `<connectors>` child. A missing `connectors_cnt` defaults to `"0"`.
 */
export function hasConnectors(object: XmlElement): Result<boolean> {
  if (findChild(object, 'connectors') !== undefined) return ok(true)
  const cutId = findChild(object, 'cut_id')
  if (cutId === undefined) return ok(false)
  const raw = attributeOr(cutId, 'connectors_cnt', '0')
  const count = pythonInt(raw)
  if (count === null)
    return refusal(
      'bad_connector_count',
      `connectors_cnt is not an integer: ${raw}`,
    )
  return ok(count > 0)
}

// ---------------------------------------------------------------- _layers

/** `_layers`' `Layer`. */
export interface Layer {
  readonly plate: number
  readonly topZ: number
  readonly type: string
  readonly extra: string
  readonly gcode: string
  readonly embedder: boolean
}

/**
 * `_layers`: every `<layer top_z="...">` under every `<plate>`, in document order.
 *
 * Kept behaviours: only the empty string short-circuits, so a blank-but-present document is a
 * `bad_xml` refusal; `<plate_info>` supplies the plate id and defaults to 1 only when the element
 * is absent, so a `<plate_info>` without `id` is a `bad_plate_id` refusal; a `<layer>` without
 * `top_z` is skipped, while `top_z=""` is a `bad_top_z` refusal; `plate.iter('layer')` is deep, so
 * a nested `<plate>` contributes its layers once per enclosing plate.
 */
export function extractLayers(
  text: string,
  bounds: Bounds = {},
): Result<readonly Layer[]> {
  if (!text) return ok([])
  const parsed = parseXml(text, bounds)
  if (!parsed.ok) return parsed
  const layers: Layer[] = []
  for (const plate of iterElements(parsed.value, 'plate')) {
    const info = findChild(plate, 'plate_info')
    let plateId = 1
    if (info !== undefined) {
      const raw = attribute(info, 'id')
      const id = raw === undefined ? null : pythonInt(raw)
      if (id === null)
        return refusal(
          'bad_plate_id',
          raw === undefined
            ? '<plate_info> has no id attribute'
            : `plate id is not an integer: ${raw}`,
        )
      plateId = id
    }
    for (const layer of iterElements(plate, 'layer')) {
      const rawTopZ = attribute(layer, 'top_z')
      if (rawTopZ === undefined) continue
      const extra = attributeOr(layer, 'extra', '')
      const topZ = pythonFloat(rawTopZ)
      if (topZ === null)
        return refusal('bad_top_z', `top_z is not a number: ${rawTopZ}`)
      layers.push({
        plate: plateId,
        topZ,
        type: attributeOr(layer, 'type', ''),
        extra,
        gcode: attributeOr(layer, 'gcode', ''),
        embedder: extra.startsWith(PAUSE_PREFIX),
      })
    }
  }
  return ok(layers)
}

// ---------------------------------------------------------------- observation

/** One archive entry supplied by the caller. `present: false` means the entry is not in the package. */
export interface EntrySnapshot {
  readonly present: boolean
  readonly text: string
}

/**
 * The bounded model-settings snapshot. `_read` resolves each entry to its text when the name is in
 * the archive and `""` otherwise; `observeEditConstraints` does the same.
 */
export interface ModelSettingsSnapshot {
  readonly layerConfigRanges: EntrySnapshot
  readonly cutInformation: EntrySnapshot
  readonly customGcodePerLayer: EntrySnapshot
  readonly layerHeightsProfile: EntrySnapshot
  /** `model_settings` object id to the 1-based `ModelObject.index` that layer ranges and cut info key on. */
  readonly objectIndexes: ReadonlyMap<string, number>
}

/**
 * `absent`: the entry is not in the package. `empty`: present with no characters. `parsed`:
 * well-formed and read. `malformed`: refused, so nothing was read.
 */
export type SourceStatus = 'absent' | 'empty' | 'parsed' | 'malformed'

export interface SourceObservation {
  readonly entry: string
  readonly present: boolean
  readonly status: SourceStatus
  readonly detail: string | null
}

export interface LayersObservation extends SourceObservation {
  readonly layers: readonly Layer[]
}

export interface IndexesObservation extends SourceObservation {
  readonly indexes: ReadonlySet<number>
}

/** `present`: the restriction is recorded. `absent`: known not to be recorded. `unknown`: not determinable. */
export type Constraint = 'present' | 'absent' | 'unknown'

export interface ObjectConstraints {
  readonly objectId: string
  /** `null` when `model_settings` does not list the object. */
  readonly index: number | null
  readonly layerRange: Constraint
  readonly cutConnectors: Constraint
}

/**
 * `restricted`: at least one restriction is recorded. `unknown`: nothing is recorded but something
 * could not be read, so the project must not be treated as editable. `unrestricted`: every source
 * was read and no restriction applies to any listed object.
 */
export type Verdict = 'restricted' | 'unknown' | 'unrestricted'

export interface EditConstraints {
  /** `PROFILE in names and bool(_text(zf, PROFILE).strip())`. */
  readonly profile: boolean
  readonly customGcode: LayersObservation
  readonly layerRanges: IndexesObservation
  readonly cutInformation: IndexesObservation
  readonly objects: readonly ObjectConstraints[]
  /** Layers whose `extra` starts with `PAUSE_PREFIX`. An observation only; see below. */
  readonly existingEmbedderPauses: number
  readonly verdict: Verdict
}

function entryText(entry: EntrySnapshot): string {
  return entry.present ? entry.text : ''
}

function sourceStatus(entry: EntrySnapshot, text: string): SourceStatus {
  if (!entry.present) return 'absent'
  return text === '' ? 'empty' : 'parsed'
}

function observeLayers(
  entry: EntrySnapshot,
  bounds: Bounds,
): LayersObservation {
  const text = entryText(entry)
  const base = {
    entry: GCODES_ENTRY,
    present: entry.present,
    status: sourceStatus(entry, text),
  }
  const extracted = extractLayers(text, bounds)
  if (!extracted.ok)
    return {
      ...base,
      status: 'malformed',
      detail: `${extracted.code}: ${extracted.detail}`,
      layers: [],
    }
  return { ...base, detail: null, layers: extracted.value }
}

function observeIndexes(
  name: string,
  entry: EntrySnapshot,
  childTest: ChildTest,
  bounds: Bounds,
): IndexesObservation {
  const text = entryText(entry)
  const base = {
    entry: name,
    present: entry.present,
    status: sourceStatus(entry, text),
  }
  const extracted = extractIndexes(text, childTest, bounds)
  if (!extracted.ok)
    return {
      ...base,
      status: 'malformed',
      detail: `${extracted.code}: ${extracted.detail}`,
      indexes: new Set<number>(),
    }
  return { ...base, detail: null, indexes: extracted.value }
}

/**
 * Read the edit-eligibility constraints a project records, from a snapshot the caller supplies.
 *
 * `existingEmbedderPauses` is reported but does not feed `verdict`: upstream reads `_layers` to
 * rewrite `custom_gcode_per_layer.xml`, not to decide whether a project may be edited, so treating
 * an existing pause as a restriction would claim more than the source supports.
 */
export function observeEditConstraints(
  snapshot: ModelSettingsSnapshot,
  bounds: Bounds = {},
): EditConstraints {
  const profileEntry = snapshot.layerHeightsProfile
  const profile = profileEntry.present && profileEntry.text.trim() !== ''

  const customGcode = observeLayers(snapshot.customGcodePerLayer, bounds)
  const layerRanges = observeIndexes(
    RANGES_ENTRY,
    snapshot.layerConfigRanges,
    hasLayerRange,
    bounds,
  )
  const cutInformation = observeIndexes(
    CUT_ENTRY,
    snapshot.cutInformation,
    hasConnectors,
    bounds,
  )

  const state: LayerState = {
    profile,
    objects: new Map(
      [...snapshot.objectIndexes].map(([objectId, index]) => [
        objectId,
        { index },
      ]),
    ),
    ranges: layerRanges.indexes,
  }

  const objects: ObjectConstraints[] = [...snapshot.objectIndexes].map(
    ([objectId, index]) => ({
      objectId,
      index,
      layerRange: layerRangeConstraint(state, layerRanges, objectId),
      cutConnectors: cutConstraint(cutInformation, index),
    }),
  )

  return {
    profile,
    customGcode,
    layerRanges,
    cutInformation,
    objects,
    existingEmbedderPauses: customGcode.layers.filter((layer) => layer.embedder)
      .length,
    verdict: verdictOf(objects, [customGcode, layerRanges, cutInformation]),
  }
}

/**
 * `Package.variable_layers` reads `self.profile or self.objects[object_id].index in self.ranges`.
 * The profile short-circuits ahead of `self.ranges`, so a malformed ranges file still yields
 * `present` when a profile exists. The decision itself is the existing `variableLayers`.
 */
function layerRangeConstraint(
  state: LayerState,
  layerRanges: IndexesObservation,
  objectId: string,
): Constraint {
  if (state.profile) return 'present'
  if (layerRanges.status === 'malformed') return 'unknown'
  if (!state.objects.has(objectId)) return 'unknown'
  return variableLayers(state, objectId) ? 'present' : 'absent'
}

/** `Package.has_cut_connectors` reads `self.objects[object_id].index in self.cut`, with no profile. */
function cutConstraint(
  cutInformation: IndexesObservation,
  index: number,
): Constraint {
  if (cutInformation.status === 'malformed') return 'unknown'
  if (!Number.isSafeInteger(index)) return 'unknown'
  return cutInformation.indexes.has(index) ? 'present' : 'absent'
}

function verdictOf(
  objects: readonly ObjectConstraints[],
  sources: readonly SourceObservation[],
): Verdict {
  if (
    objects.some(
      (object) =>
        object.layerRange === 'present' || object.cutConnectors === 'present',
    )
  )
    return 'restricted'
  // No listed object means no object's eligibility was observed, so nothing may be claimed.
  if (objects.length === 0) return 'unknown'
  if (
    sources.some((source) => source.status === 'malformed') ||
    objects.some(
      (object) =>
        object.layerRange === 'unknown' || object.cutConnectors === 'unknown',
    )
  )
    return 'unknown'
  return 'unrestricted'
}
