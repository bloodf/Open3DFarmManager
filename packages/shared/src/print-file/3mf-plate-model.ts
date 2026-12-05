// SPDX-License-Identifier: AGPL-3.0-or-later
// Original implementation. Plate membership, plate origins, print-sequence
// selection and the undeclared slic3rpe elements follow the semantics documented
// in bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// shape_arrange.py (GPL-3.0-or-later, vendored under
// third_party/orca-ports/organizer-shape-bounds); no code is copied from it.

import { checkBed, clearance } from '../orca-organizer/organizer-bed.ts'
import { plateOrigin } from '../orca-organizer/organizer-plate-origin.ts'
import {
  StrictXmlReader,
  XML_NAMESPACE,
  XmlStrictError,
  type XmlAttribute,
  type XmlEvent,
  type XmlStrictOptions,
} from './xml-strict.ts'
import {
  DEFAULT_ZIP_LIMITS,
  ZipArchive,
  ZipError,
  type ZipSource,
} from './zip.ts'

/**
 * Strict read-only reader profile plate-model-v1: one plate of a 3MF project
 * with exact build-item identity, composed transforms and world bounds.
 * Nothing here writes, moves or repairs anything.
 */
export const PLATE_MODEL_PROFILE = 'plate-model-v1'

export interface PlateModelLimits {
  /** Inflated bytes of one XML or JSON part (ZIP entry cap). */
  readonly maxPartBytes: number
  /** Model parts: the root model plus parts listed in its relationships. */
  readonly maxModelParts: number
  readonly maxObjects: number
  readonly maxBuildItems: number
  /** Build items assigned to the selected plate. */
  readonly maxPlateItems: number
  /** Parsed vertices, transformed vertices, and bed exclusion points (each capped). */
  readonly maxVertices: number
  readonly maxXmlDepth: number
  readonly maxAttributes: number
  readonly maxAttributeValueBytes: number
}

export const DEFAULT_PLATE_MODEL_LIMITS: Readonly<PlateModelLimits> =
  Object.freeze({
    maxPartBytes: DEFAULT_ZIP_LIMITS.maxEntryBytes,
    maxModelParts: 64,
    maxObjects: 10_000,
    maxBuildItems: 1_000,
    maxPlateItems: 64,
    maxVertices: 2_000_000,
    maxXmlDepth: 32,
    maxAttributes: 32,
    maxAttributeValueBytes: 64 * 1024,
  })

/**
 * Opt-in mesh budgets for readPlateMeshModel. They add to, and never replace,
 * the PlateModelLimits above. A caller may only lower them.
 */
export interface PlateMeshBudgets {
  /** Cumulative inflated XML and settings bytes, charged before each read. */
  readonly maxXmlBytes: number
  /** Parsed vertices across all model parts, used or not. */
  readonly maxParsedVertices: number
  /** Parsed triangles across all model parts, charged before storing indices. */
  readonly maxTriangles: number
  /** Vertices of every mesh occurrence across all root build items. */
  readonly maxExpandedVertices: number
  /** Triangles of every mesh occurrence across all root build items. */
  readonly maxExpandedTriangles: number
  /** Parsed component references across all resources. */
  readonly maxComponents: number
  /** Expanded mesh occurrences across all build items. */
  readonly maxOccurrences: number
  /** Logical result payload, charged before allocation by the mesh read model. */
  readonly maxOutputBytes: number
}

export const DEFAULT_PLATE_MESH_BUDGETS: Readonly<PlateMeshBudgets> =
  Object.freeze({
    maxXmlBytes: 128 * 1024 * 1024,
    maxParsedVertices: 100_000,
    maxTriangles: 100_000,
    maxExpandedVertices: 100_000,
    maxExpandedTriangles: 100_000,
    maxComponents: 4_096,
    maxOccurrences: 4_096,
    maxOutputBytes: 16 * 1024 * 1024,
  })

export type PlateMeshLimits = PlateModelLimits & PlateMeshBudgets

/** Tokens or vertices processed between cancellation checks. */
const CHECK_INTERVAL = 65_536
/** Tighter checkpoint interval of the mesh read mode. */
const MESH_CHECK_INTERVAL = 4_096
const MAX_PLATES = 256

export type PlateModelRefusalCode =
  | 'invalid-request'
  | 'unreadable-archive'
  | 'unsupported-relationship'
  | 'missing-model'
  | 'malformed-xml'
  | 'unsupported-xml'
  | 'unsupported-unit'
  | 'unsupported-extension'
  | 'unsupported-attribute'
  | 'unsupported-object'
  | 'unsupported-component'
  | 'unsupported-part-subtype'
  | 'duplicate-identity'
  | 'missing-reference'
  | 'non-finite-number'
  | 'invalid-config'
  | 'missing-bed'
  | 'unsupported-bed'
  | 'invalid-plates'
  | 'plate-not-found'
  | 'unknown-clearance'
  | 'item-crosses-plate'
  | 'empty-plate'
  | 'limit-exceeded'
  | 'cancelled'

/** Mesh mode adds one code; every plate-model-v1 refusal is preserved. */
export type PlateMeshRefusalCode = PlateModelRefusalCode | 'degenerate-geometry'

const REASONS: Readonly<Record<PlateMeshRefusalCode, string>> = {
  'invalid-request': 'O pedido de leitura da placa é inválido.',
  'unreadable-archive': 'Não foi possível ler o arquivo 3MF.',
  'unsupported-relationship':
    'O 3MF tem relacionamentos que não são suportados.',
  'missing-model': 'O 3MF não tem o modelo 3D indicado.',
  'malformed-xml': 'O 3MF contém XML malformado.',
  'unsupported-xml': 'O 3MF usa recursos de XML que não são suportados.',
  'unsupported-unit': 'Somente modelos em milímetros são suportados.',
  'unsupported-extension': 'O 3MF usa uma extensão que não é suportada.',
  'unsupported-attribute': 'O 3MF usa um atributo que não é suportado.',
  'unsupported-object': 'O 3MF contém um objeto que não é suportado.',
  'unsupported-component': 'O 3MF contém um componente que não é suportado.',
  'unsupported-part-subtype':
    'O 3MF contém um tipo de parte que não é suportado.',
  'duplicate-identity': 'O 3MF repete um identificador.',
  'missing-reference': 'O 3MF referencia um objeto que não existe.',
  'non-finite-number': 'O 3MF contém um número inválido ou não finito.',
  'invalid-config': 'As configurações do projeto são inválidas.',
  'missing-bed': 'O projeto não informa a área de impressão da mesa.',
  'unsupported-bed': 'A área de impressão da mesa não é suportada.',
  'invalid-plates': 'A lista de placas do projeto é inválida.',
  'plate-not-found': 'A placa escolhida não existe no projeto.',
  'unknown-clearance':
    'A sequência de impressão ou a folga do extrusor é desconhecida.',
  'item-crosses-plate': 'Um objeto ultrapassa o limite de uma placa.',
  'empty-plate': 'A placa escolhida não tem objetos imprimíveis.',
  'limit-exceeded': 'O projeto excede um limite de leitura.',
  cancelled: 'A leitura foi cancelada.',
  'degenerate-geometry': 'A geometria contém um triângulo sem área válida.',
}

/** Row-major 4×4 affine matrix, column vectors: p' = M·p. */
export type Matrix4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

