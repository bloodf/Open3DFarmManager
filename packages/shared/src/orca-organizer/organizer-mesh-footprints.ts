// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

import type { OrganizerXY } from './organizer-shape-bounds.ts'

/**
 * Mesh projection for the organizer arranger: `_mat_from_3mf`, the transform
 * walk of `Package._collect`, `_mesh_arrays`, `_silhouette` and `_hull_parts`.
 * Non-finite world coordinates after a transform are refused.
 * Input is an explicit snapshot of already-parsed 3MF data; nothing here reads
 * archives, XML or project settings. Output is triangle soup in world XY, the
 * same representation the source rasterises; no polygon union is computed.
 */

export type OrganizerVertex3 = readonly [number, number, number]
export type OrganizerTriangleIndices = readonly [number, number, number]
export type OrganizerXYTriangle = readonly [
  OrganizerXY,
  OrganizerXY,
  OrganizerXY,
]

/** 3MF `transform` attribute values in wire order (3x3 column-major, then translation). */
export type OrganizerTransform = readonly number[]

/** Attribute values of `<vertex x y z>` and `<triangle v1 v2 v3>`, in document order. */
export type OrganizerMeshSnapshot = {
  readonly vertices: readonly {
    readonly x: number
    readonly y: number
    readonly z: number
  }[]
  readonly triangles: readonly {
    readonly v1: number
    readonly v2: number
    readonly v3: number
  }[]
}

/** A 3MF `<object>`: a mesh (with its resolved Orca part subtype) or components. */
export type OrganizerObjectSnapshot =
  | {
      readonly kind: 'mesh'
      /** Orca `subtype` from model_settings; absent means `normal_part`. */
      readonly subtype?: string
      readonly mesh: OrganizerMeshSnapshot
    }
  | {
      readonly kind: 'components'
      readonly components: readonly {
        readonly transform?: OrganizerTransform
        readonly object: OrganizerObjectSnapshot
      }[]
    }

export type OrganizerBuildItemSnapshot = {
  /** Position among `<build><item>` tags. */
  readonly index: number
  readonly objectId: string
  readonly transform?: OrganizerTransform
  readonly object: OrganizerObjectSnapshot
}

export type OrganizerPlateSnapshot = {
  /** Model `unit` attribute; absent means millimeter. */
  readonly unit?: string
  readonly items: readonly OrganizerBuildItemSnapshot[]
}

/** One mesh part: world vertices and its vertex-index triangles. */
export type OrganizerMeshPart = {
  readonly vertices: readonly OrganizerVertex3[]
  readonly triangles: readonly OrganizerTriangleIndices[]
}

export type OrganizerMeshRefusalReason =
  | 'invalid-snapshot'
  | 'unsupported-unit'
  | 'invalid-identity'
  | 'duplicate-item-index'
  | 'invalid-transform'
  | 'invalid-vertex'
  | 'invalid-triangle'
  | 'empty-parts'
  | 'limit-exceeded'

export type OrganizerMeshRefusal = {
  readonly kind: 'refused'
  readonly reason: OrganizerMeshRefusalReason
  /** Accessible pt-BR text for the operator. */
  readonly message: string
}

export const ORGANIZER_MESH_LIMITS = {
  items: 512,
  componentDepth: 32,
  /** Object visits, so shared or cyclic component references stay bounded. */
  objects: 16_384,
  parts: 4096,
  vertices: 500_000,
  triangles: 1_000_000,
  identityLength: 256,
} as const

const MESSAGES: Record<OrganizerMeshRefusalReason, string> = {
  'invalid-snapshot': 'Os dados da malha estão ausentes ou malformados.',
  'unsupported-unit':
    'Unidade do 3MF não suportada; apenas arquivos em milímetros.',
  'invalid-identity':
    'Um item da mesa tem índice ou identificador de objeto inválido.',
  'duplicate-item-index': 'Dois itens da mesa usam o mesmo índice.',
  'invalid-transform':
    'Uma transformação precisa de exatamente 12 números finitos.',
  'invalid-vertex': 'Um vértice precisa de coordenadas x, y e z finitas.',
  'invalid-triangle': 'Um triângulo aponta para um vértice inexistente.',
  'empty-parts': 'Não há peças de malha para projetar.',
  'limit-exceeded': 'A malha excede o limite de tamanho suportado.',
}

function refuse(reason: OrganizerMeshRefusalReason): OrganizerMeshRefusal {
  return { kind: 'refused', reason, message: MESSAGES[reason] }
}

type Row = readonly [number, number, number, number]
/** Top three rows of a 4x4 affine matrix whose last row is (0, 0, 0, 1). */
type Affine = readonly [Row, Row, Row]
type Wire = readonly [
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

const IDENTITY: Affine = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
]

