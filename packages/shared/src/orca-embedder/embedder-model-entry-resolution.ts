// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Source: src/embedder/threemf.py (_main_name, _resolve, _parse_model with _walk/_mesh,
// the model-loading loop at the top of _read) and src/embedder/geometry.py (from_3mf).
//
// Deviation from source: no ZIP or filesystem I/O. Callers supply an explicit
// snapshot of package entry names and the decoded text of the documents that
// must be read (`_rels/.rels` and model files). Whole documents are checked for
// well-formedness before walking, DOCTYPE declarations are refused, resolved
// entries with traversal segments are refused, and cyclic component references
// among loaded models are refused. This is not a complete 3MF package loader.

import type { Matrix4 } from './embedder-frames.ts'

export type { Matrix4 }

export const CORE_URI =
  'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
export const PROD_URI =
  'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
export const RELS_ENTRY = '_rels/.rels'
export const DEFAULT_MODEL_ENTRY = '3D/3dmodel.model'
const UNIT = 'millimeter'
const IDENTITY: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

export const MODEL_ENTRY_LIMITS = {
  maxEntryNames: 65_536,
  maxDocumentLength: 64 * 1024 * 1024,
  maxElements: 4_000_000,
  maxDepth: 128,
  maxCoordinates: 9_000_000,
  maxIndices: 9_000_000,
} as const

/** Package entry names plus the decoded UTF-8 text of documents the caller already read. */
export interface ModelPackageSnapshot {
  readonly names: readonly string[]
  readonly documents: ReadonlyMap<string, string>
}

export type ModelEntryRefusalCode =
  | 'no_model'
  | 'missing_model_file'
  | 'bad_xml'
  | 'bad_unit'
  | 'bad_mesh'
  | 'unsafe_entry'
  | 'document_not_supplied'
  | 'cyclic_reference'
  | 'limit_exceeded'
  | 'invalid_snapshot'

export interface ModelEntryRefusal {
  readonly ok: false
  readonly code: ModelEntryRefusalCode
  /** Entry the refusal is about, when one applies. */
  readonly entry: string | null
  /** Source-style English detail for logs. */
  readonly detail: string
  /** Accessible pt-BR message for people. */
  readonly message: string
}

export type ModelEntryResult<T> =
  ({ readonly ok: true } & T) | ModelEntryRefusal

export interface ModelMesh {
  /** float32-rounded x y z triples, object-local millimeters. */
  readonly positions: readonly number[]
  /** uint32 vertex indices, three per triangle. */
  readonly indices: readonly number[]
  /** [minX, minY, minZ, maxX, maxY, maxZ]; empty for a mesh without vertices. */
  readonly bbox: readonly number[]
}

export interface ModelComponent {
  /** Resolved package entry holding the referenced object. */
  readonly file: string
  readonly objectId: string | null
  readonly transform: Matrix4
  /** True when the component carried a p:path attribute, even an empty one. */
  readonly hasPath: boolean
}

export interface ModelObject {
  readonly mesh: ModelMesh | null
  readonly components: readonly ModelComponent[]
}

export interface ModelItem {
  readonly objectId: string | null
  readonly transform: Matrix4
  readonly printable: boolean
}

export interface ParsedModel {
  /** Last definition wins for duplicate ids; insertion position is the first one. */
  readonly objects: ReadonlyMap<string | null, ModelObject>
  readonly items: readonly ModelItem[]
  /** Object ids in document order, duplicates kept as the source does. */
  readonly order: readonly (string | null)[]
}

export interface ResolvedModelEntries {
  readonly main: string
  /** Main model first, then component files in first-reference order. */
  readonly models: ReadonlyMap<string, ParsedModel>
}

const MESSAGES: Record<ModelEntryRefusalCode, string> = {
  no_model: 'O projeto não contém um modelo 3D.',
  missing_model_file:
    'O projeto referencia um arquivo de modelo que não existe.',
  bad_xml: 'Um arquivo de modelo do projeto está com XML inválido.',
  bad_unit: 'Somente projetos em milímetros são suportados.',
  bad_mesh: 'Um objeto do projeto tem triângulos fora dos seus vértices.',
  unsafe_entry: 'O projeto referencia um caminho inseguro fora do pacote.',
  document_not_supplied:
    'O conteúdo de um arquivo necessário do projeto não foi fornecido.',
  cyclic_reference: 'O projeto contém referências circulares entre objetos.',
  limit_exceeded: 'O projeto excede os limites de leitura permitidos.',
  invalid_snapshot: 'Os dados do projeto fornecidos são inválidos.',
}

