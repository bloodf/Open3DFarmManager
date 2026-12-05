// SPDX-License-Identifier: AGPL-3.0-or-later
// Original implementation of the source-identifiable mesh read model described
// in docs/architecture/library-mesh-read-model.md. It shares the strict
// plate-model-v1 pass in 3mf-plate-model.ts; there is no second parser.

import {
  PLATE_MODEL_PROFILE,
  readPlateMeshModel,
  type Matrix4,
  type PlateMeshContext,
  type PlateMeshItem,
  type PlateMeshLimits,
  type PlateMeshOccurrence,
  type PlateMeshRefusalCode,
  type PlateMeshSnapshot,
  type RectMm,
} from './3mf-plate-model.ts'
import type { ZipSource } from './zip.ts'

export const LIBRARY_MESH_PROFILE = 'library-mesh-v1'

/** Cross-product length below which a triangle has no valid area. */
const MIN_CROSS_LENGTH = 1e-12

/** Logical output accounting: numbers, containers and strings. */
const NUMBER_BYTES = 8
const CONTAINER_BYTES = 64
const MATRIX_BYTES = CONTAINER_BYTES + 16 * NUMBER_BYTES

export type LibraryMeshRefusalCode = PlateMeshRefusalCode

export interface LibraryMeshRootKey {
  /** 0-based position in the complete root build order. */
  readonly buildIndex: number
  /** Root build target object ID. */
  readonly objectId: string
  /** 0-based occurrence of objectId among all build items. */
  readonly occurrence: number
}

export type LibraryMeshComponentKey =
  | { readonly kind: 'direct' }
  | {
      readonly kind: 'component'
      /** 0-based position in the root object's original component list. */
      readonly componentIndex: number
      readonly partKey: string
      readonly objectId: string
    }

export interface LibraryMeshInstanceKey {
  readonly root: LibraryMeshRootKey
  readonly rootPartKey: string
  readonly component: LibraryMeshComponentKey
}

/** One local mesh geometry per (partKey, objectId). */
export interface LibraryMeshGeometry {
  /** Canonical lower-case model part key. */
  readonly partKey: string
  readonly objectId: string
  /** Local millimetre x, y, z triples. */
  readonly positionsMm: readonly number[]
  /** Original triangle index triples in XML triangle order. */
  readonly indices: readonly number[]
}

export interface LibraryMeshInstance {
  readonly key: LibraryMeshInstanceKey
  /** Position of the referenced geometry in LibraryMeshModel.geometries. */
  readonly geometryIndex: number
  readonly buildTransform: Matrix4
  /** Identity for a direct mesh. */
  readonly componentTransform: Matrix4
  /** buildTransform · componentTransform (project frame). */
  readonly worldTransform: Matrix4
  /** T(-plateOriginMm.x, -plateOriginMm.y, 0) · worldTransform. */
  readonly plateTransform: Matrix4
  /** Local positions through plateTransform, same order as the geometry. */
  readonly platePositionsMm: readonly number[]
}

/**
 * Read-only geometry of one plate. It is unbound: no source digest or version
 * is attached until a server facade verifies the registered source bytes.
 */
export interface LibraryMeshModel {
  readonly profile: typeof LIBRARY_MESH_PROFILE
  readonly baseProfile: typeof PLATE_MODEL_PROFILE
  readonly units: 'mm'
  readonly binding: 'unbound'
  readonly plate: number
  readonly bedMm: RectMm
  readonly plateOriginMm: readonly [number, number]
  /** In first selected-instance reference order. */
  readonly geometries: readonly LibraryMeshGeometry[]
  /** Printable selected instances in build order, then component order. */
  readonly instances: readonly LibraryMeshInstance[]
}

export type LibraryMeshResult =
  | { readonly ok: true; readonly model: LibraryMeshModel }
  | {
      readonly ok: false
      readonly code: LibraryMeshRefusalCode
      readonly reason: string
    }

export interface LibraryMeshOptions {
  readonly limits?: Partial<PlateMeshLimits>
  readonly signal?: AbortSignal
}

/**
 * Reads one plate's printable mesh instances with source identity. Never
 * writes to the source; every refusal has a stable code and a pt-BR reason.
 */
export async function readLibraryMeshModel(
  source: ZipSource,
  request: { readonly plate: number },
  options: LibraryMeshOptions = {},
): Promise<LibraryMeshResult> {
  const result = await readPlateMeshModel(source, request, options, build)
  return result.ok ? { ok: true, model: result.value } : result
}

// ---------------------------------------------------------------- accounting

class OutputBudget {
  private used = 0
  constructor(
    private readonly limit: number,
    private readonly context: PlateMeshContext,
  ) {}

