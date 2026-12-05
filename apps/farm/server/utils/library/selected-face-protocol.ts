// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  LibraryMeshComponentKey,
  LibraryMeshInstanceKey,
} from '../../../../../packages/shared/src/print-file/3mf-mesh-read-model.ts'
import { roundedTriangleEdgeKeys } from '../../../../../packages/shared/src/orca-embedder/face-centre.ts'

/**
 * Selected-face worker protocol (selected-face-v1).
 *
 * Exact message shapes, bounded validation and the logical-byte and
 * edge-incidence budgets shared by the parent executor and the disposable
 * worker. Identity fields are correlation data, never authority: the parent
 * binds them to a server-produced mesh and a registered verified source.
 * This module allocates no geometry and imports no source authority.
 */

export const SELECTED_FACE_PROTOCOL = 'selected-face-v1'

export interface SelectedFaceLimits {
  readonly maxTriangles: number
  readonly maxEdgeIncidenceCost: number
  readonly maxLogicalBytes: number
  readonly deadlineMs: number
}

/** Hard ceilings; internal callers may only lower them. */
export const SELECTED_FACE_LIMITS: SelectedFaceLimits = Object.freeze({
  maxTriangles: 10_000,
  maxEdgeIncidenceCost: 1_000_000,
  maxLogicalBytes: 16_777_216,
  deadlineMs: 1_000,
})

/** Longest version ID, part key or object ID copied into a message. */
export const MAX_IDENTITY_BYTES = 1_024
/** Longest process-local job ID (decimal). */
export const MAX_JOB_ID_BYTES = 20
/** Same cutoff as the shared vector normalization. */
export const MIN_CROSS_LENGTH = 1e-12

export const NUMBER_BYTES = 8
export const CONTAINER_BYTES = 64

const SHA256 = /^[0-9a-f]{64}$/
const JOB_ID = /^[0-9]{1,20}$/

export type Vec3 = readonly [number, number, number]
export type SelectedFaceTilt = 'flat' | 'side' | 'tilted'

export interface SelectedFaceSelection {
  /** Exact registered lowercase SHA-256 of the source. */
  readonly sourceSHA: string
  /** Exact server version ID. */
  readonly versionId: string
  /** Existing 1-based plate number. */
  readonly plate: number
  /** Real source-identity key from the bound mesh model. */
  readonly instanceKey: LibraryMeshInstanceKey
  /** Original triangle order of the selected instance's geometry. */
  readonly triangleIndex: number
}

export interface SelectedFaceBinding {
  readonly protocol: typeof SELECTED_FACE_PROTOCOL
  readonly jobId: string
  readonly contextGeneration: number
  readonly selection: SelectedFaceSelection
}

export interface SelectedFaceExecute extends SelectedFaceBinding {
  readonly kind: 'execute'
  readonly positions: Float64Array
  readonly indices: Uint32Array
}

export type WorkerRefusalCode =
  'degenerate-geometry' | 'non-finite-number' | 'limit-exceeded'

export type SelectedFaceWorkerReply = SelectedFaceBinding &
  (
    | {
        readonly kind: 'ok'
        readonly normal: Vec3
        readonly tilt: SelectedFaceTilt
        readonly centre: Vec3 | null
      }
    | { readonly kind: 'refused'; readonly code: WorkerRefusalCode }
  )

export type SelectedFaceRefusalCode =
  | 'stale-selection'
  | 'cancelled'
  | 'limit-exceeded'
  | 'degenerate-geometry'
  | 'non-finite-number'
  | 'analysis-unavailable'
  | 'source-changed'

export type SelectedFaceAnalysis =
  | {
      readonly kind: 'ok'
      readonly binding: SelectedFaceBinding
      readonly normal: Vec3
      readonly tilt: SelectedFaceTilt
      readonly centre: Vec3 | null
    }
  | {
      readonly kind: 'refused'
      readonly code: SelectedFaceRefusalCode
      readonly reason: string
    }

export const SELECTED_FACE_REASONS: Readonly<
  Record<SelectedFaceRefusalCode, string>
