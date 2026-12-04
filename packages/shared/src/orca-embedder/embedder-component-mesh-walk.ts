// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py
// (_walk, _mesh, _objects, _part and the model/item part of _read) and src/embedder/geometry.py (from_3mf).
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py
//
// Deviation from the source: the source streams XML out of a zip archive. This port never reads an archive or
// parses XML. The caller supplies already-parsed model records (attribute text kept as strings, document order
// kept) and the component file names it already resolved. Item/plate assignment, model_settings parsing,
// project settings and every write path stay outside this module. Explicit limits bound the work; the source
// has none.

import type { Matrix4 } from './embedder-frames'

export const CORE_UNIT = 'millimeter'

export const IDENTITY: Matrix4 = Object.freeze([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]) as Matrix4

/** `<vertex>` attributes as written in the model file; absent attributes are `null`/omitted. */
export interface VertexRecord {
  readonly x?: string | null
  readonly y?: string | null
  readonly z?: string | null
}

/** `<triangle>` attributes as written in the model file. */
export interface TriangleRecord {
  readonly v1?: string | null
  readonly v2?: string | null
  readonly v3?: string | null
}

export interface MeshRecord {
  readonly vertices: readonly VertexRecord[]
  readonly triangles: readonly TriangleRecord[]
}

/**
 * `<component>`: `path` is the raw `p:path` attribute (absent → `null`). When `path` is non-empty the caller
 * must give `file`, the archive entry it already resolved the path to; otherwise the component lives in the
 * current file and `file` is ignored, as in the source `_resolve`.
 */
export interface ComponentRecord {
  readonly objectId?: string | null
  readonly transform?: string | null
  readonly path?: string | null
  readonly file?: string
}

/** `<object>` in document order. `mesh` absent → the object has no `<mesh>` element. */
export interface ObjectRecord {
  readonly id?: string | null
  readonly mesh?: MeshRecord | null
  readonly components?: readonly ComponentRecord[]
}

export interface ItemRecord {
  readonly objectId?: string | null
  readonly transform?: string | null
  readonly printable?: string | null
}

/** One model file. `unit` is the `<model unit>` attribute (absent → millimetre). Resources precede the build. */
export interface ModelFileRecord {
  readonly unit?: string | null
  readonly objects: readonly ObjectRecord[]
  readonly items: readonly ItemRecord[]
}

export interface PartSettings {
  readonly name?: string
  readonly subtype?: string
  readonly extruder?: string
}

/** Already-parsed `Metadata/model_settings.config` object entry (the source `_model_settings` output shape). */
export interface ObjectSettings {
  readonly name: string
  readonly extruder: string
  readonly layerHeight: string
  readonly parts: ReadonlyMap<string, PartSettings>
}

export interface WalkLimits {
  readonly maxFiles: number
  readonly maxObjects: number
  readonly maxVertices: number
  readonly maxTriangles: number
  readonly maxComponents: number
  readonly maxItems: number
}

export const DEFAULT_WALK_LIMITS: WalkLimits = Object.freeze({
  maxFiles: 64,
  maxObjects: 10_000,
  maxVertices: 5_000_000,
  maxTriangles: 10_000_000,
  maxComponents: 50_000,
  maxItems: 10_000,
})

export interface WalkInput {
  /** Main model entry name, already chosen by the caller (source `_main_name`). */
  readonly main: string
  readonly files: ReadonlyMap<string, ModelFileRecord>
  readonly settings?: ReadonlyMap<string | null, ObjectSettings>
  readonly limits?: Partial<WalkLimits>
}

export type BBox =
  readonly [] | readonly [number, number, number, number, number, number]

export interface MeshData {
  /** float32-rounded x y z ..., object-local. */
  readonly positions: readonly number[]
  readonly indices: readonly number[]
  readonly bbox: BBox
}

export interface Part {
  readonly id: string | null
  readonly name: string
  readonly subtype: string
  readonly matrix: Matrix4
  readonly file: string
  readonly extruder: string
}

export interface ModelObject {
  readonly id: string | null
  readonly name: string
  readonly index: number
  readonly parts: readonly Part[]
  readonly extruder: string
  readonly usesPath: boolean
  readonly plain: boolean
  readonly layerHeight: string
}

export interface BuildItem {
  /** Position among all build items of the main file, kept across dropped items. */
  readonly index: number
  readonly objectId: string | null
  readonly transform: Matrix4
  readonly printable: boolean
  /** 0-based repeat number of this object among kept items (model_settings `instance_id`). */
  readonly instance: number
}

export interface FileMesh {
  readonly file: string
  readonly objectId: string | null
  readonly mesh: MeshData
}