export interface RectMm {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export interface PlateItemKey {
  /** 0-based position of the item in <build>. */
  readonly buildIndex: number
  readonly objectId: string
  /** 0-based occurrence of objectId among build items, in build order. */
  readonly occurrence: number
  /** model_settings name, else the object name attribute, else empty. */
  readonly name: string
}

export interface PlateModelItem {
  readonly key: PlateItemKey
  readonly printable: boolean
  /** The validated build-item transform. */
  readonly transform: Matrix4
  /** XY bounds of every vertex through the composed transforms. */
  readonly worldBoundsMm: RectMm
  readonly vertexCount: number
}

export interface PlateModelFacts {
  /** Metadata/plate_<plate>.gcode is present. */
  readonly sliced: boolean
  /** model_settings.config has an <assemble> record. */
  readonly assemble: boolean
  readonly primeTower: 'disabled' | 'possible'
  readonly buildItemCount: number
  readonly otherPlateItemCount: number
  readonly offPlateItemCount: number
  readonly nonPrintableOnPlateCount: number
  readonly entryNames: readonly string[]
}

export interface PlateModel {
  readonly profile: typeof PLATE_MODEL_PROFILE
  readonly plate: number
  readonly plateCount: number
  /** Plate-frame printable rectangle from printable_area. */
  readonly bedMm: RectMm
  readonly plateOriginMm: readonly [number, number]
  /** Plate-frame bounding rectangles of bed_exclude_area. */
  readonly blockedMm: readonly RectMm[]
  readonly printSequence: 'by-layer' | 'by-object'
  readonly printSequenceSource: 'plate' | 'project'
  /** Extruder clearance for by-object printing, 0 for by-layer. */
  readonly clearanceMm: number
  /** Items on the selected plate, in build order. */
  readonly items: readonly PlateModelItem[]
  readonly facts: PlateModelFacts
}

export type PlateModelResult =
  | { readonly ok: true; readonly model: PlateModel }
  | {
      readonly ok: false
      readonly code: PlateModelRefusalCode
      readonly reason: string
    }

export interface PlateModelOptions {
  readonly limits?: Partial<PlateModelLimits>
  readonly signal?: AbortSignal
}

type TransformSpan =
  | { readonly kind: 'value'; readonly start: number; readonly end: number }
  | { readonly kind: 'insert'; readonly at: number }

/** Transform byte spans in the root model part, for a later writer only. */
const transformSpans = new WeakMap<
  PlateModel,
  ReadonlyMap<number, TransformSpan>
>()

class Stop extends Error {
  readonly code: PlateMeshRefusalCode
  constructor(code: PlateMeshRefusalCode, detail: string) {
    super(detail)
    this.name = 'PlateModelStop'
    this.code = code
  }
}

function stop(code: PlateMeshRefusalCode, detail: string): never {
  throw new Stop(code, detail)
}

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
const PRODUCTION =
  'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
const RELATIONSHIPS =
  'http://schemas.openxmlformats.org/package/2006/relationships'
const START_PART_TYPE =
  'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
const THUMBNAIL_TYPE =
  'http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail'
const ROOT_RELS = '_rels/.rels'
const MODEL_SETTINGS = 'Metadata/model_settings.config'
const PROJECT_SETTINGS = 'Metadata/project_settings.config'
const OBJECTS_DIR = '3d/objects/'

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const RESOURCE_ID = /^[1-9]\d{0,9}$/
const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Applies lower-only positive safe-integer overrides to known defaults. */
function lowered<K extends string>(
  overrides: unknown,
  defaults: Readonly<Record<K, number>>,
): Readonly<Record<K, number>> {
  if (overrides === undefined) return defaults
  if (!isRecord(overrides)) stop('invalid-request', 'limits must be an object')
  const keys = Object.keys(defaults) as K[]
  const out: Record<K, number> = { ...defaults }
  for (const [key, value] of Object.entries(overrides)) {
    const known = keys.find((candidate) => candidate === key)
    if (known === undefined) stop('invalid-request', `unknown limit ${key}`)
    if (value === undefined) continue
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > defaults[known]
    )
      stop('invalid-request', `limit ${key} can only be lowered`)
    out[known] = value
  }
  return out
}

function resolveLimits(overrides: unknown): PlateModelLimits {
  return lowered(overrides, DEFAULT_PLATE_MODEL_LIMITS)
}

const DEFAULT_PLATE_MESH_LIMITS: Readonly<PlateMeshLimits> = Object.freeze({
  ...DEFAULT_PLATE_MODEL_LIMITS,
  ...DEFAULT_PLATE_MESH_BUDGETS,
})

/** Mesh accounting of one read; absent in the ordinary plate-model mode. */
class MeshBudget {
  readonly limits: PlateMeshBudgets
  xmlBytes = 0
  parsedVertices = 0
  triangles = 0
  components = 0
  expandedVertices = 0
  expandedTriangles = 0
  occurrences = 0
  constructor(limits: PlateMeshBudgets) {
    this.limits = limits
  }

  /** Adds amount to a counter and refuses when it passes its ceiling. */
  charge(
    counter: Exclude<keyof MeshBudget, 'limits' | 'charge'>,
    amount: number,
    limit: number,
    what: string,
  ): void {
    const next = this[counter] + amount
    if (!Number.isSafeInteger(next) || next > limit)
      stop('limit-exceeded', `too many ${what}`)
    this[counter] = next
  }
}

/** Cancellation and work accounting shared by one read. */
class Run {
  readonly limits: PlateModelLimits
  private readonly signal: AbortSignal | undefined
  /** Mesh budgets, or null for the ordinary bounds-only read. */
  readonly mesh: MeshBudget | null
  /** Work items between cancellation checkpoints. */
  readonly interval: number
  objects = 0
  buildItems = 0
  vertices = 0
  constructor(
    limits: PlateModelLimits,
    signal: AbortSignal | undefined,
    mesh: MeshBudget | null = null,
  ) {
    this.limits = limits
    this.signal = signal
    this.mesh = mesh
    this.interval = mesh === null ? CHECK_INTERVAL : MESH_CHECK_INTERVAL
  }

  check(): void {
    if (this.signal?.aborted === true) stop('cancelled', 'aborted')
  }

  async checkpoint(): Promise<void> {
    this.check()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    this.check()
  }
}

/** Wraps a caller source: cancellation before and after every read. */
function guardedSource(source: ZipSource, run: Run): ZipSource {
  return {
    size: source.size,
    read: async (offset, length) => {
      run.check()
      let bytes: unknown
      try {
        bytes = await source.read(offset, length)
      } catch {
        stop('unreadable-archive', 'source read failed')
      }
      run.check()
      if (!(bytes instanceof Uint8Array))
        stop('unreadable-archive', 'source returned no bytes')
      return bytes
    },
  }
}

async function readPart(
  archive: ZipArchive,
  name: string,
  run: Run,
): Promise<Uint8Array> {
  run.check()
  // Mesh mode charges declared inflated bytes before any read or inflation.
  run.mesh?.charge(
    'xmlBytes',
    archive.get(name)?.uncompressedSize ?? 0,
    run.mesh.limits.maxXmlBytes,
    'XML and settings bytes',
  )
  try {
    return await archive.read(name, run.limits.maxPartBytes)
  } catch (error) {
    if (error instanceof ZipError && error.code === 'entry-too-large')
      stop('limit-exceeded', `${name} exceeds the part byte limit`)
    throw error
  }
}

async function walkXml(
  bytes: Uint8Array,
  run: Run,
  skip: XmlStrictOptions['skipUndeclared'] | undefined,
  visit: (event: XmlEvent, reader: StrictXmlReader) => void,
): Promise<void> {
  const limits = {
    maxDepth: run.limits.maxXmlDepth,
    maxAttributes: run.limits.maxAttributes,
    maxAttributeValueBytes: run.limits.maxAttributeValueBytes,
  }
  const reader = await StrictXmlReader.open(
    bytes,
    skip === undefined ? { limits } : { limits, skipUndeclared: skip },
    () => run.checkpoint(),
  )
  let tokens = 0
  for (let event = reader.next(); event !== null; event = reader.next()) {
    visit(event, reader)
    if (++tokens % run.interval === 0) await run.checkpoint()
  }
}