class Refusal extends Error {
  constructor(
    readonly code: ModelEntryRefusalCode,
    readonly entry: string | null,
    readonly detail: string,
  ) {
    super(detail)
  }
}

function refusal(error: Refusal): ModelEntryRefusal {
  return {
    ok: false,
    code: error.code,
    entry: error.entry,
    detail: error.detail,
    message: MESSAGES[error.code],
  }
}

function run<T>(body: () => T): ModelEntryResult<T> {
  try {
    return { ok: true, ...body() }
  } catch (error) {
    if (error instanceof Refusal) return refusal(error)
    throw error
  }
}

// ---------------------------------------------------------------- snapshot

function nameSet(snapshot: ModelPackageSnapshot): ReadonlySet<string> {
  const { names, documents } = snapshot as Partial<ModelPackageSnapshot>
  if (!Array.isArray(names) || !(documents instanceof Map))
    throw new Refusal(
      'invalid_snapshot',
      null,
      'snapshot needs names and documents',
    )
  if (names.length > MODEL_ENTRY_LIMITS.maxEntryNames)
    throw new Refusal('limit_exceeded', null, 'too many package entries')
  for (const name of names) {
    if (typeof name !== 'string')
      throw new Refusal('invalid_snapshot', null, 'entry names must be strings')
  }
  return new Set(names)
}

function documentText(snapshot: ModelPackageSnapshot, name: string): string {
  const text = snapshot.documents.get(name)
  if (typeof text !== 'string')
    throw new Refusal('document_not_supplied', name, name)
  if (text.length > MODEL_ENTRY_LIMITS.maxDocumentLength)
    throw new Refusal('limit_exceeded', name, `${name}: document too large`)
  return text
}

function assertSafeEntry(name: string): void {
  const unsafe =
    name.length === 0 ||
    name.includes('\0') ||
    name.includes('\\') ||
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name) ||
    name.split('/').some((part) => part === '..' || part === '.')
  if (unsafe) throw new Refusal('unsafe_entry', name, name)
}

/** Python urllib.parse.unquote: decodes %XX runs as UTF-8, leaves invalid escapes. */
function unquote(value: string): string {
  if (!value.includes('%')) return value
  const decoder = new TextDecoder('utf-8', { fatal: false })
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = new Uint8Array(run.length / 3)
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16)
    return decoder.decode(bytes)
  })
}

// ---------------------------------------------------------------- _main_name / _resolve

function mainName(
  snapshot: ModelPackageSnapshot,
  names: ReadonlySet<string>,
): string {
  const rels = names.has(RELS_ENTRY) ? documentText(snapshot, RELS_ENTRY) : ''
  const match = /Target="\/?([^"]+\.model)"/.exec(rels)
  const name = match ? match[1]! : DEFAULT_MODEL_ENTRY
  assertSafeEntry(name)
  if (!names.has(name))
    throw new Refusal('no_model', null, 'no 3D model in the project')
  return name
}

function resolve(
  pathAttr: string | null,
  current: string,
  names: ReadonlySet<string>,
): string {
  if (!pathAttr) return current
  let name = pathAttr.replace(/^\/+/, '')
  assertSafeEntry(name)
  const unquoted = unquote(name)
  if (!names.has(name) && names.has(unquoted)) {
    assertSafeEntry(unquoted)
    name = unquoted
  }
  if (!names.has(name)) throw new Refusal('missing_model_file', name, name)
  return name
}

/** Port of _main_name: the model named by `_rels/.rels`, else `3D/3dmodel.model`. */
export function resolveMainModelEntry(
  snapshot: ModelPackageSnapshot,
): ModelEntryResult<{ readonly name: string }> {
  return run(() => ({ name: mainName(snapshot, nameSet(snapshot)) }))
}