export interface WalkSuccess {
  readonly ok: true
  readonly main: string
  readonly objects: readonly ModelObject[]
  readonly items: readonly BuildItem[]
  /** Raw indexes of build items whose object is not a walked object (dropped silently by the source). */
  readonly droppedItems: readonly number[]
  readonly meshes: readonly FileMesh[]
}

export type WalkRefusalCode =
  | 'no_model'
  | 'missing_model_file'
  | 'bad_unit'
  | 'bad_xml'
  | 'bad_mesh'
  | 'nested_components'
  | 'limit_exceeded'

export type NestedReason = 'missing' | 'self_reference' | 'cycle' | 'not_mesh'

export interface WalkRefusal {
  readonly ok: false
  readonly code: WalkRefusalCode
  /** Accessible pt-BR message for people. */
  readonly message: string
  /** Technical detail (file, object or value); not translated. */
  readonly detail: string
  readonly file?: string
  readonly reason?: NestedReason
}

export type WalkResult = WalkSuccess | WalkRefusal

const MESSAGES: Readonly<Record<WalkRefusalCode, string>> = {
  no_model: 'O projeto não tem modelo 3D.',
  missing_model_file: 'Um arquivo de modelo referenciado não está no projeto.',
  bad_unit: 'A unidade do modelo não é suportada; use arquivos em milímetros.',
  bad_xml: 'O arquivo de modelo tem um valor inválido.',
  bad_mesh: 'Uma malha tem um triângulo fora dos seus vértices.',
  nested_components: 'Um componente não aponta para uma malha.',
  limit_exceeded: 'O modelo é grande demais para ser lido com segurança.',
}

class Refusal extends Error {
  constructor(
    readonly code: WalkRefusalCode,
    readonly detail: string,
    readonly file?: string,
    readonly reason?: NestedReason,
  ) {
    super(detail)
  }
}

const DIGITS = String.raw`\d(?:_?\d)*`
const FLOAT_RE = new RegExp(
  String.raw`^[+-]?(?:(?:(?:${DIGITS})?\.${DIGITS}|${DIGITS}\.?)(?:[eE][+-]?${DIGITS})?|inf|infinity|nan)$`,
  'i',
)
const INT_RE = new RegExp(String.raw`^[+-]?${DIGITS}$`)
const UINT32_MAX = 0xffff_ffffn

function bad(file: string, what: string): Refusal {
  return new Refusal('bad_xml', `${file}: ${what}`, file)
}

/** Python `float(text)` for ASCII input; `null`/absent is a TypeError there. */
function parseFloatText(text: string | null | undefined, file: string): number {
  if (text == null) throw bad(file, 'missing number')
  const t = text.trim()
  if (!FLOAT_RE.test(t))
    throw bad(file, `not a number: ${JSON.stringify(text)}`)
  const lower = t.toLowerCase().replace(/^[+-]/, '')
  const sign = t.startsWith('-') ? -1 : 1
  if (lower === 'inf' || lower === 'infinity') return sign * Infinity
  if (lower === 'nan') return NaN
  return Number(t.replaceAll('_', ''))
}

/** Python `int(text)` stored into `array("I")`: negative or > 2^32-1 overflows. */
function parseIndex(text: string | null | undefined, file: string): number {
  if (text == null) throw bad(file, 'missing index')
  const t = text.trim()
  if (!INT_RE.test(t))
    throw bad(file, `not an integer: ${JSON.stringify(text)}`)
  const value = BigInt(t.replaceAll('_', ''))
  if (value < 0n || value > UINT32_MAX)
    throw bad(file, `index out of range: ${t}`)
  return Number(value)
}

/** geometry.from_3mf: 12 numbers column by column → row-major mat4; blank → identity. */
function fromThreeMf(text: string | null | undefined, file: string): Matrix4 {
  if (text == null || text.trim() === '') return IDENTITY
  const a = text
    .trim()
    .split(/\s+/)
    .map((v) => parseFloatText(v, file))
  if (a.length !== 12) throw bad(file, 'a 3MF transform has 12 numbers')
  return Object.freeze([
    a[0],
    a[3],
    a[6],
    a[9],
    a[1],
    a[4],
    a[7],
    a[10],
    a[2],
    a[5],
    a[8],
    a[11],
    0,
    0,
    0,
    1,
  ]) as Matrix4
}

interface WalkedComponent {
  readonly file: string
  readonly objectId: string | null
  readonly transform: Matrix4
  readonly hasPath: boolean
}

interface WalkedObject {
  readonly mesh: MeshData | null
  readonly components: readonly WalkedComponent[]
}

interface WalkedFile {
  readonly objects: Map<string | null, WalkedObject>
  readonly items: readonly {
    objectId: string | null
    transform: Matrix4
    printable: boolean
  }[]
  readonly order: readonly (string | null)[]
}