function attribute(
  attributes: readonly XmlAttribute[],
  local: string,
  namespace: string | null = null,
): XmlAttribute | undefined {
  return attributes.find(
    (candidate) =>
      candidate.local === local && candidate.namespace === namespace,
  )
}

function finite(text: string, what: string): number {
  if (!DECIMAL.test(text)) stop('non-finite-number', `${what} is not a decimal`)
  const value = Number(text)
  if (!Number.isFinite(value)) stop('non-finite-number', `${what} overflows`)
  return value
}

const IDENTITY: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** 3MF text a0…a11 to M = [[a0,a3,a6,a9],[a1,a4,a7,a10],[a2,a5,a8,a11],[0,0,0,1]]. */
function parseTransform(text: string): Matrix4 {
  const parts = text.split(' ').filter((part) => part !== '')
  if (parts.length !== 12)
    stop('non-finite-number', 'transform must have twelve numbers')
  const a = parts.map((part) => finite(part, 'transform'))
  const at = (index: number): number => a[index] ?? NaN
  return checkedMatrix([
    at(0),
    at(3),
    at(6),
    at(9),
    at(1),
    at(4),
    at(7),
    at(10),
    at(2),
    at(5),
    at(8),
    at(11),
    0,
    0,
    0,
    1,
  ])
}

function checkedMatrix(m: Matrix4): Matrix4 {
  if (!m.every(Number.isFinite))
    stop('non-finite-number', 'transform is not finite')
  return m
}

function multiply(a: Matrix4, b: Matrix4): Matrix4 {
  const at = (m: Matrix4, i: number): number => m[i] ?? NaN
  const cell = (row: number, col: number): number =>
    at(a, row * 4) * at(b, col) +
    at(a, row * 4 + 1) * at(b, 4 + col) +
    at(a, row * 4 + 2) * at(b, 8 + col) +
    at(a, row * 4 + 3) * at(b, 12 + col)
  return checkedMatrix([
    cell(0, 0),
    cell(0, 1),
    cell(0, 2),
    cell(0, 3),
    cell(1, 0),
    cell(1, 1),
    cell(1, 2),
    cell(1, 3),
    cell(2, 0),
    cell(2, 1),
    cell(2, 2),
    cell(2, 3),
    0,
    0,
    0,
    1,
  ])
}

// ---------------------------------------------------------------- relationships

interface Relationship {
  readonly id: string
  readonly type: string
  readonly target: string
}