/** Port of _resolve: a component p:path relative to the package root, or the current file. */
export function resolveModelReference(
  pathAttr: string | null,
  current: string,
  names: readonly string[],
): ModelEntryResult<{ readonly name: string }> {
  return run(() => {
    if (names.length > MODEL_ENTRY_LIMITS.maxEntryNames)
      throw new Refusal('limit_exceeded', null, 'too many package entries')
    return { name: resolve(pathAttr, current, new Set(names)) }
  })
}

// ---------------------------------------------------------------- XML events

interface XmlEvent {
  readonly end: boolean
  /** Clark notation: `{uri}local` or `local`. */
  readonly tag: string
  /** Attribute keys in Clark notation; namespace declarations excluded. */
  readonly attrs: ReadonlyMap<string, string>
}

const NAME = /^[A-Za-z_À-￿][\w.\-·À-￿]*$/
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

function badXml(entry: string, detail: string): Refusal {
  return new Refusal('bad_xml', entry, `${entry}: ${detail}`)
}

function decodeEntities(raw: string, entry: string): string {
  return raw.replace(/&([^;&]*);|&/g, (whole, body: string | undefined) => {
    if (body === undefined)
      throw badXml(entry, 'not well-formed (invalid token)')
    if (body === 'amp') return '&'
    if (body === 'lt') return '<'
    if (body === 'gt') return '>'
    if (body === 'quot') return '"'
    if (body === 'apos') return "'"
    const code = /^#x[0-9A-Fa-f]{1,6}$/.test(body)
      ? Number.parseInt(body.slice(2), 16)
      : /^#[0-9]{1,7}$/.test(body)
        ? Number.parseInt(body.slice(1), 10)
        : -1
    if (code < 0) throw badXml(entry, `undefined entity ${whole}`)
    const legal =
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    if (!legal) throw badXml(entry, 'reference to invalid character number')
    return String.fromCodePoint(code)
  })
}

function splitName(qname: string, entry: string): [string | null, string] {
  const parts = qname.split(':')
  if (parts.length > 2 || !parts.every((part) => NAME.test(part)))
    throw badXml(entry, 'not well-formed (invalid token)')
  return parts.length === 2 ? [parts[0]!, parts[1]!] : [null, parts[0]!]
}

function lookup(
  scopes: readonly ReadonlyMap<string, string>[],
  prefix: string,
): string | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const uri = scopes[i]!.get(prefix)
    if (uri !== undefined) return uri
  }
  return undefined
}

function clark(uri: string | undefined, local: string): string {
  return uri ? `{${uri}}${local}` : local
}

/** Whole-document, namespace-aware well-formedness check producing ElementTree-like start/end events. */
function xmlEvents(source: string, entry: string): XmlEvent[] {
  const text = source.replace(/\r\n?/g, '\n').replace(/^﻿/, '')
  const events: XmlEvent[] = []
  const stack: {
    qname: string
    tag: string
    attrs: ReadonlyMap<string, string>
  }[] = []
  const scopes: ReadonlyMap<string, string>[] = [new Map([['xml', XML_NS]])]
  let pos = 0
  let rootSeen = false
  let elements = 0
  const checkText = (chunk: string): void => {
    if (stack.length === 0 && chunk.trim() !== '')
      throw badXml(
        entry,
        rootSeen ? 'junk after document element' : 'syntax error',
      )
    decodeEntities(chunk, entry)
  }
  while (pos < text.length) {
    const lt = text.indexOf('<', pos)
    if (lt < 0) {
      checkText(text.slice(pos))
      break
    }
    checkText(text.slice(pos, lt))
    if (text.startsWith('<?', lt)) {
      const close = text.indexOf('?>', lt + 2)
      if (close < 0) throw badXml(entry, 'unclosed token')
      if (/^<\?xml[\s?]/i.test(text.slice(lt, lt + 6)) && lt !== 0)
        throw badXml(entry, 'XML or text declaration not at start of entity')
      pos = close + 2
    } else if (text.startsWith('<!--', lt)) {
      const close = text.indexOf('-->', lt + 4)
      if (close < 0) throw badXml(entry, 'unclosed token')
      pos = close + 3
    } else if (text.startsWith('<![CDATA[', lt)) {
      const close = text.indexOf(']]>', lt + 9)
      if (stack.length === 0 || close < 0)
        throw badXml(entry, 'not well-formed (invalid token)')
      pos = close + 3
    } else if (text.startsWith('<!', lt)) {
      throw badXml(entry, 'DOCTYPE and markup declarations are not accepted')
    } else if (text.startsWith('</', lt)) {
      const close = text.indexOf('>', lt + 2)
      if (close < 0) throw badXml(entry, 'unclosed token')
      const qname = text.slice(lt + 2, close).trimEnd()
      const open = stack.pop()
      if (!open || open.qname !== qname) throw badXml(entry, 'mismatched tag')
      scopes.pop()
      events.push({ end: true, tag: open.tag, attrs: open.attrs })
      pos = close + 1
    } else {
      if (rootSeen && stack.length === 0)
        throw badXml(entry, 'junk after document element')
      if (
        ++elements > MODEL_ENTRY_LIMITS.maxElements ||
        stack.length >= MODEL_ENTRY_LIMITS.maxDepth
      )
        throw new Refusal(
          'limit_exceeded',
          entry,
          `${entry}: too many or too deeply nested elements`,
        )
      pos = startTag(text, lt, entry, stack, scopes, events)
      rootSeen = true
    }
  }
  if (stack.length > 0 || !rootSeen)
    throw badXml(entry, rootSeen ? 'unclosed token' : 'no element found')
  return events
}