> = Object.freeze({
  'stale-selection': 'A seleção não corresponde ao arquivo analisado.',
  cancelled: 'Análise cancelada.',
  'limit-exceeded': 'A análise excedeu o limite permitido.',
  'degenerate-geometry':
    'A face selecionada não tem área suficiente para ser analisada.',
  'non-finite-number': 'A geometria contém valores numéricos inválidos.',
  'analysis-unavailable': 'A análise não está disponível agora.',
  'source-changed':
    'O arquivo original mudou ou não confere com a versão revisada.',
})

export const selectedFaceRefusal = (
  code: SelectedFaceRefusalCode,
): SelectedFaceAnalysis =>
  Object.freeze({ kind: 'refused', code, reason: SELECTED_FACE_REASONS[code] })

/** Thrown inside preflight and the worker; carries only a stable code. */
export class SelectedFaceRefusal extends Error {
  readonly code: SelectedFaceRefusalCode
  constructor(code: SelectedFaceRefusalCode) {
    super(SELECTED_FACE_REASONS[code])
    this.name = 'SelectedFaceRefusal'
    this.code = code
  }
}

const refuse = (code: SelectedFaceRefusalCode): never => {
  throw new SelectedFaceRefusal(code)
}

// ---------------------------------------------------------------- accounting

const encoder = new TextEncoder()

/** UTF-8 length without encoding strings longer than the identity ceiling. */
export function utf8Bytes(value: string): number {
  // Each UTF-16 unit encodes to at most three bytes.
  if (value.length > MAX_IDENTITY_BYTES * 3) return Number.MAX_SAFE_INTEGER
  return encoder.encode(value).length
}

const checkedAdd = (a: number, b: number): number => {
  const sum = a + b
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0)
    refuse('limit-exceeded')
  if (!Number.isSafeInteger(sum)) refuse('limit-exceeded')
  return sum
}

/** Logical cost of an array or typed array of `count` numbers. */
export function numbersBytes(count: number): number {
  if (!Number.isSafeInteger(count) || count < 0) refuse('limit-exceeded')
  if (count > (Number.MAX_SAFE_INTEGER - CONTAINER_BYTES) / NUMBER_BYTES)
    refuse('limit-exceeded')
  return CONTAINER_BYTES + count * NUMBER_BYTES
}

/**
 * Conservative logical byte ledger (not a heap or RSS limit). A charge that
 * reaches the ceiling exactly is accepted; anything above refuses before the
 * caller allocates.
 */
export class LogicalLedger {
  readonly limit: number
  private usedBytes = 0
  constructor(limit: number = SELECTED_FACE_LIMITS.maxLogicalBytes) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      limit > SELECTED_FACE_LIMITS.maxLogicalBytes
    )
      throw new RangeError('logical byte limit outside the allowed range')
    this.limit = limit
  }

  get used(): number {
    return this.usedBytes
  }

  /** Charges `bytes`, or returns false and charges nothing. */
  reserve(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return false
    const next = this.usedBytes + bytes
    if (!Number.isSafeInteger(next) || next > this.limit) return false
    this.usedBytes = next
    return true
  }

  /** Charges `bytes` or refuses with limit-exceeded. */
  charge(bytes: number): void {
    if (!this.reserve(bytes)) refuse('limit-exceeded')
  }
}

function componentBytes(component: LibraryMeshComponentKey): number {
  let total = checkedAdd(CONTAINER_BYTES, utf8Bytes(component.kind))
  if (component.kind === 'component') {
    total = checkedAdd(total, NUMBER_BYTES)
    total = checkedAdd(total, utf8Bytes(component.partKey))
    total = checkedAdd(total, utf8Bytes(component.objectId))
  }
  return total
}

/** Logical size of the binding envelope (records, numbers and strings). */
export function bindingBytes(binding: SelectedFaceBinding): number {
  const { selection } = binding
  const key = selection.instanceKey
  const parts = [
    CONTAINER_BYTES, // binding record
    utf8Bytes(binding.protocol),
    utf8Bytes(binding.jobId),
    NUMBER_BYTES, // contextGeneration
    CONTAINER_BYTES, // selection record
    utf8Bytes(selection.sourceSHA),
    utf8Bytes(selection.versionId),
    NUMBER_BYTES, // plate
    NUMBER_BYTES, // triangleIndex
    CONTAINER_BYTES, // instanceKey record
    CONTAINER_BYTES, // root record
    NUMBER_BYTES * 2, // buildIndex, occurrence
    utf8Bytes(key.root.objectId),
    utf8Bytes(key.rootPartKey),
    componentBytes(key.component),
  ]
  return parts.reduce(checkedAdd, 0)
}

