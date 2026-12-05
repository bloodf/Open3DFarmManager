// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from 'vitest'
import {
  parseSelectedFaceAnalysisResponse,
  type SelectedFaceAnalysisResponse,
} from '../../packages/shared/src/print-file/library-selected-face-analysis.ts'
import { serializeSelectedFaceAnalysis } from '../../apps/farm/server/utils/library/selected-face-analysis-route.ts'

function success() {
  return {
    ok: true as const,
    profile: 'library-selected-face-analysis-v1' as const,
    units: 'mm' as const,
    selection: {
      sourceSHA: 'a'.repeat(64),
      versionId: '11111111-1111-4111-8111-111111111111',
      plate: 1,
      triangleIndex: 0,
      instanceKey: {
        root: { buildIndex: 0, objectId: '5', occurrence: 0 },
        rootPartKey: '3d/3dmodel.model',
        component: {
          kind: 'component' as const,
          componentIndex: 0,
          partKey: '3d/3dmodel.model',
          objectId: '7',
        },
      },
    },
    normal: [0, 0, 1] as const,
    tilt: 'flat' as const,
    centre: [1, 1, 0] as readonly [number, number, number] | null,
  }
}

/** Fill bounded identity strings with JSON-escaped characters to a literal wire size. */
function sized(bytes: number) {
  const value = success()
  const key = value.selection.instanceKey
  key.root.objectId = 'a'
  key.rootPartKey = 'a'
  key.component.partKey = 'a'
  key.component.objectId = 'a'
  const size = () => Buffer.byteLength(JSON.stringify(value), 'utf8')
  for (const [object, field] of [
    [key.root, 'objectId'],
    [key, 'rootPartKey'],
    [key.component, 'partKey'],
    [key.component, 'objectId'],
  ] as const) {
    // Each replacement adds five bytes without increasing the UTF-8 identity size.
    let text = 'a'
    while (size() < bytes && text.length < 1024) {
      const remaining = bytes - size()
      text += remaining >= 6 ? '\0' : 'a'
      Reflect.set(object, field, text)
    }
  }
  expect(size()).toBe(bytes)
  return value
}

describe('strict dependency-free selected-face response contract', () => {
  test('accepts exact facts and valid null; optional binding compares full original identity', () => {
    const value = success()
    expect(parseSelectedFaceAnalysisResponse(value, value.selection)).toEqual(
      value,
    )
    value.centre = null
    expect(parseSelectedFaceAnalysisResponse(value)).toMatchObject({
      centre: null,
    })
    for (const selection of [
      { ...value.selection, triangleIndex: 1 },
      { ...value.selection, sourceSHA: 'b'.repeat(64) },
      { ...value.selection, versionId: '22222222-2222-4222-8222-222222222222' },
      { ...value.selection, plate: 2 },
      {
        ...value.selection,
        instanceKey: {
          ...value.selection.instanceKey,
          root: { ...value.selection.instanceKey.root, occurrence: 1 },
        },
      },
      {
        ...value.selection,
        instanceKey: {
          ...value.selection.instanceKey,
          rootPartKey: 'other.model',
        },
      },
      {
        ...value.selection,
        instanceKey: {
          ...value.selection.instanceKey,
          component: {
            ...value.selection.instanceKey.component,
            componentIndex: 1,
          },
        },
      },
    ])
      expect(() =>
        parseSelectedFaceAnalysisResponse(value, selection),
      ).toThrow()
  })

  test('rejects unknown fields, malformed identities, vectors and internal protocol', () => {
    const value = success()
    const sparse = Array(3)
    sparse[2] = 1
    for (const invalid of [
      { ...value, area: 1 },
      { ...value, faceCount: 1 },
      { ...value, jobId: '1' },
      { ...value, protocol: 'selected-face-v1' },
      { ...value, contextGeneration: 1 },
      { ...value, profile: 'other' },
      { ...value, units: 'inch' },
      { ...value, tilt: 'support' },
      { ...value, normal: [0, 0, 2] },
      { ...value, normal: [0, 0, Infinity] },
      { ...value, normal: sparse },
      { ...value, centre: [1, NaN, 0] },
      { ...value, centre: [1, 2] },
      { ...value, selection: { ...value.selection, extra: 1 } },
      { ...value, selection: { ...value.selection, triangleIndex: -1 } },
      {
        ...value,
        selection: {
          ...value.selection,
          triangleIndex: Number.MAX_SAFE_INTEGER + 1,
        },
      },
      {
        ...value,
        selection: {
          ...value.selection,
          instanceKey: {
            ...value.selection.instanceKey,
            rootPartKey: 'é'.repeat(513),
          },
        },
      },
      {
        ...value,
        selection: {
          ...value.selection,
          instanceKey: {
            ...value.selection.instanceKey,
            component: { kind: 'direct', partKey: 'extra' },
          },
        },
      },
      {
        ...value,
        selection: {
          ...value.selection,
          instanceKey: {
            ...value.selection.instanceKey,
            root: { buildIndex: 0, objectId: '5', occurrence: 0, extra: 1 },
          },
        },
      },
      null,
      [],
    ])
      expect(() => parseSelectedFaceAnalysisResponse(invalid)).toThrow()
  })

  test('finite refusal allowlist, strict shape and no arbitrary exceptions', () => {
    for (const code of [
      'stale-selection',
      'analysis-unavailable',
      'source-changed',
      'response-too-large',
      'unsupported-xml',
    ]) {
      expect(
        parseSelectedFaceAnalysisResponse({
          ok: false,
          code,
          reason: 'Análise indisponível.',
        }),
      ).toEqual({ ok: false, code, reason: 'Análise indisponível.' })
    }
    for (const invalid of [
      { ok: false, code: 'arbitrary-error', reason: 'x' },
      { ok: false, code: 'source-changed', reason: '' },
      { ok: false, code: 'cancelled', reason: 'x', normal: [0, 0, 1] },
    ])
      expect(() => parseSelectedFaceAnalysisResponse(invalid)).toThrow()
  })

  test('exact 16,384-byte envelope succeeds; one more returns only fixed overflow refusal', () => {
    const exact = sized(16384)
    expect(parseSelectedFaceAnalysisResponse(exact)).toEqual(exact)
    const accepted = serializeSelectedFaceAnalysis(exact)
    expect(accepted.status).toBe(200)
    expect(Buffer.byteLength(accepted.json, 'utf8')).toBe(16384)
    const over = sized(16385)
    expect(() => parseSelectedFaceAnalysisResponse(over)).toThrow()
    const rejected = serializeSelectedFaceAnalysis(over)
    expect(rejected.status).toBe(422)
    expect(JSON.parse(rejected.json)).toEqual({
      ok: false,
      code: 'response-too-large',
      reason: 'Este arquivo excede o limite de visualização.',
    })
    expect(rejected.json).not.toContain('selection')
  })

  test('serializer rejects nonfinite facts before JSON can turn them into null', () => {
    const invalid: SelectedFaceAnalysisResponse = {
      ...success(),
      normal: [0, 0, NaN],
    }
    expect(serializeSelectedFaceAnalysis(invalid).response).toMatchObject({
      ok: false,
      code: 'analysis-unavailable',
    })
  })
})
