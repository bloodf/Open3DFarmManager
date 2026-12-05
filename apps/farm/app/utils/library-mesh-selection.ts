// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser state for the read-only original-geometry inspector of one library
// version. It projects the server's plate-frame triangles exactly as sent,
// picks every triangle under a point (never the nearest one) and binds one
// selection to digest, version, plate, instance and original triangle index.
//
// A generation covers farm, item, version, digest, plate and instance. Any
// change, cancellation or disposal aborts the request in flight and drops
// geometry, selection and readout; a late reply from an older generation
// never publishes. Nothing retries, persists or applies.

import {
  parseMeshDisplayResponse,
  type CompatibleMeshDisplayDTO,
  type MeshDisplayDTO,
  type MeshDisplayProfile,
  type MeshDisplayRefusalCode,
  type MeshDisplayResponse,
  type MeshSelection,
} from '../../../../packages/shared/src/print-file/library-mesh-selection.ts'
import { readBoundedMeshResponse } from './library-mesh-response.ts'

export type { MeshDisplayDTO, MeshDisplayResponse, MeshSelection }
export type Point2 = readonly [number, number]
export type Point3 = readonly [number, number, number]
export type MeshView = 'top' | 'front' | 'side'

export const FACE_PAGE_SIZE = 12
/** Fixed edge tolerance in millimetres for pointer picking. */
export const PICK_TOLERANCE_MM = 1e-6

// Conservative SVG coordinate bound, leaving room for padding and hit arithmetic.
// Values outside it are refused, never rescaled or written back to the DTO.
const DISPLAY_LIMIT_MM = 1e30
function finiteDisplay(values: readonly number[]): void {
  if (
    !values.every(
      (value) => Number.isFinite(value) && Math.abs(value) <= DISPLAY_LIMIT_MM,
    )
  )
    throw new RangeError('Unrenderable mesh geometry')
}

const SHA256 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Instance = CompatibleMeshDisplayDTO['instances'][number]

function instanceAt(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
): Instance {
  if (!Number.isSafeInteger(instance) || instance < 0)
    throw new RangeError('Invalid mesh instance')
  const found = mesh.instances[instance]
  if (!found) throw new RangeError('Invalid mesh instance')
  return found
}

export function triangleCount(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
): number {
  return Math.floor(instanceAt(mesh, instance).indices.length / 3)
}

/** Original vertices of one triangle; every index is checked before access. */
function vertices(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  triangle: number,
): readonly [Point3, Point3, Point3] {
  const found = instanceAt(mesh, instance)
  if (
    !Number.isSafeInteger(triangle) ||
    triangle < 0 ||
    triangle >= Math.floor(found.indices.length / 3)
  )
    throw new RangeError('Invalid mesh triangle')
  const count = Math.floor(found.platePositionsMm.length / 3)
  const point = (corner: number): Point3 => {
    const index = found.indices[triangle * 3 + corner]
    if (
      index === undefined ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= count
    )
      throw new RangeError('Invalid mesh index')
    const p = found.platePositionsMm
    const x = p[index * 3]
    const y = p[index * 3 + 1]
    const z = p[index * 3 + 2]
    if (
      x === undefined ||
      y === undefined ||
      z === undefined ||
      ![x, y, z].every(Number.isFinite)
    )
      throw new RangeError('Invalid mesh vertex')
    return [x, y, z]
  }
  return [point(0), point(1), point(2)]
}

// `0 - v` keeps a flipped zero positive.
const project = ([x, y, z]: Point3, view: MeshView): Point2 =>
  view === 'top' ? [x, 0 - y] : view === 'front' ? [x, 0 - z] : [y, 0 - z]

export function projectTriangle(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  triangle: number,
  view: 'top' | 'front' | 'side',
): readonly [Point2, Point2, Point2] {
  const [a, b, c] = vertices(mesh, instance, triangle)
  const points = [project(a, view), project(b, view), project(c, view)] as const
  for (const point of points) finiteDisplay(point)
  return points
}

const cross2 = (a: Point2, b: Point2, p: Point2) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])