/** `_mat_from_3mf`: absent means identity; the 3x3 block is transposed from wire order. */
function affineFrom3mf(values: OrganizerTransform | undefined): Affine | null {
  if (values === undefined) return IDENTITY
  if (!Array.isArray(values) || values.length !== 12) return null
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    return null
  }
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11] =
    values as unknown as Wire
  return [
    [a0, a3, a6, a9],
    [a1, a4, a7, a10],
    [a2, a5, a8, a11],
  ]
}

/** `mat @ sub_mat` for 4x4 affine matrices with a (0, 0, 0, 1) last row. */
function compose(m: Affine, [n0, n1, n2]: Affine): Affine {
  const row = ([a, b, c, t]: Row): Row => [
    a * n0[0] + b * n1[0] + c * n2[0],
    a * n0[1] + b * n1[1] + c * n2[1],
    a * n0[2] + b * n1[2] + c * n2[2],
    a * n0[3] + b * n1[3] + c * n2[3] + t,
  ]
  return [row(m[0]), row(m[1]), row(m[2])]
}

function apply(m: Affine, [x, y, z]: OrganizerVertex3): OrganizerVertex3 {
  const row = ([a, b, c, t]: Row) => a * x + b * y + c * z + t
  return [row(m[0]), row(m[1]), row(m[2])]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isIndexTriple(t: readonly unknown[], count: number): boolean {
  return (
    t.length === 3 &&
    t.every(
      (i) =>
        Number.isSafeInteger(i) && (i as number) >= 0 && (i as number) < count,
    )
  )
}

/**
 * `_mesh_arrays`: vertex and triangle arrays in document order. Negative or
 * out-of-range indices are refused (NumPy would wrap or raise).
 */
export function organizerMeshArrays(
  mesh: OrganizerMeshSnapshot | null | undefined,
):
  | { readonly kind: 'mesh'; readonly part: OrganizerMeshPart }
  | OrganizerMeshRefusal {
  if (
    !isRecord(mesh) ||
    !Array.isArray(mesh.vertices) ||
    !Array.isArray(mesh.triangles)
  ) {
    return refuse('invalid-snapshot')
  }
  if (mesh.vertices.length > ORGANIZER_MESH_LIMITS.vertices)
    return refuse('limit-exceeded')
  if (mesh.triangles.length > ORGANIZER_MESH_LIMITS.triangles)
    return refuse('limit-exceeded')
  const vertices: OrganizerVertex3[] = []
  for (const v of mesh.vertices) {
    if (!isRecord(v)) return refuse('invalid-vertex')
    const xyz = [v.x, v.y, v.z]
    if (!xyz.every((c) => typeof c === 'number' && Number.isFinite(c)))
      return refuse('invalid-vertex')
    vertices.push(xyz as unknown as OrganizerVertex3)
  }
  const triangles: OrganizerTriangleIndices[] = []
  for (const t of mesh.triangles) {
    if (!isRecord(t)) return refuse('invalid-triangle')
    const idx = [t.v1, t.v2, t.v3]
    if (!isIndexTriple(idx, vertices.length)) return refuse('invalid-triangle')
    triangles.push(idx as unknown as OrganizerTriangleIndices)
  }
  return { kind: 'mesh', part: { vertices, triangles } }
}

type Budget = {
  objects: number
  parts: number
  vertices: number
  triangles: number
}

/**
 * `Package._collect`: walk an object, composing component transforms, and
 * append each normal part with at least one triangle in world coordinates.
 * Other subtypes (modifiers, blockers) are skipped, as in the source.
 */
function collect(
  object: OrganizerObjectSnapshot,
  mat: Affine,
  parts: OrganizerMeshPart[],
  depth: number,
  budget: Budget,
): OrganizerMeshRefusal | null {
  if (++budget.objects > ORGANIZER_MESH_LIMITS.objects) {
    return refuse('limit-exceeded')
  }
  if (depth > ORGANIZER_MESH_LIMITS.componentDepth)
    return refuse('limit-exceeded')
  if (!isRecord(object)) return refuse('invalid-snapshot')
  if (object.kind === 'mesh') {
    if (object.subtype !== undefined && typeof object.subtype !== 'string')
      return refuse('invalid-snapshot')
    if ((object.subtype ?? 'normal_part') !== 'normal_part') return null
    const arrays = organizerMeshArrays(object.mesh)
    if (arrays.kind === 'refused') return arrays
    const { vertices, triangles } = arrays.part
    budget.vertices += vertices.length
    budget.triangles += triangles.length
    if (budget.vertices > ORGANIZER_MESH_LIMITS.vertices)
      return refuse('limit-exceeded')
    if (budget.triangles > ORGANIZER_MESH_LIMITS.triangles)
      return refuse('limit-exceeded')
    if (triangles.length === 0) return null
    if (++budget.parts > ORGANIZER_MESH_LIMITS.parts)
      return refuse('limit-exceeded')
    const world = vertices.map((v) => apply(mat, v))
    if (!world.every((v) => v.every(Number.isFinite)))
      return refuse('invalid-transform')
    parts.push({ vertices: world, triangles })
    return null
  }
  if (object.kind !== 'components' || !Array.isArray(object.components))
    return refuse('invalid-snapshot')
  for (const component of object.components) {
    if (typeof component !== 'object' || component === null) {
      return refuse('invalid-snapshot')
    }
    const sub = affineFrom3mf(component.transform)
    if (sub === null) return refuse('invalid-transform')
    const failed = collect(
      component.object,
      compose(mat, sub),
      parts,
      depth + 1,
      budget,
    )
    if (failed) return failed
  }
  return null
}

function validParts(parts: unknown): parts is readonly OrganizerMeshPart[] {
  return (
    Array.isArray(parts) &&
    parts.every(
      (p) =>
        isRecord(p) &&
        Array.isArray(p.vertices) &&
        Array.isArray(p.triangles) &&
        p.vertices.every(
          (v: unknown) =>
            Array.isArray(v) &&
            v.length === 3 &&
            v.every((c) => typeof c === 'number' && Number.isFinite(c)),
        ) &&
        p.triangles.every(
          (t: unknown) =>
            Array.isArray(t) &&
            isIndexTriple(t, (p.vertices as unknown[]).length),
        ),
    )
  )
}

function checkParts(parts: unknown): OrganizerMeshRefusal | null {
  if (!Array.isArray(parts)) return refuse('invalid-snapshot')
  if (parts.length === 0) return refuse('empty-parts')
  if (parts.length > ORGANIZER_MESH_LIMITS.parts)
    return refuse('limit-exceeded')
  let vertices = 0
  let triangles = 0
  for (const p of parts) {
    vertices += isRecord(p) && Array.isArray(p.vertices) ? p.vertices.length : 0
    triangles +=
      isRecord(p) && Array.isArray(p.triangles) ? p.triangles.length : 0
  }
  if (
    vertices > ORGANIZER_MESH_LIMITS.vertices ||
    triangles > ORGANIZER_MESH_LIMITS.triangles
  ) {
    return refuse('limit-exceeded')
  }
  return validParts(parts) ? null : refuse('invalid-snapshot')
}

/**
 * `_silhouette`: every triangle of every part projected to XY, in part then
 * triangle order, dropping those with |2 * area| <= 1e-12 (vertical faces).
 * Their union is the top-down footprint; holes and concavities are kept
 * because no hull or bounding box is taken.
 */
export function organizerSilhouette(parts: readonly OrganizerMeshPart[]):
  | {
      readonly kind: 'silhouette'
      readonly triangles: readonly OrganizerXYTriangle[]
    }
  | OrganizerMeshRefusal {
  const invalid = checkParts(parts)
  if (invalid) return invalid
  const triangles: OrganizerXYTriangle[] = []
  for (const { vertices, triangles: tris } of parts) {
    // Indices were range-checked by checkParts.
    const xy = (i: number): OrganizerXY => {
      const [x, y] = vertices[i]!
      return [x, y]
    }
    for (const [i, j, k] of tris) {
      const a = xy(i)
      const b = xy(j)
      const c = xy(k)
      const e1x = b[0] - a[0]
      const e1y = b[1] - a[1]
      const e2x = c[0] - a[0]
      const e2y = c[1] - a[1]
      if (Math.abs(e1x * e2y - e1y * e2x) > 1e-12) triangles.push([a, b, c])
    }
  }
  return { kind: 'silhouette', triangles }
}

/** `np.round(x, 6)`: scale, round half to even, unscale. */
function round6(x: number): number {
  const y = x * 1e6
  const r = Math.abs(y % 1) === 0.5 ? 2 * Math.round(y / 2) : Math.round(y)
  return r / 1e6 + 0 // + 0 folds -0 into 0, as np.unique compares them equal
}

/**
 * `_hull_parts`: all part vertices replaced by their XY convex hull (monotone
 * chain on 1e-6-rounded points) as one flat part at z = 0, fanned from the
 * first hull vertex. Collinear or single-point input keeps the original parts.
 */
export function organizerHullParts(parts: readonly OrganizerMeshPart[]):
  | {
      readonly kind: 'hull'
      readonly ring: readonly OrganizerXY[]
      readonly parts: readonly OrganizerMeshPart[]
    }
  | { readonly kind: 'unchanged'; readonly parts: readonly OrganizerMeshPart[] }
  | OrganizerMeshRefusal {
  const invalid = checkParts(parts)
  if (invalid) return invalid
  const rounded = parts.flatMap((p) =>
    p.vertices.map(([x, y]): OrganizerXY => [round6(x), round6(y)]),
  )
  rounded.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const pts = rounded.filter((p, i) => {
    const prev = rounded[i - 1]
    return prev === undefined || p[0] !== prev[0] || p[1] !== prev[1]
  })

  const chain = (seq: readonly OrganizerXY[]): OrganizerXY[] => {
    const h: OrganizerXY[] = []
    for (const [x, y] of seq) {
      while (h.length >= 2) {
        const p1 = h[h.length - 1]!
        const p2 = h[h.length - 2]!
        if ((p1[0] - p2[0]) * (y - p2[1]) - (p1[1] - p2[1]) * (x - p2[0]) > 0)
          break
        h.pop()
      }
      h.push([x, y])
    }
    return h.slice(0, -1)
  }
  const ring = [...chain(pts), ...chain([...pts].reverse())]
  if (ring.length < 3) return { kind: 'unchanged', parts }
  const vertices = ring.map(([x, y]): OrganizerVertex3 => [x, y, 0])
  const triangles: OrganizerTriangleIndices[] = []
  for (let i = 1; i < ring.length - 1; i++) triangles.push([0, i, i + 1])
  return { kind: 'hull', ring, parts: [{ vertices, triangles }] }
}

export type OrganizerItemFootprint = {
  readonly index: number
  readonly objectId: string
  /** World-space normal parts, in source traversal order; empty when none have triangles. */
  readonly parts: readonly OrganizerMeshPart[]
  /** `_silhouette(parts)`; empty when every face is vertical or there are no parts. */
  readonly silhouette: readonly OrganizerXYTriangle[]
  /**
   * Print-by-object clearance shape. Only computed when `clearance > 0`, as in
   * `_plan`; then the arranger rasterises the hull instead of the outline.
   */
  readonly clearance:
    | { readonly kind: 'not-requested' }
    | { readonly kind: 'no-parts' }
    | Exclude<ReturnType<typeof organizerHullParts>, OrganizerMeshRefusal>
}

/**
 * Prepare per-item world parts, outline silhouettes and, for print-by-object
 * clearance, convex hull parts, from an explicit plate snapshot. Items keep
 * input order; equal object ids (instances) are independent items.
 */
export function prepareOrganizerMeshFootprints(
  snapshot: OrganizerPlateSnapshot | null | undefined,
  options: { readonly clearance?: number } = {},
):
  | {
      readonly kind: 'prepared'
      readonly items: readonly OrganizerItemFootprint[]
    }
  | OrganizerMeshRefusal {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.items))
    return refuse('invalid-snapshot')
  const clearance = options.clearance ?? 0
  if (
    typeof clearance !== 'number' ||
    !Number.isFinite(clearance) ||
    clearance < 0
  ) {
    return refuse('invalid-snapshot')
  }
  if (snapshot.unit !== undefined && snapshot.unit !== 'millimeter')
    return refuse('unsupported-unit')
  if (snapshot.items.length > ORGANIZER_MESH_LIMITS.items)
    return refuse('limit-exceeded')

  const budget: Budget = { objects: 0, parts: 0, vertices: 0, triangles: 0 }
  const seen = new Set<number>()
  const items: OrganizerItemFootprint[] = []
  for (const item of snapshot.items) {
    if (typeof item !== 'object' || item === null) {
      return refuse('invalid-snapshot')
    }
    if (
      !Number.isSafeInteger(item.index) ||
      item.index < 0 ||
      typeof item.objectId !== 'string' ||
      item.objectId.length === 0 ||
      item.objectId.length > ORGANIZER_MESH_LIMITS.identityLength
    ) {
      return refuse('invalid-identity')
    }
    if (seen.has(item.index)) return refuse('duplicate-item-index')
    seen.add(item.index)
    const mat = affineFrom3mf(item.transform)
    if (mat === null) return refuse('invalid-transform')
    const parts: OrganizerMeshPart[] = []
    const failed = collect(item.object, mat, parts, 0, budget)
    if (failed) return failed

    const silhouette = parts.length ? organizerSilhouette(parts) : null
    if (silhouette?.kind === 'refused') return silhouette
    let hull: OrganizerItemFootprint['clearance'] = { kind: 'not-requested' }
    if (clearance > 0) {
      const result = parts.length ? organizerHullParts(parts) : null
      if (result?.kind === 'refused') return result
      hull = result ?? { kind: 'no-parts' }
    }
    items.push({
      index: item.index,
      objectId: item.objectId,
      parts,
      silhouette: silhouette?.triangles ?? [],
      clearance: hull,
    })
  }
  return { kind: 'prepared', items }
}