function buildMesh(record: MeshRecord, file: string): MeshData {
  const positions: number[] = []
  for (const v of record.vertices) {
    positions.push(
      Math.fround(parseFloatText(v.x, file)),
      Math.fround(parseFloatText(v.y, file)),
      Math.fround(parseFloatText(v.z, file)),
    )
  }
  const indices: number[] = []
  for (const t of record.triangles) {
    indices.push(
      parseIndex(t.v1, file),
      parseIndex(t.v2, file),
      parseIndex(t.v3, file),
    )
  }
  return { positions, indices, bbox: [] }
}

/** Source `_mesh`: index bounds and the bounding box, run once the object closes. */
function finishMesh(oid: string | null, mesh: MeshData): MeshData {
  const count = Math.floor(mesh.positions.length / 3)
  if (mesh.indices.some((i) => i >= count)) {
    throw new Refusal(
      'bad_mesh',
      `object ${String(oid)} has a triangle outside its vertices`,
    )
  }
  if (mesh.positions.length === 0)
    return Object.freeze({ ...mesh, bbox: Object.freeze([]) as BBox })
  // Python min()/max(): keep the first value, replace only on a strict comparison (NaN never replaces).
  const p = mesh.positions
  const lo = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]
  const hi = [...lo]
  for (let n = 0; n < p.length; n += 1) {
    const k = n % 3
    const v = p[n] ?? 0
    if (v < (lo[k] ?? 0)) lo[k] = v
    if (v > (hi[k] ?? 0)) hi[k] = v
  }
  return Object.freeze({
    positions: Object.freeze(mesh.positions),
    indices: Object.freeze(mesh.indices),
    bbox: Object.freeze([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]) as BBox,
  })
}

function walkFile(name: string, record: ModelFileRecord): WalkedFile {
  if (record.unit != null && record.unit !== CORE_UNIT) {
    throw new Refusal(
      'bad_unit',
      `unit ${record.unit} is not supported; only millimetre files`,
      name,
    )
  }
  const objects = new Map<string | null, WalkedObject>()
  const order: (string | null)[] = []
  for (const obj of record.objects) {
    const oid = obj.id ?? null
    const mesh = obj.mesh == null ? null : buildMesh(obj.mesh, name)
    const components = (obj.components ?? []).map((c): WalkedComponent => {
      const hasPath = c.path != null
      let file = name
      if (c.path) {
        if (c.file === undefined)
          throw new Refusal('missing_model_file', c.path, c.path)
        file = c.file
      }
      return Object.freeze({
        file,
        objectId: c.objectId ?? null,
        transform: fromThreeMf(c.transform, name),
        hasPath,
      })
    })
    objects.set(oid, { mesh: mesh && finishMesh(oid, mesh), components })
    order.push(oid)
  }
  const items = record.items.map((it) => ({
    objectId: it.objectId ?? null,
    transform: fromThreeMf(it.transform, name),
    printable: it.printable !== '0',
  }))
  return { objects, items, order }
}

function checkLimits(input: WalkInput, limits: WalkLimits): void {
  if (input.files.size > limits.maxFiles)
    throw new Refusal('limit_exceeded', 'files')
  let objects = 0
  let vertices = 0
  let triangles = 0
  let components = 0
  let items = 0
  for (const record of input.files.values()) {
    objects += record.objects.length
    items += record.items.length
    for (const o of record.objects) {
      vertices += o.mesh?.vertices.length ?? 0
      triangles += o.mesh?.triangles.length ?? 0
      components += o.components?.length ?? 0
    }
  }
  const over: [string, number, number][] = [
    ['objects', objects, limits.maxObjects],
    ['vertices', vertices, limits.maxVertices],
    ['triangles', triangles, limits.maxTriangles],
    ['components', components, limits.maxComponents],
    ['items', items, limits.maxItems],
  ]
  for (const [what, count, max] of over) {
    if (count > max)
      throw new Refusal('limit_exceeded', `${what}: ${count} > ${max}`)
  }
}

/** Why a component target is not a mesh: absent, the object itself, a loop back to it, or more nesting. */
function nestedReason(
  models: ReadonlyMap<string, WalkedFile>,
  origin: readonly [string, string | null],
  target: readonly [string, string | null],
): NestedReason {
  const key = (f: string, id: string | null) => `${f}\u0000${id ?? '\u0001'}`
  if (!models.get(target[0])?.objects.has(target[1])) return 'missing'
  if (key(...origin) === key(...target)) return 'self_reference'
  const seen = new Set<string>()
  const stack = [target]
  while (stack.length > 0) {
    const [f, id] = stack.pop()!
    if (seen.has(key(f, id))) continue
    seen.add(key(f, id))
    for (const c of models.get(f)?.objects.get(id)?.components ?? []) {
      if (key(c.file, c.objectId) === key(...origin)) return 'cycle'
      stack.push([c.file, c.objectId])
    }
  }
  return 'not_mesh'
}