/** Worst-case reply: binding, kind, two vectors and the longest label. */
export function replyReserveBytes(binding: SelectedFaceBinding): number {
  return [
    bindingBytes(binding),
    utf8Bytes('refused'),
    numbersBytes(3),
    numbersBytes(3),
    utf8Bytes('degenerate-geometry'),
  ].reduce(checkedAdd, 0)
}

/** One edge-map entry: record, key string and its counter. */
export const edgeEntryBytes = (key: string): number =>
  checkedAdd(CONTAINER_BYTES + NUMBER_BYTES, utf8Bytes(key))

/**
 * Streaming edge-incidence budget. Raising an edge's incidence from d to
 * d + 1 costs 2d + 1, so the total equals the sum of squared incidences
 * (the helper's pairwise adjacency work). Each new key is charged to the
 * ledger before insertion; a cost exactly at the ceiling is accepted.
 */
export class EdgeIncidenceBudget {
  private readonly counts = new Map<string, number>()
  private total = 0
  private readonly limit: number
  private readonly ledger: LogicalLedger
  constructor(limit: number, ledger: LogicalLedger) {
    this.limit = limit
    this.ledger = ledger
    if (
      !Number.isSafeInteger(limit) ||
      limit < 0 ||
      limit > SELECTED_FACE_LIMITS.maxEdgeIncidenceCost
    )
      throw new RangeError('edge incidence limit outside the allowed range')
  }

  get cost(): number {
    return this.total
  }

  get entries(): number {
    return this.counts.size
  }

  add(key: string): void {
    const d = this.counts.get(key) ?? 0
    const next = checkedAdd(this.total, checkedAdd(2 * d, 1))
    if (next > this.limit) refuse('limit-exceeded')
    if (d === 0) this.ledger.charge(edgeEntryBytes(key))
    this.counts.set(key, d + 1)
    this.total = next
  }

  release(): void {
    this.counts.clear()
  }
}

// ---------------------------------------------------------------- geometry

/** Reads one plate-frame corner; refuses non-finite or unsafe values. */
function corner(positions: ArrayLike<number>, vertex: number): Vec3 {
  const x = positions[3 * vertex]
  const y = positions[3 * vertex + 1]
  const z = positions[3 * vertex + 2]
  if (x === undefined || y === undefined || z === undefined)
    return refuse('degenerate-geometry')
  for (const value of [x, y, z]) {
    // Rounding to four decimals scales by 10^4; keep that finite too.
    if (!Number.isFinite(value) || !Number.isFinite(value * 10_000))
      refuse('non-finite-number')
  }
  return [x, y, z]
}

/**
 * Validated corners of one triangle: indices are in-range integers, values
 * and the cross product are finite, and the area is above the shared cutoff.
 */
export function checkedTriangle(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  triangle: number,
): readonly [Vec3, Vec3, Vec3] {
  const vertexCount = positions.length / 3
  const vertex = (offset: number): Vec3 => {
    const i = indices[3 * triangle + offset]
    if (
      i === undefined ||
      !Number.isSafeInteger(i) ||
      i < 0 ||
      i >= vertexCount
    )
      return refuse('degenerate-geometry')
    return corner(positions, i)
  }
  const a = vertex(0)
  const b = vertex(1)
  const c = vertex(2)
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const
  const cross = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ]
  for (const value of [...e1, ...e2, ...cross])
    if (!Number.isFinite(value)) refuse('non-finite-number')
  const squared = cross[0]! ** 2 + cross[1]! ** 2 + cross[2]! ** 2
  if (!Number.isFinite(squared)) refuse('non-finite-number')
  if (Math.sqrt(squared) < MIN_CROSS_LENGTH) refuse('degenerate-geometry')
  return [a, b, c]
}

/** Charges every rounded edge key of one triangle, repeats included. */
export function countTriangleEdges(
  budget: EdgeIncidenceBudget,
  corners: readonly [Vec3, Vec3, Vec3],
): void {
  for (const key of roundedTriangleEdgeKeys(corners)) budget.add(key)
}