function relsName(part: string): string {
  const slash = part.lastIndexOf('/')
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`
}

function partTarget(archive: ZipArchive, target: string): string {
  if (
    !target.startsWith('/') ||
    /[\\?#%]/.test(target) ||
    target
      .split('/')
      .some((piece, index) => index > 0 && /^\.{0,2}$/.test(piece))
  )
    stop('unsupported-relationship', 'relationship target is not a part name')
  const entry = archive.get(target.slice(1))
  return entry === undefined ? '' : entry.name
}

async function readRelationships(
  archive: ZipArchive,
  name: string,
  run: Run,
): Promise<Relationship[]> {
  const bytes = await readPart(archive, name, run)
  const out: Relationship[] = []
  const ids = new Set<string>()
  await walkXml(bytes, run, undefined, (event) => {
    if (event.kind === 'text') {
      if (!event.whitespace)
        stop('unsupported-relationship', 'text in relationships')
      return
    }
    if (event.kind !== 'start') return
    const expected = event.depth === 1 ? 'Relationships' : 'Relationship'
    if (
      event.depth > 2 ||
      event.name.namespace !== RELATIONSHIPS ||
      event.name.local !== expected
    )
      stop('unsupported-relationship', 'unexpected relationships element')
    if (event.depth === 1) {
      if (event.attributes.length > 0)
        stop('unsupported-relationship', 'attributes on Relationships')
      return
    }
    for (const item of event.attributes) {
      const allowed =
        item.namespace === null &&
        ['Id', 'Type', 'Target', 'TargetMode'].includes(item.local)
      if (!allowed)
        stop('unsupported-relationship', 'unknown relationship attribute')
    }
    const id = attribute(event.attributes, 'Id')?.value
    const type = attribute(event.attributes, 'Type')?.value
    const target = attribute(event.attributes, 'Target')?.value
    const mode = attribute(event.attributes, 'TargetMode')?.value
    if (id === undefined || type === undefined || target === undefined)
      stop('unsupported-relationship', 'incomplete relationship')
    if (mode !== undefined && mode !== 'Internal')
      stop('unsupported-relationship', 'external relationship')
    if (ids.has(id)) stop('duplicate-identity', 'duplicate relationship Id')
    ids.add(id)
    out.push({ id, type, target })
  })
  return out
}

/** Returns [root model part, other model parts] as archive entry names. */
async function modelParts(
  archive: ZipArchive,
  run: Run,
): Promise<{ root: string; parts: readonly string[] }> {
  if (!archive.has(ROOT_RELS)) stop('missing-model', 'no _rels/.rels')
  const rels = await readRelationships(archive, ROOT_RELS, run)
  let root: string | null = null
  for (const rel of rels) {
    if (rel.type === START_PART_TYPE) {
      if (root !== null)
        stop('unsupported-relationship', 'more than one start part')
      root = partTarget(archive, rel.target)
      if (root === '') stop('missing-model', 'start part is absent')
    } else if (rel.type === THUMBNAIL_TYPE) {
      if (partTarget(archive, rel.target) === '')
        stop('unsupported-relationship', 'thumbnail target is absent')
    } else stop('unsupported-relationship', 'unsupported relationship type')
  }
  if (root === null) stop('missing-model', 'no start part relationship')
  const parts: string[] = []
  const seen = new Set<string>([root.toLowerCase()])
  const partRels = relsName(root)
  if (archive.has(partRels)) {
    for (const rel of await readRelationships(archive, partRels, run)) {
      if (rel.type !== START_PART_TYPE)
        stop('unsupported-relationship', 'model relationship type')
      const lower = rel.target.slice(1).toLowerCase()
      if (!lower.startsWith(OBJECTS_DIR))
        stop('unsupported-relationship', 'model part outside 3D/Objects/')
      const part = partTarget(archive, rel.target)
      if (part === '') stop('missing-model', 'referenced model part is absent')
      if (seen.has(part.toLowerCase()))
        stop('unsupported-relationship', 'model part listed twice')
      seen.add(part.toLowerCase())
      parts.push(part)
    }
  }
  if (parts.length + 1 > run.limits.maxModelParts)
    stop('limit-exceeded', 'too many model parts')
  return { root, parts }
}

// ---------------------------------------------------------------- model parts

interface MeshObject {
  readonly kind: 'mesh'
  readonly name: string | null
  /** x, y, z triples. */
  readonly vertices: readonly number[]
  readonly triangleCount: number
  /**
   * Validated v1, v2, v3 triples in XML triangle order. Retained only in mesh
   * mode; empty in the ordinary bounds-only read.
   */
  readonly indices: readonly number[]
}

interface ComponentRef {
  readonly objectId: string
  /** Lower-case part key. */
  readonly part: string
  readonly transform: Matrix4
}

interface ComponentsObject {
  readonly kind: 'components'
  readonly name: string | null
  readonly components: readonly ComponentRef[]
}

type ObjectDef = MeshObject | ComponentsObject

interface BuildItemDef {
  readonly objectId: string
  readonly transform: Matrix4
  readonly printable: boolean
  readonly span: TransformSpan
}

interface PartData {
  readonly objects: ReadonlyMap<string, ObjectDef>
  readonly items: readonly BuildItemDef[]
}

const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  '': ['model'],
  model: ['metadata', 'resources', 'build'],
  resources: ['object'],
  object: ['mesh', 'components'],
  mesh: ['vertices', 'triangles'],
  vertices: ['vertex'],
  triangles: ['triangle'],
  components: ['component'],
  build: ['item'],
}

const PLAIN_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  model: ['unit', 'requiredextensions'],
  metadata: ['name', 'preserve', 'type'],
  resources: [],
  object: ['id', 'type', 'name', 'partnumber'],
  mesh: [],
  vertices: [],
  vertex: ['x', 'y', 'z'],
  triangles: [],
  // paint_color is the one Orca/Bambu triangle attribute the plugin source reads.
  triangle: ['v1', 'v2', 'v3', 'paint_color'],
  components: [],
  component: ['objectid', 'transform'],
  build: [],
  item: ['objectid', 'transform', 'partnumber', 'printable'],
}

const PRODUCTION_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  object: ['UUID'],
  component: ['UUID', 'path'],
  build: ['UUID'],
  item: ['UUID'],
}

function checkAttributes(
  local: string,
  attributes: readonly XmlAttribute[],
  uuids: Set<string>,
): void {
  const plain = PLAIN_ATTRIBUTES[local] ?? []
  const production = PRODUCTION_ATTRIBUTES[local] ?? []
  for (const item of attributes) {
    const allowed =
      item.namespace === null
        ? plain.includes(item.local)
        : item.namespace === PRODUCTION
          ? production.includes(item.local)
          : item.namespace === XML_NAMESPACE &&
            local === 'model' &&
            item.local === 'lang'
    if (!allowed)
      stop('unsupported-attribute', `${item.prefix}:${item.local} on ${local}`)
    if (item.namespace === PRODUCTION && item.local === 'UUID') {
      if (!UUID.test(item.value))
        stop('unsupported-attribute', 'invalid production UUID')
      const key = item.value.toLowerCase()
      if (uuids.has(key)) stop('duplicate-identity', 'duplicate UUID')
      uuids.add(key)
    }
  }
}

function required(attributes: readonly XmlAttribute[], local: string): string {
  const found = attribute(attributes, local)
  if (found === undefined)
    stop('unsupported-object', `missing attribute ${local}`)
  return found.value
}

function resourceId(text: string): string {
  if (!RESOURCE_ID.test(text) || Number(text) > 2_147_483_647)
    stop('unsupported-attribute', 'invalid resource id')
  return text
}

function index(text: string, count: number): number {
  if (!/^\d{1,10}$/.test(text)) stop('unsupported-object', 'invalid index')
  const value = Number(text)
  if (value >= count) stop('unsupported-object', 'index out of range')
  return value
}

interface ObjectBuilder {
  readonly id: string
  readonly name: string | null
  kind: 'mesh' | 'components' | null
  vertices: number[]
  vertexCount: number
  triangles: number
  indices: number[]
  meshStage: 0 | 1 | 2
  components: ComponentRef[]
}

async function parseModelPart(
  bytes: Uint8Array,
  part: string,
  isRoot: boolean,
  partKeys: ReadonlySet<string>,
  uuids: Set<string>,
  run: Run,
): Promise<PartData> {
  const partKey = part.toLowerCase()
  const objects = new Map<string, ObjectDef>()
  const items: BuildItemDef[] = []
  const path: string[] = []
  let modelStage = 0 // 0 metadata, 1 resources seen, 2 build seen
  let current: ObjectBuilder | null = null
  await walkXml(bytes, run, undefined, (event) => {
    if (event.kind === 'comment') return
    if (event.kind === 'text') {
      if (!event.whitespace && path[path.length - 1] !== 'metadata')
        stop('unsupported-xml', 'unexpected text content')
      return
    }
    if (event.kind === 'end') {
      const local = path.pop()
      if (local === 'object' && current !== null) {
        objects.set(current.id, finishObject(current, isRoot))
        current = null
      }
      if (local === 'mesh' && current !== null && current.meshStage !== 2)
        stop('unsupported-object', 'mesh needs vertices and triangles')
      return
    }
    const { name, attributes } = event
    if (name.namespace !== CORE)
      stop('unsupported-extension', `element ${name.prefix}:${name.local}`)
    const parent = path[path.length - 1] ?? ''
    if (!(CHILDREN[parent] ?? []).includes(name.local))
      stop('unsupported-object', `element ${name.local} inside ${parent}`)
    checkAttributes(name.local, attributes, uuids)
    path.push(name.local)
    switch (name.local) {
      case 'model':
        checkModel(attributes, event.declarations)
        break
      case 'metadata':
        if (modelStage !== 0) stop('unsupported-object', 'metadata order')
        break
      case 'resources':
        if (modelStage !== 0) stop('unsupported-object', 'resources order')
        modelStage = 1
        break
      case 'build':
        if (modelStage !== 1) stop('unsupported-object', 'build order')
        modelStage = 2
        break
      case 'object': {
        const id = resourceId(required(attributes, 'id'))
        if (objects.has(id)) stop('duplicate-identity', 'duplicate object id')
        const type = attribute(attributes, 'type')?.value
        if (type !== undefined && type !== 'model')
          stop('unsupported-object', `object type ${type}`)
        if (++run.objects > run.limits.maxObjects)
          stop('limit-exceeded', 'too many objects')
        current = {
          id,
          name: attribute(attributes, 'name')?.value ?? null,
          kind: null,
          vertices: [],
          vertexCount: 0,
          triangles: 0,
          indices: [],
          meshStage: 0,
          components: [],
        }
        break
      }
      case 'mesh':
      case 'components':
        if (current === null || current.kind !== null)
          stop('unsupported-object', 'object content')
        current.kind = name.local === 'mesh' ? 'mesh' : 'components'
        if (name.local === 'components' && !isRoot)
          stop('unsupported-component', 'nested component level')
        break
      case 'vertices':
        if (current === null || current.meshStage !== 0)
          stop('unsupported-object', 'vertices order')
        current.meshStage = 1
        break
      case 'triangles':
        if (current === null || current.meshStage !== 1)
          stop('unsupported-object', 'triangles order')
        current.meshStage = 2
        break
      case 'vertex': {
        if (current === null) stop('unsupported-object', 'vertex')
        if (++run.vertices > run.limits.maxVertices)
          stop('limit-exceeded', 'too many vertices')
        run.mesh?.charge(
          'parsedVertices',
          1,
          run.mesh.limits.maxParsedVertices,
          'parsed vertices',
        )
        current.vertices.push(
          finite(required(attributes, 'x'), 'vertex'),
          finite(required(attributes, 'y'), 'vertex'),
          finite(required(attributes, 'z'), 'vertex'),
        )
        current.vertexCount++
        break
      }
      case 'triangle': {
        if (current === null) stop('unsupported-object', 'triangle')
        const count = current.vertexCount
        const v1 = index(required(attributes, 'v1'), count)
        const v2 = index(required(attributes, 'v2'), count)
        const v3 = index(required(attributes, 'v3'), count)
        if (v1 === v2 || v2 === v3 || v1 === v3)
          stop('unsupported-object', 'degenerate triangle indices')
        if (run.mesh !== null) {
          run.mesh.charge(
            'triangles',
            1,
            run.mesh.limits.maxTriangles,
            'triangles',
          )
          current.indices.push(v1, v2, v3)
        }
        current.triangles++
        break
      }
      case 'component': {
        if (current === null) stop('unsupported-component', 'component')
        const objectId = resourceId(required(attributes, 'objectid'))
        const pathValue = attribute(attributes, 'path', PRODUCTION)?.value
        let target = partKey
        if (pathValue !== undefined) {
          if (!pathValue.startsWith('/'))
            stop('missing-reference', 'component path is not absolute')
          target = pathValue.slice(1).toLowerCase()
          if (!partKeys.has(target))
            stop('missing-reference', 'component path is not a model part')
        }
        const text = attribute(attributes, 'transform')?.value
        run.mesh?.charge(
          'components',
          1,
          run.mesh.limits.maxComponents,
          'component references',
        )
        current.components.push({
          objectId,
          part: target,
          transform: text === undefined ? IDENTITY : parseTransform(text),
        })
        break
      }
      case 'item': {
        if (!isRoot) stop('unsupported-object', 'build item outside root part')
        if (++run.buildItems > run.limits.maxBuildItems)
          stop('limit-exceeded', 'too many build items')
        const transform = attribute(attributes, 'transform')
        const printable = attribute(attributes, 'printable')?.value
        if (printable !== undefined && printable !== '0' && printable !== '1')
          stop('unsupported-attribute', 'printable must be 0 or 1')
        items.push({
          objectId: resourceId(required(attributes, 'objectid')),
          transform:
            transform === undefined
              ? IDENTITY
              : parseTransform(transform.value),
          printable: printable !== '0',
          span:
            transform === undefined
              ? { kind: 'insert', at: event.close }
              : {
                  kind: 'value',
                  start: transform.valueStart,
                  end: transform.valueEnd,
                },
        })
        break
      }
    }
  })
  if (modelStage !== 2)
    stop('unsupported-object', 'model needs resources and build')
  return { objects, items }
}

function checkModel(
  attributes: readonly XmlAttribute[],
  declarations: ReadonlyMap<string, string>,
): void {
  const unit = attribute(attributes, 'unit')?.value
  if (unit !== undefined && unit !== 'millimeter')
    stop('unsupported-unit', `unit ${unit}`)
  // requiredextensions may only name prefixes bound to production on <model>.
  const extensions = attribute(attributes, 'requiredextensions')?.value ?? ''
  for (const prefix of extensions.split(' ').filter((p) => p !== ''))
    if (declarations.get(prefix) !== PRODUCTION)
      stop('unsupported-extension', `required extension ${prefix}`)
}

function finishObject(builder: ObjectBuilder, isRoot: boolean): ObjectDef {
  if (builder.kind === 'mesh') {
    if (
      builder.meshStage !== 2 ||
      builder.vertexCount < 3 ||
      builder.triangles < 1
    )
      stop('unsupported-object', 'mesh without geometry')
    return {
      kind: 'mesh',
      name: builder.name,
      vertices: builder.vertices,
      triangleCount: builder.triangles,
      indices: builder.indices,
    }
  }
  if (builder.kind === 'components' && isRoot) {
    if (builder.components.length === 0)
      stop('unsupported-component', 'empty components')
    return {
      kind: 'components',
      name: builder.name,
      components: builder.components,
    }
  }
  return stop('unsupported-object', 'object without mesh or components')
}

// ---------------------------------------------------------------- settings

interface Settings {
  readonly plates: ReadonlyMap<number, ReadonlyMap<string, string>>
  readonly names: ReadonlyMap<string, string>
  readonly subtypes: ReadonlyMap<string, ReadonlyMap<string, string>>
  readonly assemble: boolean
}

async function readModelSettings(
  archive: ZipArchive,
  run: Run,
): Promise<Settings> {
  if (!archive.has(MODEL_SETTINGS))
    return {
      plates: new Map(),
      names: new Map(),
      subtypes: new Map(),
      assemble: false,
    }
  const bytes = await readPart(archive, MODEL_SETTINGS, run)
  const plates: Map<string, string>[] = []
  const names = new Map<string, string>()
  const subtypes = new Map<string, Map<string, string>>()
  let assemble = false
  let plate: Map<string, string> | null = null
  let objectId: string | null = null
  let objectHasName = false
  const seenObjects = new Set<string>()
  await walkXml(
    bytes,
    run,
    // Orca writes undeclared <slic3rpe:text> and <slic3rpe:shape> here.
    { prefix: 'slic3rpe', elements: ['text', 'shape'] },
    (event) => {
      if (event.kind === 'end') {
        if (event.depth === 2) {
          plate = null
          objectId = null
        }
        return
      }
      if (event.kind !== 'start' || event.skipped) return
      const { name, attributes, depth } = event
      if (depth === 1) {
        if (name.namespace !== null || name.local !== 'config')
          stop('unsupported-xml', 'model_settings root')
        return
      }
      if (name.namespace !== null) return
      if (depth === 2) {
        if (name.local === 'plate') {
          plate = new Map()
          plates.push(plate)
        } else if (name.local === 'assemble') assemble = true
        else if (name.local === 'object') {
          const id = attribute(attributes, 'id')?.value
          if (id === undefined) stop('invalid-config', 'object without id')
          objectId = resourceId(id)
          if (seenObjects.has(objectId))
            stop('duplicate-identity', 'object listed twice in settings')
          seenObjects.add(objectId)
          objectHasName = false
        }
        return
      }
      if (depth === 3 && name.local === 'part' && objectId !== null) {
        const id = attribute(attributes, 'id')?.value
        if (id === undefined) stop('invalid-config', 'part without id')
        const partId = resourceId(id)
        const parts = subtypes.get(objectId) ?? new Map<string, string>()
        if (parts.has(partId))
          stop('duplicate-identity', 'part listed twice in settings')
        parts.set(
          partId,
          attribute(attributes, 'subtype')?.value ?? 'normal_part',
        )
        subtypes.set(objectId, parts)
        return
      }
      if (depth !== 3 || name.local !== 'metadata') return
      const key = attribute(attributes, 'key')?.value
      const value = attribute(attributes, 'value')?.value
      if (plate !== null) {
        if (key === undefined || value === undefined || plate.has(key))
          stop('invalid-plates', 'plate metadata')
        plate.set(key, value)
      } else if (objectId !== null && key === 'name') {
        if (objectHasName || value === undefined)
          stop('duplicate-identity', 'object name')
        objectHasName = true
        names.set(objectId, value)
      }
    },
  )
  if (plates.length > MAX_PLATES) stop('invalid-plates', 'too many plates')
  const byId = new Map<number, ReadonlyMap<string, string>>()
  for (const meta of plates) {
    const id = meta.get('plater_id')
    if (id === undefined || !/^[1-9]\d{0,2}$/.test(id))
      stop('invalid-plates', 'plater_id')
    const number = Number(id)
    if (number > plates.length || byId.has(number))
      stop('invalid-plates', 'plater_id must be exactly 1..n')
    byId.set(number, meta)
  }
  return { plates: byId, names, subtypes, assemble }
}

interface Project {
  readonly bed: RectMm
  readonly blocked: readonly RectMm[]
  readonly config: Readonly<Record<string, unknown>>
}

function point(value: unknown): readonly [number, number] {
  const code = 'unsupported-bed'
  if (typeof value !== 'string') stop(code, 'bed point must be a string')
  const pieces = value.split('x')
  const x = pieces[0]
  const y = pieces[1]
  if (pieces.length !== 2 || x === undefined || y === undefined)
    stop(code, 'bed point must have two coordinates')
  if (!DECIMAL.test(x) || !DECIMAL.test(y)) stop(code, 'bed coordinate')
  const px = Number(x)
  const py = Number(y)
  if (!Number.isFinite(px) || !Number.isFinite(py))
    stop(code, 'bed coordinate is not finite')
  return [px, py]
}

function bounds(points: readonly (readonly [number, number])[]): RectMm {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

async function readProject(archive: ZipArchive, run: Run): Promise<Project> {
  if (!archive.has(PROJECT_SETTINGS)) stop('missing-bed', 'no project settings')
  const bytes = await readPart(archive, PROJECT_SETTINGS, run)
  let config: unknown
  try {
    config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    stop('invalid-config', 'project settings are not UTF-8 JSON')
  }
  if (!isRecord(config)) stop('invalid-config', 'project settings root')
  if (!Object.hasOwn(config, 'printable_area'))
    stop('missing-bed', 'no printable_area')
  const area = config['printable_area']
  if (!Array.isArray(area) || area.length !== 4)
    stop('unsupported-bed', 'printable_area must have four points')
  const corners = area.map((value: unknown) => point(value))
  try {
    checkBed(corners)
  } catch {
    stop('unsupported-bed', 'printable_area has no positive extent')
  }
  const bed = bounds(corners)
  const isCorner = ([x, y]: readonly [number, number]): boolean =>
    (x === bed.minX || x === bed.maxX) && (y === bed.minY || y === bed.maxY)
  const distinct = new Set(corners.map(([x, y]) => `${x},${y}`))
  if (distinct.size !== 4 || !corners.every(isCorner))
    stop('unsupported-bed', 'printable_area is not an axis-aligned rectangle')
  const blocked: RectMm[] = []
  const exclude = Object.hasOwn(config, 'bed_exclude_area')
    ? config['bed_exclude_area']
    : undefined
  if (exclude !== undefined && exclude !== null) {
    if (!Array.isArray(exclude))
      stop('unsupported-bed', 'bed_exclude_area must be a list')
    // Reuse the vertex budget for coordinate-list work; never expand it into
    // function arguments or retain a second list of parsed points.
    if (exclude.length > run.limits.maxVertices)
      stop('limit-exceeded', 'too many bed exclusion points')
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < exclude.length; i++) {
      const [x, y] = point(exclude[i])
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
      if ((i + 1) % run.interval === 0) await run.checkpoint()
    }
    run.check()
    // Orca's default ["0x0"] and other lists under three points exclude nothing.
    if (exclude.length >= 3) blocked.push({ minX, minY, maxX, maxY })
  }
  return { bed, blocked, config }
}

function sequence(text: unknown): 'by-layer' | 'by-object' | null {
  if (typeof text !== 'string') return null
  const normalized = text.trim().toLowerCase()
  return normalized === 'by layer'
    ? 'by-layer'
    : normalized === 'by object'
      ? 'by-object'
      : null
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  return (
    value !== undefined &&
    value !== null &&
    value !== '' &&
    value !== 0 &&
    value !== false
  )
}

type Radius = number | string | readonly (number | string)[]

function strictRadius(value: unknown): value is Radius {
  const one = (item: unknown): item is number | string =>
    (typeof item === 'number' && Number.isFinite(item) && item >= 0) ||
    (typeof item === 'string' &&
      DECIMAL.test(item.trim()) &&
      Number.isFinite(Number(item.trim())) &&
      Number(item.trim()) >= 0)
  return Array.isArray(value)
    ? value.length > 0 && value.every(one)
    : one(value)
}

function printSequence(
  project: Project,
  plateMeta: ReadonlyMap<string, string> | undefined,
): Pick<PlateModel, 'printSequence' | 'printSequenceSource' | 'clearanceMm'> {
  const plateValue = plateMeta?.get('print_sequence')
  const fromPlate = plateValue !== undefined && plateValue !== ''
  const raw = fromPlate ? plateValue : project.config['print_sequence']
  const selected = sequence(raw)
  if (selected === null) stop('unknown-clearance', 'unknown print sequence')
  const source = fromPlate ? 'plate' : 'project'
  if (selected === 'by-layer')
    return {
      printSequence: selected,
      printSequenceSource: source,
      clearanceMm: 0,
    }
  const radius = project.config['extruder_clearance_radius']
  const maxRadius = project.config['extruder_clearance_max_radius']
  // The source treats numeric 0 as false when a fallback is present; string "0"
  // and [0] are truthy. Without a fallback, explicit numeric 0 remains valid.
  const chosen = truthy(radius)
    ? radius
    : truthy(maxRadius)
      ? maxRadius
      : radius === 0
        ? 0
        : undefined
  if (chosen === undefined || !strictRadius(chosen))
    stop('unknown-clearance', 'missing or invalid clearance radius')
  const value = clearance({
    config: {
      print_sequence: 'by object',
      extruder_clearance_radius: chosen,
    },
  })
  if (!Number.isFinite(value) || value < 0)
    stop('unknown-clearance', 'clearance is not finite')
  return {
    printSequence: selected,
    printSequenceSource: source,
    clearanceMm: value,
  }
}

function primeTowerFact(
  config: Readonly<Record<string, unknown>>,
): 'disabled' | 'possible' {
  const raw = config['enable_prime_tower']
  const value: unknown = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw
  if (value === undefined || value === null || value === false || value === 0)
    return 'disabled'
  if (value === true || value === 1) return 'possible'
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === '' || text === '0' || text === 'false') return 'disabled'
    if (text === '1' || text === 'true') return 'possible'
  }
  return stop('invalid-config', 'enable_prime_tower is not 0/1 or true/false')
}

// ---------------------------------------------------------------- geometry

/** One mesh reached from one build item, with its source identity. */
interface MeshOccurrence {
  /** Lower-case model part key of the mesh object. */
  readonly partKey: string
  readonly objectId: string
  /** 0-based position in the root object's component list; null if direct. */
  readonly componentIndex: number | null
  readonly mesh: MeshObject
  /** Identity for a direct mesh. */
  readonly componentTransform: Matrix4
  /** buildTransform · componentTransform. */
  readonly worldTransform: Matrix4
}

interface Placed {
  readonly def: BuildItemDef
  readonly key: PlateItemKey
  readonly bounds: RectMm
  readonly vertexCount: number
  readonly occurrences: readonly MeshOccurrence[]
}

function meshOf(
  parts: ReadonlyMap<string, PartData>,
  part: string,
  objectId: string,
): ObjectDef {
  const found = parts.get(part)?.objects.get(objectId)
  if (found === undefined) stop('missing-reference', `object ${objectId}`)
  return found
}

/** Mesh occurrences of one build item, in component order. */
async function expand(
  parts: ReadonlyMap<string, PartData>,
  rootKey: string,
  item: BuildItemDef,
  subtypes: Settings['subtypes'],
  run: Run,
): Promise<{ name: string | null; meshes: MeshOccurrence[] }> {
  const object = meshOf(parts, rootKey, item.objectId)
  const partSubtypes = subtypes.get(item.objectId)
  const checkSubtype = (id: string): void => {
    const subtype = partSubtypes?.get(id)
    if (subtype !== undefined && subtype !== 'normal_part')
      stop(
        'unsupported-part-subtype',
        `object ${item.objectId}, part ${id}: ${subtype}`,
      )
  }
  if (object.kind === 'mesh') {
    checkSubtype(item.objectId)
    const direct: MeshOccurrence = {
      partKey: rootKey,
      objectId: item.objectId,
      componentIndex: null,
      mesh: object,
      componentTransform: IDENTITY,
      worldTransform: item.transform,
    }
    return { name: object.name, meshes: [direct] }
  }
  const meshes: MeshOccurrence[] = []
  for (const [componentIndex, component] of object.components.entries()) {
    checkSubtype(component.objectId)
    const target = meshOf(parts, component.part, component.objectId)
    if (target.kind !== 'mesh')
      stop('unsupported-component', 'component must reference a mesh')
    meshes.push({
      partKey: component.part,
      objectId: component.objectId,
      componentIndex,
      mesh: target,
      componentTransform: component.transform,
      worldTransform: multiply(item.transform, component.transform),
    })
    if (meshes.length % run.interval === 0) await run.checkpoint()
  }
  return { name: object.name, meshes }
}

async function placeItems(
  parts: ReadonlyMap<string, PartData>,
  rootKey: string,
  names: ReadonlyMap<string, string>,
  subtypes: Settings['subtypes'],
  run: Run,
): Promise<Placed[]> {
  const items = parts.get(rootKey)?.items ?? []
  // Validate every edge, including unused resources, after all parts exist.
  let work = 0
  for (const part of parts.values()) {
    for (const object of part.objects.values()) {
      if (object.kind === 'components') {
        for (const component of object.components) {
          if (meshOf(parts, component.part, component.objectId).kind !== 'mesh')
            stop('unsupported-component', 'component must reference a mesh')
          if (++work % run.interval === 0) await run.checkpoint()
        }
      }
      if (++work % run.interval === 0) await run.checkpoint()
    }
  }
  // Count each referenced mesh before allocating any instance/matrix pairs.
  const mesh = run.mesh
  const chargeOccurrence = (target: MeshObject): void => {
    if (mesh === null) return
    const { limits } = mesh
    mesh.charge('occurrences', 1, limits.maxOccurrences, 'mesh occurrences')
    mesh.charge(
      'expandedVertices',
      target.vertices.length / 3,
      limits.maxExpandedVertices,
      'expanded vertices',
    )
    mesh.charge(
      'expandedTriangles',
      target.triangleCount,
      limits.maxExpandedTriangles,
      'expanded triangles',
    )
  }
  let total = 0
  for (const item of items) {
    const object = meshOf(parts, rootKey, item.objectId)
    if (object.kind === 'mesh') {
      chargeOccurrence(object)
      total += object.vertices.length / 3
    } else {
      for (const component of object.components) {
        const target = meshOf(parts, component.part, component.objectId)
        if (target.kind !== 'mesh')
          stop('unsupported-component', 'component must reference a mesh')
        chargeOccurrence(target)
        total += target.vertices.length / 3
        if (total > run.limits.maxVertices)
          stop('limit-exceeded', 'too many transformed vertices')
        if (++work % run.interval === 0) await run.checkpoint()
      }
    }
    if (total > run.limits.maxVertices)
      stop('limit-exceeded', 'too many transformed vertices')
    if (++work % run.interval === 0) await run.checkpoint()
  }
  await run.checkpoint()
  const occurrences = new Map<string, number>()
  const out: Placed[] = []
  for (const [buildIndex, item] of items.entries()) {
    const entry = await expand(parts, rootKey, item, subtypes, run)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let count = 0
    for (const {
      mesh: { vertices: v },
      worldTransform: m,
    } of entry.meshes) {
      for (let i = 0; i < v.length; i += 3) {
        const x = v[i] ?? NaN
        const y = v[i + 1] ?? NaN
        const z = v[i + 2] ?? NaN
        const wx = m[0] * x + m[1] * y + m[2] * z + m[3]
        const wy = m[4] * x + m[5] * y + m[6] * z + m[7]
        const wz = m[8] * x + m[9] * y + m[10] * z + m[11]
        if (
          !Number.isFinite(wx) ||
          !Number.isFinite(wy) ||
          !Number.isFinite(wz)
        )
          stop('non-finite-number', 'transformed vertex is not finite')
        if (wx < minX) minX = wx
        if (wx > maxX) maxX = wx
        if (wy < minY) minY = wy
        if (wy > maxY) maxY = wy
        count++
        if (++work % run.interval === 0) await run.checkpoint()
      }
    }
    const occurrence = occurrences.get(item.objectId) ?? 0
    occurrences.set(item.objectId, occurrence + 1)
    out.push({
      def: item,
      key: {
        buildIndex,
        objectId: item.objectId,
        occurrence,
        name: names.get(item.objectId) ?? entry.name ?? '',
      },
      bounds: { minX, minY, maxX, maxY },
      vertexCount: count,
      occurrences: entry.meshes,
    })
  }
  return out
}

/** 1-based plate whose area fully contains the bounds, 0 for none touched. */
function plateOf(bounds: RectMm, bed: RectMm, plateCount: number): number {
  const width = bed.maxX - bed.minX
  const height = bed.maxY - bed.minY
  let contained = 0
  let touched = false
  for (let plate = 1; plate <= plateCount; plate++) {
    const [ox, oy] = plateOrigin(plate, plateCount, width, height)
    const area = {
      minX: ox + bed.minX,
      minY: oy + bed.minY,
      maxX: ox + bed.maxX,
      maxY: oy + bed.maxY,
    }
    const touches =
      bounds.minX <= area.maxX &&
      bounds.maxX >= area.minX &&
      bounds.minY <= area.maxY &&
      bounds.maxY >= area.minY
    if (!touches) continue
    touched = true
    const inside =
      bounds.minX >= area.minX &&
      bounds.maxX <= area.maxX &&
      bounds.minY >= area.minY &&
      bounds.maxY <= area.maxY
    if (!inside || contained !== 0)
      stop('item-crosses-plate', 'item is not inside exactly one plate')
    contained = plate
  }
  return touched ? contained : 0
}

// ---------------------------------------------------------------- entry point

interface CoreRead {
  readonly model: PlateModel
  readonly spans: ReadonlyMap<number, TransformSpan>
  readonly rootKey: string
  readonly selected: readonly Placed[]
}

/** The one strict pass shared by the bounds-only and mesh read modes. */
async function readCore(
  source: ZipSource,
  plate: number,
  run: Run,
): Promise<CoreRead> {
  run.check()
  const archive = await ZipArchive.open(guardedSource(source, run), {
    maxEntryBytes: run.limits.maxPartBytes,
  })
  const { root, parts: otherParts } = await modelParts(archive, run)
  const settings = await readModelSettings(archive, run)
  const plateCount = settings.plates.size === 0 ? 1 : settings.plates.size
  if (plate > plateCount) stop('plate-not-found', `plate ${plate}`)
  const project = await readProject(archive, run)
  const sequenceFacts = printSequence(project, settings.plates.get(plate))
  const primeTower = primeTowerFact(project.config)

  const partKeys = new Set([root, ...otherParts].map((p) => p.toLowerCase()))
  const uuids = new Set<string>()
  const parts = new Map<string, PartData>()
  for (const [position, part] of [root, ...otherParts].entries()) {
    const bytes = await readPart(archive, part, run)
    parts.set(
      part.toLowerCase(),
      await parseModelPart(bytes, part, position === 0, partKeys, uuids, run),
    )
  }

  const placed = await placeItems(
    parts,
    root.toLowerCase(),
    settings.names,
    settings.subtypes,
    run,
  )
  const selected: Placed[] = []
  let other = 0
  let off = 0
  for (const item of placed) {
    const on = plateOf(item.bounds, project.bed, plateCount)
    if (on === plate) selected.push(item)
    else if (on === 0) off++
    else other++
  }
  if (selected.length > run.limits.maxPlateItems)
    stop('limit-exceeded', 'too many items on the plate')
  if (!selected.some((item) => item.def.printable))
    stop('empty-plate', `plate ${plate}`)

  const width = project.bed.maxX - project.bed.minX
  const height = project.bed.maxY - project.bed.minY
  const [ox, oy] = plateOrigin(plate, plateCount, width, height)
  const model: PlateModel = Object.freeze({
    profile: PLATE_MODEL_PROFILE,
    plate,
    plateCount,
    bedMm: project.bed,
    // + 0 turns the -0 of row 0 into 0.
    plateOriginMm: Object.freeze([ox + 0, oy + 0] as const),
    blockedMm: Object.freeze(project.blocked),
    ...sequenceFacts,
    items: Object.freeze(
      selected.map((item) =>
        Object.freeze({
          key: item.key,
          printable: item.def.printable,
          transform: item.def.transform,
          worldBoundsMm: item.bounds,
          vertexCount: item.vertexCount,
        }),
      ),
    ),
    facts: Object.freeze({
      sliced: archive.has(`Metadata/plate_${plate}.gcode`),
      assemble: settings.assemble,
      primeTower,
      buildItemCount: placed.length,
      otherPlateItemCount: other,
      offPlateItemCount: off,
      nonPrintableOnPlateCount: selected.filter((item) => !item.def.printable)
        .length,
      entryNames: Object.freeze(archive.entries.map((entry) => entry.name)),
    }),
  })
  return {
    model,
    spans: new Map(
      selected.map((item) => [item.key.buildIndex, item.def.span]),
    ),
    rootKey: root.toLowerCase(),
    selected,
  }
}

function refusal<C extends PlateMeshRefusalCode>(
  code: C,
): { readonly ok: false; readonly code: C; readonly reason: string } {
  return { ok: false, code, reason: REASONS[code] }
}

/** Validates the caller request shared by both read modes. */
function admit(
  source: ZipSource,
  request: { readonly plate: number },
  options: unknown,
  mesh: boolean,
): { readonly run: Run; readonly plate: number } {
  if (!isRecord(options)) stop('invalid-request', 'options')
  const signal = options['signal']
  if (signal !== undefined && !(signal instanceof AbortSignal))
    stop('invalid-request', 'signal')
  let run: Run
  if (mesh) {
    const all = lowered(options['limits'], DEFAULT_PLATE_MESH_LIMITS)
    const base = {} as Record<keyof PlateModelLimits, number>
    for (const key of Object.keys(
      DEFAULT_PLATE_MODEL_LIMITS,
    ) as (keyof PlateModelLimits)[])
      base[key] = all[key]
    const budgets = {} as Record<keyof PlateMeshBudgets, number>
    for (const key of Object.keys(
      DEFAULT_PLATE_MESH_BUDGETS,
    ) as (keyof PlateMeshBudgets)[])
      budgets[key] = all[key]
    run = new Run(base, signal, new MeshBudget(budgets))
  } else run = new Run(resolveLimits(options['limits']), signal)
  if (
    !isRecord(request) ||
    typeof request.plate !== 'number' ||
    !Number.isSafeInteger(request.plate) ||
    request.plate < 1
  )
    stop('invalid-request', 'plate must be a positive integer')
  if (
    !isRecord(source) ||
    typeof source.read !== 'function' ||
    typeof source.size !== 'number'
  )
    stop('invalid-request', 'source')
  return { run, plate: request.plate }
}

/**
 * Reads one plate of a 3MF project under profile plate-model-v1. Never writes
 * to the source. Every refusal carries a stable code and a pt-BR reason.
 */
export async function readPlateModel(
  source: ZipSource,
  request: { readonly plate: number },
  options: PlateModelOptions = {},
): Promise<PlateModelResult> {
  try {
    const { run, plate } = admit(source, request, options, false)
    const { model, spans } = await readCore(source, plate, run)
    transformSpans.set(model, spans)
    return { ok: true, model }
  } catch (error) {
    // The ordinary mode never raises the mesh-only code.
    if (error instanceof Stop && error.code !== 'degenerate-geometry')
      return refusal(error.code)
    if (error instanceof XmlStrictError) return refusal(error.code)
    if (error instanceof ZipError) return refusal('unreadable-archive')
    throw error
  }
}

// ---------------------------------------------------------------- mesh mode

export interface PlateMeshOptions {
  readonly limits?: Partial<PlateMeshLimits>
  readonly signal?: AbortSignal
}

/**
 * One mesh reached by a selected build item. Internal view of parser-owned
 * storage: a consumer must copy what it publishes and never hand these arrays
 * out or write to them.
 */
export interface PlateMeshOccurrence {
  readonly partKey: string
  readonly objectId: string
  /** 0-based position in the root object's component list; null if direct. */
  readonly componentIndex: number | null
  /** Local millimetre x, y, z triples. */
  readonly positions: readonly number[]
  /** Validated triangle index triples in XML order. */
  readonly indices: readonly number[]
  readonly componentTransform: Matrix4
  readonly worldTransform: Matrix4
}

export interface PlateMeshItem {
  readonly key: PlateItemKey
  readonly printable: boolean
  readonly buildTransform: Matrix4
  readonly occurrences: readonly PlateMeshOccurrence[]
}

/** Validated plate facts plus the selected items' mesh occurrences. */
export interface PlateMeshSnapshot {
  readonly model: PlateModel
  /** Canonical lower-case key of the root model part. */
  readonly rootPartKey: string
  /** Items on the selected plate, in build order. */
  readonly items: readonly PlateMeshItem[]
}

/** Cancellation, work accounting and refusal for a mesh consumer. */
export interface PlateMeshContext {
  readonly budgets: Readonly<PlateMeshBudgets>
  /** Counts one work item and yields at most every 4,096 items. */
  step(): Promise<void>
  /** Refuses with cancelled when the signal is aborted. */
  check(): void
  refuse(code: PlateMeshRefusalCode, detail: string): never
}

export type PlateMeshResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly code: PlateMeshRefusalCode
      readonly reason: string
    }

/**
 * Reads one plate under plate-model-v1 with the same strict pass as
 * readPlateModel, additionally retaining triangle indices and occurrence
 * identity under lower-only mesh budgets. finish runs inside the same
 * refusal boundary; no partial value survives a refusal or cancellation.
 * Never writes to the source.
 */
export async function readPlateMeshModel<T>(
  source: ZipSource,
  request: { readonly plate: number },
  options: PlateMeshOptions,
  finish: (
    snapshot: PlateMeshSnapshot,
    context: PlateMeshContext,
  ) => Promise<T>,
): Promise<PlateMeshResult<T>> {
  try {
    const { run, plate } = admit(source, request, options, true)
    const budget = run.mesh
    if (budget === null) return stop('invalid-request', 'mesh mode')
    const core = await readCore(source, plate, run)
    const snapshot: PlateMeshSnapshot = {
      model: core.model,
      rootPartKey: core.rootKey,
      items: core.selected.map((item) => ({
        key: item.key,
        printable: item.def.printable,
        buildTransform: item.def.transform,
        occurrences: item.occurrences.map((occurrence) => ({
          partKey: occurrence.partKey,
          objectId: occurrence.objectId,
          componentIndex: occurrence.componentIndex,
          positions: occurrence.mesh.vertices,
          indices: occurrence.mesh.indices,
          componentTransform: occurrence.componentTransform,
          worldTransform: occurrence.worldTransform,
        })),
      })),
    }
    let work = 0
    const context: PlateMeshContext = {
      budgets: budget.limits,
      step: async () => {
        if (++work % run.interval === 0) await run.checkpoint()
      },
      check: () => run.check(),
      refuse: stop,
    }
    await run.checkpoint()
    const value = await finish(snapshot, context)
    run.check()
    return { ok: true, value }
  } catch (error) {
    if (error instanceof Stop) return refusal(error.code)
    if (error instanceof XmlStrictError) return refusal(error.code)
    if (error instanceof ZipError) return refusal('unreadable-archive')
    throw error
  }
}