function contains(points: readonly [Point2, Point2, Point2], p: Point2) {
  const area2 = cross2(points[0], points[1], points[2])
  if (!Number.isFinite(area2) || !(Math.abs(area2) > 0)) return false
  const sign = Math.sign(area2)
  const edges = [
    [points[0], points[1]],
    [points[1], points[2]],
    [points[2], points[0]],
  ] as const
  for (const [a, b] of edges) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const distance = (sign * cross2(a, b, p)) / length
    if (
      !Number.isFinite(length) ||
      !Number.isFinite(distance) ||
      length === 0 ||
      distance < -PICK_TOLERANCE_MM
    )
      return false
  }
  return true
}

/** Whether a triangle has area in a view; edge-on faces are not pickable. */
export function hasProjectedArea(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  triangle: number,
  view: MeshView,
): boolean {
  try {
    const [a, b, c] = projectTriangle(mesh, instance, triangle, view)
    const area = cross2(a, b, c)
    return Number.isFinite(area) && Math.abs(area) > 0
  } catch {
    return false
  }
}

/** Every original triangle containing the point, in original order. */
export function pickFaces(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  view: 'top' | 'front' | 'side',
  pointMm: Point2,
): readonly number[] {
  if (
    !pointMm.every(
      (value) => Number.isFinite(value) && Math.abs(value) <= DISPLAY_LIMIT_MM,
    )
  )
    return []
  const hits: number[] = []
  const total = triangleCount(mesh, instance)
  try {
    for (let triangle = 0; triangle < total; triangle++)
      if (contains(projectTriangle(mesh, instance, triangle, view), pointMm))
        hits.push(triangle)
  } catch {
    return []
  }
  return hits
}

export function selectFace(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  triangle: number,
): MeshSelection {
  vertices(mesh, instance, triangle)
  return {
    sourceSHA: mesh.sourceSHA,
    versionId: mesh.versionId,
    plate: mesh.plate,
    instanceKey: instanceAt(mesh, instance).key,
    triangleIndex: triangle,
  }
}

/** Finite padded viewBox of one instance; a zero span displays as 1 mm. */
export function projectionViewBox(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  view: MeshView,
): readonly [number, number, number, number] {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const total = triangleCount(mesh, instance)
  for (let triangle = 0; triangle < total; triangle++)
    for (const [x, y] of projectTriangle(mesh, instance, triangle, view)) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  const width = maxX - minX || 1
  const height = maxY - minY || 1
  const pad = Math.max(width, height) * 0.05
  const box = [
    minX - pad - (maxX === minX ? 0.5 : 0),
    minY - pad - (maxY === minY ? 0.5 : 0),
    width + pad * 2,
    height + pad * 2,
  ] as const
  finiteDisplay(box)
  return box
}

export interface FaceCard {
  readonly triangleIndex: number
  readonly centreMm: Point3
  readonly areaMm2: number
  /** Unit normal from vertex order; null when the triangle has no area. */
  readonly windingNormal: Point3 | null
  readonly label: string
  readonly description: string
}

const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 })
const triple = (p: Point3) => p.map((v) => decimal.format(v)).join('; ')
const clean = (v: number) => (Object.is(v, -0) ? 0 : v)

export function faceCard(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  triangle: number,
): FaceCard {
  const [a, b, c] = vertices(mesh, instance, triangle)
  const u: Point3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const v: Point3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  const n: Point3 = [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ]
  const length = Math.hypot(n[0], n[1], n[2])
  const centreMm: Point3 = [
    clean(a[0] / 3 + b[0] / 3 + c[0] / 3),
    clean(a[1] / 3 + b[1] / 3 + c[1] / 3),
    clean(a[2] / 3 + b[2] / 3 + c[2] / 3),
  ]
  const windingNormal: Point3 | null =
    length > 0
      ? [clean(n[0] / length), clean(n[1] / length), clean(n[2] / length)]
      : null
  const areaMm2 = length / 2
  if (![...centreMm, areaMm2, ...(windingNormal ?? [])].every(Number.isFinite))
    throw new RangeError('Unrenderable mesh readout')
  return {
    triangleIndex: triangle,
    centreMm,
    areaMm2,
    windingNormal,
    label: `Face ${triangle + 1}`,
    description:
      `Centro na placa (x; y; z): ${triple(centreMm)} mm. ` +
      `Área: ${decimal.format(areaMm2)} mm². ` +
      (windingNormal
        ? `Sentido pela ordem dos vértices: ${triple(windingNormal)}.`
        : 'Sem área: sentido indefinido.'),
  }
}

