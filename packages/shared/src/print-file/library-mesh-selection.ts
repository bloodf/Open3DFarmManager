// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  LibraryMeshInstanceKey,
  LibraryMeshRefusalCode,
} from './3mf-mesh-read-model.ts'
import type { RectMm } from './3mf-plate-model.ts'

export interface MeshSelection {
  readonly sourceSHA: string
  readonly versionId: string
  readonly plate: number
  readonly instanceKey: LibraryMeshInstanceKey
  readonly triangleIndex: number
}
export interface MeshDisplayDTO {
  readonly profile: 'library-mesh-selection-v1'
  readonly units: 'mm'
  readonly sourceSHA: string
  readonly versionId: string
  readonly plate: number
  readonly bedMm: RectMm
  readonly plateOriginMm: readonly [number, number]
  readonly analysis: 'unavailable'
  readonly instances: readonly {
    readonly key: LibraryMeshInstanceKey
    readonly geometry: { readonly partKey: string; readonly objectId: string }
    readonly platePositionsMm: readonly number[]
    readonly indices: readonly number[]
  }[]
}
export type MeshDisplayProfile =
  'library-mesh-selection-v1' | 'library-mesh-selection-v2'

export type MeshDisplayV2DTO = Omit<MeshDisplayDTO, 'profile' | 'analysis'> & {
  readonly profile: 'library-mesh-selection-v2'
  readonly analysis: 'unavailable' | 'requestable'
}

export type CompatibleMeshDisplayDTO = MeshDisplayDTO | MeshDisplayV2DTO

type SourceRefusalCode =
  | 'source-changed'
  | 'unsupported-for-apply'
  | 'cancelled'
  | 'storage-unavailable'
export type MeshDisplayRefusalCode =
  LibraryMeshRefusalCode | SourceRefusalCode | 'response-too-large'
export type MeshDisplayResponse<
  Profile extends MeshDisplayProfile = 'library-mesh-selection-v1',
> =
  | {
      readonly ok: true
      readonly mesh: Extract<CompatibleMeshDisplayDTO, { profile: Profile }>
    }
  | {
      readonly ok: false
      readonly code: MeshDisplayRefusalCode
      readonly reason: string
    }

export const MESH_DISPLAY_LIMITS = Object.freeze({
  maxInstances: 32,
  maxExpandedVertices: 6144,
  maxExpandedTriangles: 2048,
  maxParsedVertices: 6144,
  maxTriangles: 2048,
  maxOccurrences: 32,
  maxComponents: 32,
  maxOutputBytes: 1048576,
  maxResponseBytes: 1048576,
  maxIdentityBytes: 1024,
})

const codes: Record<MeshDisplayRefusalCode, true> = {
  'invalid-request': true,
  'unreadable-archive': true,
  'unsupported-relationship': true,
  'missing-model': true,
  'malformed-xml': true,
  'unsupported-xml': true,
  'unsupported-unit': true,
  'unsupported-extension': true,
  'unsupported-attribute': true,
  'unsupported-object': true,
  'unsupported-component': true,
  'unsupported-part-subtype': true,
  'duplicate-identity': true,
  'missing-reference': true,
  'non-finite-number': true,
  'invalid-config': true,
  'missing-bed': true,
  'unsupported-bed': true,
  'invalid-plates': true,
  'plate-not-found': true,
  'unknown-clearance': true,
  'item-crosses-plate': true,
  'empty-plate': true,
  'limit-exceeded': true,
  'degenerate-geometry': true,
  'source-changed': true,
  'unsupported-for-apply': true,
  cancelled: true,
  'storage-unavailable': true,
  'response-too-large': true,
}
const encoder = new TextEncoder()
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype
const fields = (
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key))
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const text = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  encoder.encode(value).length <= 1024
const dense = (value: unknown[]): boolean =>
  Object.keys(value).length === value.length &&
  value.every((_, index) => Object.hasOwn(value, index))
const uuid = (value: unknown): boolean =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)

function validKey(value: unknown): value is LibraryMeshInstanceKey {
  if (
    !fields(value, ['root', 'rootPartKey', 'component']) ||
    !text(value.rootPartKey)
  )
    return false
  const root = value.root
  if (
    !fields(root, ['buildIndex', 'objectId', 'occurrence']) ||
    !integer(root.buildIndex) ||
    !integer(root.occurrence) ||
    !text(root.objectId)
  )
    return false
  const component = value.component
  if (!object(component)) return false
  if (component.kind === 'direct') return fields(component, ['kind'])
  return (
    fields(component, ['kind', 'componentIndex', 'partKey', 'objectId']) &&
    component.kind === 'component' &&
    integer(component.componentIndex) &&
    text(component.partKey) &&
    text(component.objectId)
  )
}

