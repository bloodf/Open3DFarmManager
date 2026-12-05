// SPDX-License-Identifier: AGPL-3.0-or-later
import type { LibraryMeshInstanceKey } from './3mf-mesh-read-model.ts'
import {
  parseMeshDisplayResponse,
  type MeshDisplayRefusalCode,
  type MeshSelection,
} from './library-mesh-selection.ts'

export const SELECTED_FACE_ANALYSIS_PROFILE =
  'library-selected-face-analysis-v1'
export const SELECTED_FACE_ANALYSIS_MAX_BYTES = 16_384
export type SelectedFaceAnalysisCode =
  MeshDisplayRefusalCode | 'stale-selection' | 'analysis-unavailable'
export type SelectedFaceAnalysisResponse =
  | {
      readonly ok: true
      readonly profile: typeof SELECTED_FACE_ANALYSIS_PROFILE
      readonly units: 'mm'
      readonly selection: MeshSelection
      readonly normal: readonly [number, number, number]
      readonly tilt: 'flat' | 'side' | 'tilted'
      readonly centre: readonly [number, number, number] | null
    }
  | {
      readonly ok: false
      readonly code: SelectedFaceAnalysisCode
      readonly reason: string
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

function selection(value: unknown): value is MeshSelection {
  return (
    fields(value, [
      'sourceSHA',
      'versionId',
      'plate',
      'instanceKey',
      'triangleIndex',
    ]) &&
    typeof value.sourceSHA === 'string' &&
    /^[0-9a-f]{64}$/.test(value.sourceSHA) &&
    uuid(value.versionId) &&
    integer(value.plate) &&
    value.plate >= 1 &&
    value.plate <= 256 &&
    validKey(value.instanceKey) &&
    integer(value.triangleIndex)
  )
}

export function sameSelectedFace(a: MeshSelection, b: MeshSelection): boolean {
  const x = a.instanceKey
  const y = b.instanceKey
  return (
    a.sourceSHA === b.sourceSHA &&
    a.versionId === b.versionId &&
    a.plate === b.plate &&
    a.triangleIndex === b.triangleIndex &&
    x.root.buildIndex === y.root.buildIndex &&
    x.root.objectId === y.root.objectId &&
    x.root.occurrence === y.root.occurrence &&
    x.rootPartKey === y.rootPartKey &&
    x.component.kind === y.component.kind &&
    (x.component.kind === 'direct' ||
      (y.component.kind === 'component' &&
        x.component.componentIndex === y.component.componentIndex &&
        x.component.partKey === y.component.partKey &&
        x.component.objectId === y.component.objectId))
  )
}

const point = (value: unknown): value is readonly [number, number, number] =>
  Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype &&
  value.length === 3 &&
  dense(value) &&
  value.every(finite)

/** Shape/semantic check without serialization, also used before server publication. */
export function isSelectedFaceAnalysisResponse(
  value: unknown,
  expected?: MeshSelection,
): value is SelectedFaceAnalysisResponse {
  if (
    fields(value, [
      'ok',
      'profile',
      'units',
      'selection',
      'normal',
      'tilt',
      'centre',
    ]) &&
    value.ok === true &&
    value.profile === SELECTED_FACE_ANALYSIS_PROFILE &&
    value.units === 'mm' &&
    selection(value.selection) &&
    (!expected || sameSelectedFace(value.selection, expected)) &&
    point(value.normal) &&
    Math.abs(Math.hypot(...value.normal) - 1) <= 1e-9 &&
    (value.tilt === 'flat' ||
      value.tilt === 'side' ||
      value.tilt === 'tilted') &&
    (value.centre === null || point(value.centre))
  )
    return true
  if (
    !fields(value, ['ok', 'code', 'reason']) ||
    value.ok !== false ||
    !text(value.reason)
  )
    return false
  if (value.code === 'stale-selection' || value.code === 'analysis-unavailable')
    return true
  try {
    return parseMeshDisplayResponse(value).ok === false
  } catch {
    return false
  }
}

/** Complete untrusted envelope, with an optional saved selection binding. */
export function parseSelectedFaceAnalysisResponse(
  value: unknown,
  expected?: MeshSelection,
): SelectedFaceAnalysisResponse {
  const json = JSON.stringify(value)
  if (
    json === undefined ||
    encoder.encode(json).length > SELECTED_FACE_ANALYSIS_MAX_BYTES ||
    !isSelectedFaceAnalysisResponse(value, expected)
  )
    throw new TypeError('Invalid selected face analysis response')
  return value
}