export interface FacePage {
  readonly cards: readonly FaceCard[]
  /** 1-based page actually shown, clamped to the available range. */
  readonly page: number
  readonly pageCount: number
  readonly total: number
  readonly hasNextPage: boolean
}

/**
 * One page of cards in the given original order (all triangles when
 * `triangles` is omitted). Each card keeps its original triangle index.
 */
export function facePage(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
  page: number,
  triangles?: readonly number[],
): FacePage {
  const total = triangles ? triangles.length : triangleCount(mesh, instance)
  const pageCount = Math.max(1, Math.ceil(total / FACE_PAGE_SIZE))
  const shown = Number.isSafeInteger(page)
    ? Math.min(Math.max(page, 1), pageCount)
    : 1
  const start = (shown - 1) * FACE_PAGE_SIZE
  const cards: FaceCard[] = []
  for (let i = start; i < Math.min(total, start + FACE_PAGE_SIZE); i++)
    cards.push(faceCard(mesh, instance, triangles ? triangles[i]! : i))
  return {
    cards,
    page: shown,
    pageCount,
    total,
    hasNextPage: shown < pageCount,
  }
}

/** Navigation label only; identity stays in the instance key. */
export function instanceLabel(
  mesh: CompatibleMeshDisplayDTO,
  instance: number,
): string {
  const { key } = instanceAt(mesh, instance)
  const component =
    key.component.kind === 'component'
      ? `, componente ${key.component.objectId}`
      : ''
  return `Objeto ${instance + 1} de ${mesh.instances.length} (objeto ${key.root.objectId}${component})`
}

export interface MeshContext {
  readonly farmId: string
  readonly itemId: string
  readonly versionId: string
  readonly sourceSHA: string
  readonly plate: number
}

export type MeshPreviewBody = {
  readonly sha256: string
  readonly plate: number
  readonly profile?: 'library-mesh-selection-v2'
}

export type MeshPreviewFetch = (
  url: string,
  body: MeshPreviewBody,
  signal: AbortSignal,
) => Promise<MeshDisplayResponse<MeshDisplayProfile>>

export type MeshRefusalKind =
  | 'invalid'
  | 'unsupported'
  | 'empty'
  | 'large'
  | 'unsafe'
  | 'changed'
  | 'aborted'
  | 'unknown'

export const MESH_MESSAGES: Readonly<Record<MeshRefusalKind, string>> = {
  invalid: 'Não foi possível carregar a geometria.',
  unsupported: 'A inspeção de geometria não está disponível para este arquivo.',
  empty: 'Não há objeto imprimível nesta placa.',
  large: 'Este arquivo excede o limite de visualização.',
  unsafe: 'A geometria não pode ser exibida com segurança.',
  changed: 'O arquivo mudou. Abra a versão novamente.',
  aborted:
    'Carregamento cancelado. Nenhuma geometria foi exibida; carregue de novo quando quiser.',
  unknown: 'Não foi possível carregar a geometria.',
}

const REFUSALS: Readonly<Record<MeshDisplayRefusalCode, MeshRefusalKind>> = {
  'invalid-request': 'invalid',
  'unreadable-archive': 'unsupported',
  'unsupported-relationship': 'unsupported',
  'missing-model': 'unsupported',
  'malformed-xml': 'unsupported',
  'unsupported-xml': 'unsupported',
  'unsupported-unit': 'unsupported',
  'unsupported-extension': 'unsupported',
  'unsupported-attribute': 'unsupported',
  'unsupported-object': 'unsupported',
  'unsupported-component': 'unsupported',
  'unsupported-part-subtype': 'unsupported',
  'duplicate-identity': 'unsupported',
  'missing-reference': 'unsupported',
  'non-finite-number': 'unsafe',
  'invalid-config': 'unsupported',
  'missing-bed': 'unsupported',
  'unsupported-bed': 'unsupported',
  'invalid-plates': 'unsupported',
  'plate-not-found': 'unsupported',
  'unknown-clearance': 'unsupported',
  'item-crosses-plate': 'unsupported',
  'empty-plate': 'empty',
  'limit-exceeded': 'large',
  'degenerate-geometry': 'unsafe',
  'source-changed': 'changed',
  'unsupported-for-apply': 'unsupported',
  cancelled: 'unknown',
  'storage-unavailable': 'unknown',
  'response-too-large': 'large',
}