  add(bytes: number): void {
    const next = this.used + bytes
    if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(next))
      this.context.refuse('limit-exceeded', 'output size overflow')
    if (next > this.limit)
      this.context.refuse('limit-exceeded', 'output payload exceeds the limit')
    this.used = next
  }

  numbers(count: number): void {
    if (!Number.isSafeInteger(count) || count > Number.MAX_SAFE_INTEGER / 8)
      this.context.refuse('limit-exceeded', 'output size overflow')
    this.add(CONTAINER_BYTES + count * NUMBER_BYTES)
  }

  text(value: string): void {
    this.add(new TextEncoder().encode(value).length)
  }
}

function geometryId(partKey: string, objectId: string): string {
  return `${partKey}\u0000${objectId}`
}

interface Plan {
  readonly geometries: readonly PlateMeshOccurrence[]
  readonly instances: readonly {
    readonly item: PlateMeshItem
    readonly occurrence: PlateMeshOccurrence
    readonly geometryIndex: number
  }[]
}

/** Selects printable instances and charges the whole result before allocation. */
async function plan(
  snapshot: PlateMeshSnapshot,
  context: PlateMeshContext,
): Promise<Plan> {
  const output = new OutputBudget(context.budgets.maxOutputBytes, context)
  const { model, rootPartKey } = snapshot
  // Top record, its strings, bed, origin and the two lists.
  output.add(CONTAINER_BYTES)
  for (const text of [
    LIBRARY_MESH_PROFILE,
    PLATE_MODEL_PROFILE,
    'mm',
    'unbound',
  ])
    output.text(text)
  output.add(NUMBER_BYTES)
  output.add(CONTAINER_BYTES + 4 * NUMBER_BYTES)
  output.numbers(2)
  output.add(2 * CONTAINER_BYTES)

  const seen = new Map<string, number>()
  const geometries: PlateMeshOccurrence[] = []
  const instances: Plan['instances'][number][] = []
  for (const item of snapshot.items) {
    if (!item.printable) continue
    for (const occurrence of item.occurrences) {
      const id = geometryId(occurrence.partKey, occurrence.objectId)
      let geometryIndex = seen.get(id)
      if (geometryIndex === undefined) {
        geometryIndex = geometries.length
        output.add(CONTAINER_BYTES)
        output.text(occurrence.partKey)
        output.text(occurrence.objectId)
        output.numbers(occurrence.positions.length)
        output.numbers(occurrence.indices.length)
        seen.set(id, geometryIndex)
        geometries.push(occurrence)
      }
      // Instance record, key, root key, component key and four matrices.
      output.add(3 * CONTAINER_BYTES + NUMBER_BYTES)
      output.add(2 * NUMBER_BYTES)
      output.text(item.key.objectId)
      output.text(rootPartKey)
      output.add(CONTAINER_BYTES)
      if (occurrence.componentIndex === null) output.text('direct')
      else {
        output.text('component')
        output.add(NUMBER_BYTES)
        output.text(occurrence.partKey)
        output.text(occurrence.objectId)
      }
      output.add(4 * MATRIX_BYTES)
      output.numbers(occurrence.positions.length)
      instances.push({ item, occurrence, geometryIndex })
      await context.step()
    }
  }
  if (instances.length === 0)
    context.refuse('empty-plate', `plate ${model.plate}`)
  return { geometries, instances }
}

// ---------------------------------------------------------------- geometry

/** Refuses a triangle whose cross product is non-finite or below the cutoff. */
function checkTriangle(
  p: readonly number[],
  a: number,
  b: number,
  c: number,
  context: PlateMeshContext,
): void {
  const at = (i: number): number => p[i] ?? NaN
  const ux = at(b * 3) - at(a * 3)
  const uy = at(b * 3 + 1) - at(a * 3 + 1)
  const uz = at(b * 3 + 2) - at(a * 3 + 2)
  const vx = at(c * 3) - at(a * 3)
  const vy = at(c * 3 + 1) - at(a * 3 + 1)
  const vz = at(c * 3 + 2) - at(a * 3 + 2)
  const cx = uy * vz - uz * vy
  const cy = uz * vx - ux * vz
  const cz = ux * vy - uy * vx
  const squared = cx * cx + cy * cy + cz * cz
  if (![cx, cy, cz, squared].every(Number.isFinite))
    context.refuse('non-finite-number', 'triangle cross product')
  if (Math.sqrt(squared) < MIN_CROSS_LENGTH)
    context.refuse('degenerate-geometry', 'triangle without area')
}