const NO_SETTINGS: ObjectSettings = Object.freeze({
  name: '',
  extruder: '1',
  layerHeight: '',
  parts: new Map<string, PartSettings>(),
})

function walkObjects(
  models: ReadonlyMap<string, WalkedFile>,
  main: string,
  settings: ReadonlyMap<string | null, ObjectSettings>,
): Map<string | null, ModelObject> {
  const top = models.get(main)!
  const referenced = new Set(top.items.map((it) => it.objectId))
  const out = new Map<string | null, ModelObject>()
  for (const oid of top.order.filter((o) => referenced.has(o))) {
    const { mesh, components } = top.objects.get(oid)!
    const info = settings.get(oid) ?? NO_SETTINGS
    const parts: Part[] =
      mesh !== null
        ? [
            Object.freeze({
              id: oid,
              name: info.name,
              subtype: 'normal_part',
              matrix: IDENTITY,
              file: main,
              extruder: '',
            }),
          ]
        : components.map((c) => {
            const target = models.get(c.file)?.objects.get(c.objectId)
            if (target === undefined || target.mesh === null) {
              throw new Refusal(
                'nested_components',
                `component ${String(c.objectId)} is not a mesh`,
                c.file,
                nestedReason(models, [main, oid], [c.file, c.objectId]),
              )
            }
            const p =
              (c.objectId === null ? undefined : info.parts.get(c.objectId)) ??
              {}
            return Object.freeze({
              id: c.objectId,
              name: p.name ?? '',
              subtype: p.subtype ?? 'normal_part',
              matrix: c.transform,
              file: c.file,
              extruder: p.extruder ?? '',
            })
          })
    out.set(
      oid,
      Object.freeze({
        id: oid,
        name: info.name || `object ${oid ?? 'None'}`,
        index: out.size + 1,
        parts: Object.freeze(parts),
        extruder: info.extruder,
        usesPath: components.some((c) => c.hasPath),
        plain: mesh !== null,
        layerHeight: info.layerHeight,
      }),
    )
  }
  return out
}

/**
 * Walk already-parsed model records the way the source `_read` walks a 3MF: the main file, then every file its
 * components name (first reference order), then the build-referenced objects with parts resolved one level
 * through components. Returns typed data or a typed refusal; never throws for record content.
 */
export function walkModel(input: WalkInput): WalkResult {
  try {
    const limits = { ...DEFAULT_WALK_LIMITS, ...input.limits }
    checkLimits(input, limits)
    const mainRecord = input.files.get(input.main)
    if (mainRecord === undefined)
      throw new Refusal('no_model', 'no 3D model in the project', input.main)
    const models = new Map<string, WalkedFile>([
      [input.main, walkFile(input.main, mainRecord)],
    ])
    for (const { components } of [
      ...models.get(input.main)!.objects.values(),
    ]) {
      for (const { file } of components) {
        if (models.has(file)) continue
        const record = input.files.get(file)
        if (record === undefined)
          throw new Refusal('missing_model_file', file, file)
        models.set(file, walkFile(file, record))
      }
    }
    const objects = walkObjects(models, input.main, input.settings ?? new Map())
    const seen = new Map<string | null, number>()
    const items: BuildItem[] = []
    const droppedItems: number[] = []
    models.get(input.main)!.items.forEach((it, index) => {
      if (!objects.has(it.objectId)) {
        droppedItems.push(index)
        return
      }
      const instance = seen.get(it.objectId) ?? 0
      seen.set(it.objectId, instance + 1)
      items.push(Object.freeze({ index, ...it, instance }))
    })
    const meshes: FileMesh[] = []
    for (const [file, walked] of models) {
      for (const [objectId, { mesh }] of walked.objects) {
        if (mesh !== null) meshes.push(Object.freeze({ file, objectId, mesh }))
      }
    }
    return Object.freeze({
      ok: true,
      main: input.main,
      objects: Object.freeze([...objects.values()]),
      items: Object.freeze(items),
      droppedItems: Object.freeze(droppedItems),
      meshes: Object.freeze(meshes),
    })
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return Object.freeze({
      ok: false,
      code: error.code,
      message: MESSAGES[error.code],
      detail: error.detail,
      ...(error.file === undefined ? {} : { file: error.file }),
      ...(error.reason === undefined ? {} : { reason: error.reason }),
    })
  }
}