export type MeshSelectionState =
  | {
      readonly status: 'idle'
      readonly generation: number
      readonly context: MeshContext | null
    }
  | {
      readonly status: 'loading'
      readonly generation: number
      readonly context: MeshContext
    }
  | {
      readonly status: 'ready'
      readonly generation: number
      readonly context: MeshContext
      readonly mesh: CompatibleMeshDisplayDTO
      readonly instance: number
      readonly selection: MeshSelection | null
      readonly analysis: 'unavailable' | 'requestable'
    }
  | {
      readonly status: 'refused'
      readonly generation: number
      readonly context: MeshContext | null
      readonly kind: MeshRefusalKind
      readonly message: string
    }

export interface MeshSelectionController {
  setContext(context: MeshContext | null): void
  load(): Promise<void>
  cancel(): void
  setView(view: MeshView): void
  selectInstance(index: number): void
  selectTriangle(index: number): void
  state(): MeshSelectionState
  dispose(): void
}

export function meshPreviewURL(context: MeshContext): string {
  return `/api/farms/${encodeURIComponent(context.farmId)}/library/versions/${encodeURIComponent(context.versionId)}/mesh-preview`
}

function validContext(context: MeshContext): boolean {
  return (
    typeof context.farmId === 'string' &&
    context.farmId.length > 0 &&
    typeof context.itemId === 'string' &&
    context.itemId.length > 0 &&
    UUID.test(context.versionId) &&
    SHA256.test(context.sourceSHA) &&
    Number.isSafeInteger(context.plate) &&
    context.plate >= 1 &&
    context.plate <= 256
  )
}

const sameContext = (a: MeshContext | null, b: MeshContext | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.farmId === b.farmId &&
    a.itemId === b.itemId &&
    a.versionId === b.versionId &&
    a.sourceSHA === b.sourceSHA &&
    a.plate === b.plate)