async function checkTriangles(
  positions: readonly number[],
  indices: readonly number[],
  context: PlateMeshContext,
): Promise<void> {
  for (let t = 0; t < indices.length; t += 3) {
    checkTriangle(
      positions,
      indices[t] ?? NaN,
      indices[t + 1] ?? NaN,
      indices[t + 2] ?? NaN,
      context,
    )
    await context.step()
  }
}

/** Normalizes -0 to 0 so published literals are stable. */
function clean(value: number): number {
  return value + 0
}

function frozenMatrix(m: Matrix4): Matrix4 {
  return Object.freeze(m.map(clean) as unknown as Matrix4)
}

function plateMatrix(
  world: Matrix4,
  [ox, oy]: readonly [number, number],
  context: PlateMeshContext,
): Matrix4 {
  const m = [...world]
  m[3] = (m[3] ?? NaN) - ox
  m[7] = (m[7] ?? NaN) - oy
  if (!m.every(Number.isFinite))
    context.refuse('non-finite-number', 'plate transform is not finite')
  return m as unknown as Matrix4
}

async function transformed(
  positions: readonly number[],
  m: Matrix4,
  context: PlateMeshContext,
): Promise<readonly number[]> {
  const out = new Array<number>(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? NaN
    const y = positions[i + 1] ?? NaN
    const z = positions[i + 2] ?? NaN
    const px = m[0] * x + m[1] * y + m[2] * z + m[3]
    const py = m[4] * x + m[5] * y + m[6] * z + m[7]
    const pz = m[8] * x + m[9] * y + m[10] * z + m[11]
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz))
      context.refuse('non-finite-number', 'plate position is not finite')
    out[i] = clean(px)
    out[i + 1] = clean(py)
    out[i + 2] = clean(pz)
    await context.step()
  }
  return Object.freeze(out)
}

async function copied(
  values: readonly number[],
  context: PlateMeshContext,
): Promise<readonly number[]> {
  const out = new Array<number>(values.length)
  for (let i = 0; i < values.length; i++) {
    out[i] = clean(values[i] ?? NaN)
    if (i % 3 === 2) await context.step()
  }
  return Object.freeze(out)
}

async function build(
  snapshot: PlateMeshSnapshot,
  context: PlateMeshContext,
): Promise<LibraryMeshModel> {
  context.check()
  const { model, rootPartKey } = snapshot
  const { geometries, instances } = await plan(snapshot, context)
  // Local checks first: a collinear source triangle refuses in any placement.
  for (const geometry of geometries)
    await checkTriangles(geometry.positions, geometry.indices, context)

  const outGeometries: LibraryMeshGeometry[] = []
  for (const geometry of geometries) {
    outGeometries.push(
      Object.freeze({
        partKey: geometry.partKey,
        objectId: geometry.objectId,
        positionsMm: await copied(geometry.positions, context),
        indices: await copied(geometry.indices, context),
      }),
    )
  }

  const origin = model.plateOriginMm
  const outInstances: LibraryMeshInstance[] = []
  for (const { item, occurrence, geometryIndex } of instances) {
    const plateTransform = plateMatrix(
      occurrence.worldTransform,
      origin,
      context,
    )
    const platePositionsMm = await transformed(
      occurrence.positions,
      plateTransform,
      context,
    )
    // Placement may collapse a valid local triangle; never drop it.
    await checkTriangles(platePositionsMm, occurrence.indices, context)
    const component: LibraryMeshComponentKey =
      occurrence.componentIndex === null
        ? Object.freeze({ kind: 'direct' })
        : Object.freeze({
            kind: 'component',
            componentIndex: occurrence.componentIndex,
            partKey: occurrence.partKey,
            objectId: occurrence.objectId,
          })
    outInstances.push(
      Object.freeze({
        key: Object.freeze({
          root: Object.freeze({
            buildIndex: item.key.buildIndex,
            objectId: item.key.objectId,
            occurrence: item.key.occurrence,
          }),
          rootPartKey,
          component,
        }),
        geometryIndex,
        buildTransform: frozenMatrix(item.buildTransform),
        componentTransform: frozenMatrix(occurrence.componentTransform),
        worldTransform: frozenMatrix(occurrence.worldTransform),
        plateTransform: frozenMatrix(plateTransform),
        platePositionsMm,
      }),
    )
  }
  context.check()
  return Object.freeze({
    profile: LIBRARY_MESH_PROFILE,
    baseProfile: PLATE_MODEL_PROFILE,
    units: 'mm',
    binding: 'unbound',
    plate: model.plate,
    bedMm: Object.freeze({ ...model.bedMm }),
    plateOriginMm: Object.freeze([clean(origin[0]), clean(origin[1])] as const),
    geometries: Object.freeze(outGeometries),
    instances: Object.freeze(outInstances),
  })
}