/** Flat-array shape: positive multiples of three, triangle ceiling. */
export function checkShape(
  positionCount: number,
  indexCount: number,
  maxTriangles: number,
): number {
  if (
    !Number.isSafeInteger(positionCount) ||
    !Number.isSafeInteger(indexCount) ||
    positionCount <= 0 ||
    indexCount <= 0 ||
    positionCount % 3 !== 0 ||
    indexCount % 3 !== 0
  )
    refuse('degenerate-geometry')
  const triangles = indexCount / 3
  if (triangles > maxTriangles) refuse('limit-exceeded')
  return triangles
}

// ---------------------------------------------------------------- validation

const isRecord = (
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  if (Object.getPrototypeOf(value) !== Object.prototype) return false
  const own = Reflect.ownKeys(value)
  if (own.length !== keys.length) return false
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable)
      return false
  }
  return true
}

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isIdentity = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  utf8Bytes(value) <= MAX_IDENTITY_BYTES

function isInstanceKey(value: unknown): value is LibraryMeshInstanceKey {
  if (!isRecord(value, ['root', 'rootPartKey', 'component'])) return false
  const { root, rootPartKey, component } = value
  if (!isRecord(root, ['buildIndex', 'objectId', 'occurrence'])) return false
  if (
    !isIndex(root.buildIndex) ||
    !isIdentity(root.objectId) ||
    !isIndex(root.occurrence) ||
    !isIdentity(rootPartKey)
  )
    return false
  if (isRecord(component, ['kind'])) return component.kind === 'direct'
  if (!isRecord(component, ['kind', 'componentIndex', 'partKey', 'objectId']))
    return false
  return (
    component.kind === 'component' &&
    isIndex(component.componentIndex) &&
    isIdentity(component.partKey) &&
    isIdentity(component.objectId)
  )
}

/** Exact selection shape; identity strings bounded before any copy. */
export function isSelection(value: unknown): value is SelectedFaceSelection {
  if (
    !isRecord(value, [
      'sourceSHA',
      'versionId',
      'plate',
      'instanceKey',
      'triangleIndex',
    ])
  )
    return false
  return (
    typeof value.sourceSHA === 'string' &&
    SHA256.test(value.sourceSHA) &&
    isIdentity(value.versionId) &&
    isIndex(value.plate) &&
    value.plate >= 1 &&
    isInstanceKey(value.instanceKey) &&
    isIndex(value.triangleIndex)
  )
}

/**
 * True when a selection-like value carries a version ID, object ID or part
 * key longer than the identity ceiling (refused as limit-exceeded rather than
 * stale). Reads only own data properties and never encodes long strings.
 */
export function hasOverlongIdentity(value: unknown): boolean {
  const field = (record: unknown, key: string): unknown => {
    if (typeof record !== 'object' || record === null) return undefined
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  }
  const key = field(value, 'instanceKey')
  const component = field(key, 'component')
  const strings = [
    field(value, 'versionId'),
    field(field(key, 'root'), 'objectId'),
    field(key, 'rootPartKey'),
    field(component, 'partKey'),
    field(component, 'objectId'),
  ]
  return strings.some(
    (s) => typeof s === 'string' && utf8Bytes(s) > MAX_IDENTITY_BYTES,
  )
}

export function sameInstanceKey(
  a: LibraryMeshInstanceKey,
  b: LibraryMeshInstanceKey,
): boolean {
  if (
    a.root.buildIndex !== b.root.buildIndex ||
    a.root.objectId !== b.root.objectId ||
    a.root.occurrence !== b.root.occurrence ||
    a.rootPartKey !== b.rootPartKey ||
    a.component.kind !== b.component.kind
  )
    return false
  if (a.component.kind === 'direct' || b.component.kind === 'direct')
    return true
  return (
    a.component.componentIndex === b.component.componentIndex &&
    a.component.partKey === b.component.partKey &&
    a.component.objectId === b.component.objectId
  )
}

export function sameBinding(
  a: SelectedFaceBinding,
  b: SelectedFaceBinding,
): boolean {
  return (
    a.protocol === b.protocol &&
    a.jobId === b.jobId &&
    a.contextGeneration === b.contextGeneration &&
    a.selection.sourceSHA === b.selection.sourceSHA &&
    a.selection.versionId === b.selection.versionId &&
    a.selection.plate === b.selection.plate &&
    a.selection.triangleIndex === b.selection.triangleIndex &&
    sameInstanceKey(a.selection.instanceKey, b.selection.instanceKey)
  )
}