function startTag(
  text: string,
  lt: number,
  entry: string,
  stack: { qname: string; tag: string; attrs: ReadonlyMap<string, string> }[],
  scopes: ReadonlyMap<string, string>[],
  events: XmlEvent[],
): number {
  const nameAt = /[^\s/>=<"']+/y
  nameAt.lastIndex = lt + 1
  const qname = nameAt.exec(text)?.[0]
  if (!qname) throw badXml(entry, 'not well-formed (invalid token)')
  let i = lt + 1 + qname.length
  const raw: [string, string][] = []
  let selfClosing = false
  for (;;) {
    const spaced = /\s/.test(text[i] ?? '')
    while (/\s/.test(text[i] ?? '')) i++
    if (text[i] === '>') {
      i++
      break
    }
    if (text.startsWith('/>', i)) {
      selfClosing = true
      i += 2
      break
    }
    nameAt.lastIndex = i
    const attr = nameAt.exec(text)?.[0]
    if (!attr || !spaced) throw badXml(entry, 'not well-formed (invalid token)')
    i += attr.length
    while (/\s/.test(text[i] ?? '')) i++
    if (text[i] !== '=') throw badXml(entry, 'not well-formed (invalid token)')
    i++
    while (/\s/.test(text[i] ?? '')) i++
    const quote = text[i]
    if (quote !== '"' && quote !== "'")
      throw badXml(entry, 'not well-formed (invalid token)')
    const end = text.indexOf(quote, i + 1)
    if (end < 0) throw badXml(entry, 'unclosed token')
    const value = text.slice(i + 1, end)
    if (value.includes('<'))
      throw badXml(entry, 'not well-formed (invalid token)')
    if (raw.some(([name]) => name === attr))
      throw badXml(entry, 'duplicate attribute')
    raw.push([attr, decodeEntities(value.replace(/[\t\n]/g, ' '), entry)])
    i = end + 1
  }
  const scope = new Map<string, string>()
  for (const [name, value] of raw) {
    if (name === 'xmlns') scope.set('', value)
    else if (name.startsWith('xmlns:'))
      scope.set(splitName(name, entry)[1], value)
  }
  scopes.push(scope)
  const [prefix, local] = splitName(qname, entry)
  const uri = lookup(scopes, prefix ?? '')
  if (prefix !== null && uri === undefined)
    throw badXml(entry, 'unbound prefix')
  const attrs = new Map<string, string>()
  for (const [name, value] of raw) {
    if (name === 'xmlns' || name.startsWith('xmlns:')) continue
    const [attrPrefix, attrLocal] = splitName(name, entry)
    const attrUri = attrPrefix === null ? undefined : lookup(scopes, attrPrefix)
    if (attrPrefix !== null && attrUri === undefined)
      throw badXml(entry, 'unbound prefix')
    const key = clark(attrUri, attrLocal)
    if (attrs.has(key)) throw badXml(entry, 'duplicate attribute')
    attrs.set(key, value)
  }
  const tag = clark(uri, local)
  events.push({ end: false, tag, attrs })
  if (selfClosing) {
    scopes.pop()
    events.push({ end: true, tag, attrs })
  } else {
    stack.push({ qname, tag, attrs })
  }
  return i
}

// ---------------------------------------------------------------- _parse_model / _walk / _mesh

const PY_FLOAT =
  /^[+-]?(?:(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?|inf(?:inity)?|nan)$/i

function pyFloat(value: string | undefined, entry: string): number {
  const text = value?.trim()
  if (text === undefined || !PY_FLOAT.test(text))
    throw badXml(
      entry,
      `could not convert string to float: ${JSON.stringify(value ?? null)}`,
    )
  const bare = text.replace(/_/g, '').toLowerCase()
  if (bare.endsWith('nan')) return Number.NaN
  if (bare.endsWith('inf') || bare.endsWith('infinity'))
    return bare.startsWith('-') ? -Infinity : Infinity
  return Number(bare)
}

function uint32(value: string | undefined, entry: string): number {
  const text = value?.trim()
  if (text === undefined || !/^[+-]?\d(?:_?\d)*$/.test(text))
    throw badXml(
      entry,
      `invalid literal for int(): ${JSON.stringify(value ?? null)}`,
    )
  const n = Number(text.replace(/_/g, ''))
  if (!(n >= 0 && n <= 0xffff_ffff))
    throw badXml(entry, 'unsigned int is out of range')
  return n === 0 ? 0 : n
}

/** Port of geometry.from_3mf: column-by-column 3MF transform to a row-major 4x4 matrix. */
function from3mf(text: string | undefined, entry: string): Matrix4 {
  if (!text || !text.trim()) return IDENTITY
  const a = text
    .trim()
    .split(/\s+/)
    .map((part) => pyFloat(part, entry))
  if (a.length !== 12) throw badXml(entry, 'a 3MF transform has 12 numbers')
  return [
    a[0]!,
    a[3]!,
    a[6]!,
    a[9]!,
    a[1]!,
    a[4]!,
    a[7]!,
    a[10]!,
    a[2]!,
    a[5]!,
    a[8]!,
    a[11]!,
    0,
    0,
    0,
    1,
  ]
}

function mesh(
  oid: string | null,
  verts: number[] | null,
  tris: number[] | null,
): ModelMesh | null {
  if (verts === null) return null
  const indices = tris ?? []
  const count = Math.floor(verts.length / 3)
  if (indices.some((index) => index >= count))
    throw new Refusal(
      'bad_mesh',
      null,
      `object ${oid ?? 'None'} has a triangle outside its vertices`,
    )
  if (verts.length === 0) return { positions: verts, indices, bbox: [] }
  const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  verts.forEach((value, i) => {
    bbox[i % 3] = Math.min(bbox[i % 3]!, value)
    bbox[3 + (i % 3)] = Math.max(bbox[3 + (i % 3)]!, value)
  })
  return { positions: verts, indices, bbox }
}

interface Budget {
  coordinates: number
  indices: number
}

function walk(
  events: readonly XmlEvent[],
  name: string,
  names: ReadonlySet<string>,
  budget: Budget,
): ParsedModel {
  const C = `{${CORE_URI}}`
  const pathKey = `{${PROD_URI}}path`
  const objects = new Map<string | null, ModelObject>()
  const items: ModelItem[] = []
  const order: (string | null)[] = []
  let cur: string | null = null
  let verts: number[] | null = null
  let tris: number[] | null = null
  let comps: ModelComponent[] | null = null
  const outside = (what: string): Refusal =>
    badXml(name, `'NoneType' object has no attribute 'extend' (${what})`)
  for (const { end, tag, attrs } of events) {
    if (!end) {
      if (tag === `${C}model` && (attrs.get('unit') ?? UNIT) !== UNIT) {
        const unit = attrs.get('unit')!
        throw new Refusal(
          'bad_unit',
          name,
          `unit ${unit} is not supported; only millimetre files`,
        )
      }
      if (tag === `${C}object`) {
        cur = attrs.get('id') ?? null
        verts = tris = null
        comps = []
      } else if (tag === `${C}mesh`) {
        verts = []
        tris = []
      }
    } else if (tag === `${C}vertex`) {
      if (verts === null) throw outside('vertex')
      const xyz = ['x', 'y', 'z'].map((axis) =>
        Math.fround(pyFloat(attrs.get(axis), name)),
      )
      if ((budget.coordinates += 3) > MODEL_ENTRY_LIMITS.maxCoordinates)
        throw new Refusal('limit_exceeded', name, `${name}: too many vertices`)
      verts.push(...xyz)
    } else if (tag === `${C}triangle`) {
      if (tris === null) throw outside('triangle')
      const v = ['v1', 'v2', 'v3'].map((key) => uint32(attrs.get(key), name))
      if ((budget.indices += 3) > MODEL_ENTRY_LIMITS.maxIndices)
        throw new Refusal('limit_exceeded', name, `${name}: too many triangles`)
      tris.push(...v)
    } else if (tag === `${C}component`) {
      const path = attrs.get(pathKey) ?? null
      const file = resolve(path, name, names)
      const objectId = attrs.get('objectid') ?? null
      const transform = from3mf(attrs.get('transform'), name)
      if (comps === null) throw outside('component')
      comps.push({ file, objectId, transform, hasPath: path !== null })
    } else if (tag === `${C}object`) {
      objects.set(cur, {
        mesh: mesh(cur, verts, tris),
        components: comps ?? [],
      })
      order.push(cur)
    } else if (tag === `${C}item`) {
      items.push({
        objectId: attrs.get('objectid') ?? null,
        transform: from3mf(attrs.get('transform'), name),
        printable: attrs.get('printable') !== '0',
      })
    }
  }
  return { objects, items, order }
}

function parseModel(
  snapshot: ModelPackageSnapshot,
  name: string,
  names: ReadonlySet<string>,
  budget: Budget,
): ParsedModel {
  try {
    return walk(
      xmlEvents(documentText(snapshot, name), name),
      name,
      names,
      budget,
    )
  } catch (error) {
    if (error instanceof Refusal && error.code === 'bad_mesh')
      throw new Refusal('bad_mesh', name, error.detail)
    throw error
  }
}

/** Port of _parse_model for one model entry of the snapshot. */
export function parseModelEntry(
  snapshot: ModelPackageSnapshot,
  name: string,
): ModelEntryResult<{ readonly model: ParsedModel }> {
  return run(() => {
    const names = nameSet(snapshot)
    assertSafeEntry(name)
    if (!names.has(name)) throw new Refusal('missing_model_file', name, name)
    return {
      model: parseModel(snapshot, name, names, { coordinates: 0, indices: 0 }),
    }
  })
}

// ---------------------------------------------------------------- loading loop from _read

function assertAcyclic(models: ReadonlyMap<string, ParsedModel>): void {
  const key = (file: string, oid: string | null): string =>
    JSON.stringify([file, oid])
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (file: string, oid: string | null): void => {
    const object = models.get(file)?.objects.get(oid)
    if (!object) return
    const k = key(file, oid)
    if (state.get(k) === 'done') return
    if (state.get(k) === 'visiting')
      throw new Refusal(
        'cyclic_reference',
        file,
        `object ${oid ?? 'None'} in ${file} references itself`,
      )
    state.set(k, 'visiting')
    for (const comp of object.components) visit(comp.file, comp.objectId)
    state.set(k, 'done')
  }
  for (const [file, model] of models)
    for (const oid of model.objects.keys()) visit(file, oid)
}

/**
 * Port of the model-loading loop of _read: the main model plus every model file its
 * objects' components reference (one level, as the source does), with cyclic
 * object references refused. Settings, plates and meshes-to-package assembly are out of scope.
 */
export function resolveModelEntries(
  snapshot: ModelPackageSnapshot,
): ModelEntryResult<ResolvedModelEntries> {
  return run(() => {
    const names = nameSet(snapshot)
    const main = mainName(snapshot, names)
    const budget: Budget = { coordinates: 0, indices: 0 }
    const models = new Map<string, ParsedModel>([
      [main, parseModel(snapshot, main, names, budget)],
    ])
    for (const { components } of [...models.get(main)!.objects.values()]) {
      for (const { file } of components) {
        if (!models.has(file))
          models.set(file, parseModel(snapshot, file, names, budget))
      }
    }
    assertAcyclic(models)
    return { main, models }
  })
}