function validMesh(
  value: unknown,
  expectedProfile: MeshDisplayProfile,
): value is CompatibleMeshDisplayDTO {
  if (
    !fields(value, [
      'profile',
      'units',
      'sourceSHA',
      'versionId',
      'plate',
      'bedMm',
      'plateOriginMm',
      'analysis',
      'instances',
    ]) ||
    value.profile !== expectedProfile ||
    value.units !== 'mm' ||
    (value.analysis !== 'unavailable' &&
      (expectedProfile !== 'library-mesh-selection-v2' ||
        value.analysis !== 'requestable')) ||
    typeof value.sourceSHA !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sourceSHA) ||
    !uuid(value.versionId) ||
    !integer(value.plate) ||
    value.plate < 1 ||
    value.plate > 256
  )
    return false
  const bed = value.bedMm
  if (
    !fields(bed, ['minX', 'minY', 'maxX', 'maxY']) ||
    !finite(bed.minX) ||
    !finite(bed.minY) ||
    !finite(bed.maxX) ||
    !finite(bed.maxY) ||
    bed.minX >= bed.maxX ||
    bed.minY >= bed.maxY
  )
    return false
  if (
    !Array.isArray(value.plateOriginMm) ||
    value.plateOriginMm.length !== 2 ||
    !dense(value.plateOriginMm) ||
    !value.plateOriginMm.every(finite) ||
    !Array.isArray(value.instances) ||
    value.instances.length === 0 ||
    value.instances.length > 32 ||
    !dense(value.instances)
  )
    return false
  let vertices = 0
  let triangles = 0
  const identities = new Set<string>()
  for (const instance of value.instances) {
    if (
      !fields(instance, ['key', 'geometry', 'platePositionsMm', 'indices']) ||
      !validKey(instance.key) ||
      !fields(instance.geometry, ['partKey', 'objectId']) ||
      !text(instance.geometry.partKey) ||
      !text(instance.geometry.objectId)
    )
      return false
    const key = instance.key
    if (
      key.component.kind === 'direct'
        ? key.rootPartKey !== instance.geometry.partKey ||
          key.root.objectId !== instance.geometry.objectId
        : key.component.partKey !== instance.geometry.partKey ||
          key.component.objectId !== instance.geometry.objectId
    )
      return false
    const identity = JSON.stringify([
      key.root.buildIndex,
      key.root.objectId,
      key.root.occurrence,
      key.rootPartKey,
      key.component.kind,
      ...(key.component.kind === 'component'
        ? [
            key.component.componentIndex,
            key.component.partKey,
            key.component.objectId,
          ]
        : []),
    ])
    if (identities.has(identity)) return false
    identities.add(identity)
    const positions = instance.platePositionsMm
    const indices = instance.indices
    if (
      !Array.isArray(positions) ||
      positions.length === 0 ||
      !dense(positions) ||
      positions.length % 3 !== 0 ||
      !positions.every(finite) ||
      !Array.isArray(indices) ||
      indices.length === 0 ||
      !dense(indices) ||
      indices.length % 3 !== 0
    )
      return false
    vertices += positions.length / 3
    triangles += indices.length / 3
    if (
      vertices > 6144 ||
      triangles > 2048 ||
      !indices.every(
        (index: unknown) => integer(index) && index < positions.length / 3,
      )
    )
      return false
  }
  return true
}

/** Parse an untrusted complete response. Throws on malformed or oversized input. */
export function parseMeshDisplayResponse(
  value: unknown,
  expectedProfile?: 'library-mesh-selection-v1',
): MeshDisplayResponse
export function parseMeshDisplayResponse(
  value: unknown,
  expectedProfile: 'library-mesh-selection-v2',
): MeshDisplayResponse<'library-mesh-selection-v2'>
export function parseMeshDisplayResponse(
  value: unknown,
  expectedProfile: MeshDisplayProfile,
): MeshDisplayResponse<MeshDisplayProfile>
export function parseMeshDisplayResponse(
  value: unknown,
  expectedProfile: MeshDisplayProfile = 'library-mesh-selection-v1',
): MeshDisplayResponse<MeshDisplayProfile> {
  if (
    expectedProfile !== 'library-mesh-selection-v1' &&
    expectedProfile !== 'library-mesh-selection-v2'
  )
    throw new TypeError('Invalid mesh display profile')
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(value)
  } catch {
    throw new TypeError('Invalid mesh display response')
  }
  if (serialized === undefined || encoder.encode(serialized).length > 1048576)
    throw new TypeError('Invalid mesh display response')
  if (
    fields(value, ['ok', 'mesh']) &&
    value.ok === true &&
    validMesh(value.mesh, expectedProfile)
  )
    return { ok: true, mesh: value.mesh }
  if (
    fields(value, ['ok', 'code', 'reason']) &&
    value.ok === false &&
    typeof value.code === 'string' &&
    Object.hasOwn(codes, value.code) &&
    text(value.reason) &&
    encoder.encode(serialized).length <= 1024
  )
    return value as MeshDisplayResponse
  throw new TypeError('Invalid mesh display response')
}