export function createMeshSelectionController(options: {
  fetcher: MeshPreviewFetch
  changed: () => void
  profile?: 'library-mesh-selection-v2'
}): MeshSelectionController {
  let context: MeshContext | null = null
  let generation = 0
  let current: MeshSelectionState = { status: 'idle', generation, context }
  let controller: AbortController | null = null
  let disposed = false
  let view: MeshView = 'top'

  const publish = (next: MeshSelectionState) => {
    current = next
    options.changed()
  }
  // Every context, instance or lifecycle change starts a new generation.
  const advance = () => {
    controller?.abort()
    controller = null
    generation += 1
  }
  const refuse = (kind: MeshRefusalKind) =>
    publish({
      status: 'refused',
      generation,
      context,
      kind,
      message: MESH_MESSAGES[kind],
    })

  return {
    setContext(next) {
      if (disposed || sameContext(context, next)) return
      advance()
      context = next ? { ...next } : null
      publish({ status: 'idle', generation, context })
    },
    async load() {
      if (disposed || !context || current.status === 'loading') return
      advance()
      if (!validContext(context)) return refuse('invalid')
      const bound = context
      const mine = generation
      const abort = new AbortController()
      controller = abort
      publish({ status: 'loading', generation, context: bound })
      let response: MeshDisplayResponse<MeshDisplayProfile>
      try {
        const value = await options.fetcher(
          meshPreviewURL(bound),
          {
            sha256: bound.sourceSHA,
            plate: bound.plate,
            ...(options.profile ? { profile: options.profile } : {}),
          },
          abort.signal,
        )
        response = options.profile
          ? parseMeshDisplayResponse(value, options.profile)
          : parseMeshDisplayResponse(value)
      } catch {
        if (mine !== generation || abort.signal.aborted) return
        controller = null
        return refuse('unknown')
      }
      if (mine !== generation || abort.signal.aborted) return
      controller = null
      if (!response.ok) return refuse(REFUSALS[response.code])
      const mesh = response.mesh
      if (
        mesh.sourceSHA !== bound.sourceSHA ||
        mesh.versionId !== bound.versionId ||
        mesh.plate !== bound.plate
      )
        return refuse('changed')
      try {
        for (let instance = 0; instance < mesh.instances.length; instance++) {
          for (const projection of ['top', 'front', 'side'] as const)
            projectionViewBox(mesh, instance, projection)
          for (
            let triangle = 0;
            triangle < triangleCount(mesh, instance);
            triangle++
          )
            faceCard(mesh, instance, triangle)
        }
      } catch {
        return refuse('unsafe')
      }
      publish({
        status: 'ready',
        generation,
        context: bound,
        mesh,
        instance: 0,
        selection: null,
        analysis: mesh.analysis,
      })
    },
    cancel() {
      if (disposed || current.status !== 'loading') return
      advance()
      refuse('aborted')
    },
    setView(next) {
      if (disposed || next === view) return
      view = next
      if (current.status !== 'ready') return
      advance()
      publish({ ...current, generation })
    },
    selectInstance(index) {
      if (disposed || current.status !== 'ready') return
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= current.mesh.instances.length ||
        index === current.instance
      )
        return
      advance()
      publish({ ...current, generation, instance: index, selection: null })
    },
    selectTriangle(index) {
      if (disposed || current.status !== 'ready') return
      let selection: MeshSelection
      try {
        selection = selectFace(current.mesh, current.instance, index)
      } catch {
        return
      }
      publish({ ...current, selection })
    },
    state: () => current,
    dispose() {
      if (disposed) return
      advance()
      disposed = true
      context = null
      current = { status: 'idle', generation, context: null }
      options.changed()
    },
  }
}

/**
 * Stable key of one rendered triangle, qualified by generation, digest,
 * version, plate, complete instance identity and original index. A key from
 * an older render or another instance never matches the current state.
 */
export function faceKey(
  state: MeshSelectionState,
  triangle: number,
): string | null {
  if (state.status !== 'ready') return null
  const { mesh } = state
  const key = mesh.instances[state.instance]?.key
  if (!key) return null
  const component =
    key.component.kind === 'component'
      ? [
          key.component.componentIndex,
          key.component.partKey,
          key.component.objectId,
        ]
      : []
  return JSON.stringify([
    state.generation,
    mesh.sourceSHA,
    mesh.versionId,
    mesh.plate,
    key.root.buildIndex,
    key.root.objectId,
    key.root.occurrence,
    key.rootPartKey,
    key.component.kind,
    ...component,
    triangle,
  ])
}

/** Accept an emitted key only when it names this exact current triangle. */
export function matchesFaceKey(
  state: MeshSelectionState,
  key: string,
  triangle: number,
): boolean {
  if (state.status !== 'ready' || !Number.isSafeInteger(triangle)) return false
  if (triangle < 0 || triangle >= triangleCount(state.mesh, state.instance))
    return false
  return faceKey(state, triangle) === key
}

/**
 * Fetch adapter: reads the actual response stream through the bounded reader
 * (1 MiB before JSON, regardless of Content-Length), then validates it with
 * the canonical shared schema. No retry happens here.
 */
export function createMeshPreviewFetch(
  request: (
    url: string,
    init: {
      readonly method: 'POST'
      readonly body: MeshPreviewBody
      readonly signal: AbortSignal
    },
  ) => Promise<Response>,
): MeshPreviewFetch {
  return async (url, body, signal) => {
    const response = await request(url, { method: 'POST', body, signal })
    const value = await readBoundedMeshResponse(response, signal)
    return body.profile
      ? parseMeshDisplayResponse(value, body.profile)
      : parseMeshDisplayResponse(value)
  }
}