const BINDING_KEYS = ['protocol', 'jobId', 'contextGeneration', 'selection']

function isBindingFields(value: Record<string, unknown>): boolean {
  return (
    value.protocol === SELECTED_FACE_PROTOCOL &&
    typeof value.jobId === 'string' &&
    JOB_ID.test(value.jobId) &&
    isIndex(value.contextGeneration) &&
    isSelection(value.selection)
  )
}

const ownBuffer = (view: ArrayBufferView): boolean =>
  view.buffer instanceof ArrayBuffer &&
  view.byteOffset === 0 &&
  view.byteLength === view.buffer.byteLength

/** Worker-side boundary check of the single execute message. */
export function isExecuteMessage(value: unknown): value is SelectedFaceExecute {
  if (!isRecord(value, [...BINDING_KEYS, 'kind', 'positions', 'indices']))
    return false
  return (
    value.kind === 'execute' &&
    isBindingFields(value) &&
    value.positions instanceof Float64Array &&
    value.indices instanceof Uint32Array &&
    ownBuffer(value.positions) &&
    ownBuffer(value.indices)
  )
}

const isUnitVector = (value: unknown): value is Vec3 => {
  if (!Array.isArray(value) || value.length !== 3) return false
  if (Object.getPrototypeOf(value) !== Array.prototype) return false
  if (!value.every((v) => typeof v === 'number' && Number.isFinite(v)))
    return false
  const length = Math.hypot(value[0], value[1], value[2])
  return Math.abs(length - 1) <= 1e-9
}

const isPoint = (value: unknown): value is Vec3 =>
  Array.isArray(value) &&
  value.length === 3 &&
  Object.getPrototypeOf(value) === Array.prototype &&
  value.every((v) => typeof v === 'number' && Number.isFinite(v))

const WORKER_CODES: readonly WorkerRefusalCode[] = [
  'degenerate-geometry',
  'non-finite-number',
  'limit-exceeded',
]
const TILTS: readonly SelectedFaceTilt[] = ['flat', 'side', 'tilted']

/**
 * Parent-side reply check against the saved binding. Anything malformed,
 * mismatched or extra returns null and is discarded without copying.
 */
export function checkWorkerReply(
  value: unknown,
  expected: SelectedFaceBinding,
): SelectedFaceWorkerReply | null {
  const ok = isRecord(value, [
    ...BINDING_KEYS,
    'kind',
    'normal',
    'tilt',
    'centre',
  ])
  const refused = !ok && isRecord(value, [...BINDING_KEYS, 'kind', 'code'])
  if (!ok && !refused) return null
  const reply = value as Record<string, unknown>
  if (!isBindingFields(reply)) return null
  if (!sameBinding(reply as unknown as SelectedFaceBinding, expected))
    return null
  if (ok) {
    if (reply.kind !== 'ok') return null
    if (!isUnitVector(reply.normal)) return null
    if (!TILTS.includes(reply.tilt as SelectedFaceTilt)) return null
    if (reply.centre !== null && !isPoint(reply.centre)) return null
  } else {
    if (reply.kind !== 'refused') return null
    if (!WORKER_CODES.includes(reply.code as WorkerRefusalCode)) return null
  }
  return value as unknown as SelectedFaceWorkerReply
}

/** Deep copy of a validated selection into fresh frozen records. */
export function copySelection(
  selection: SelectedFaceSelection,
): SelectedFaceSelection {
  const key = selection.instanceKey
  const component: LibraryMeshComponentKey =
    key.component.kind === 'direct'
      ? Object.freeze({ kind: 'direct' })
      : Object.freeze({
          kind: 'component',
          componentIndex: key.component.componentIndex,
          partKey: key.component.partKey,
          objectId: key.component.objectId,
        })
  return Object.freeze({
    sourceSHA: selection.sourceSHA,
    versionId: selection.versionId,
    plate: selection.plate,
    instanceKey: Object.freeze({
      root: Object.freeze({
        buildIndex: key.root.buildIndex,
        objectId: key.root.objectId,
        occurrence: key.root.occurrence,
      }),
      rootPartKey: key.rootPartKey,
      component,
    }),
    triangleIndex: selection.triangleIndex,
  })
}
