// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  MESH_DISPLAY_LIMITS,
  parseMeshDisplayResponse,
} from '../../packages/shared/src/print-file/library-mesh-selection.ts'

const fixture = () => ({
  ok: true,
  mesh: {
    profile: 'library-mesh-selection-v1',
    units: 'mm',
    sourceSHA: 'a'.repeat(64),
    versionId: '11111111-1111-4111-8111-111111111111',
    plate: 1,
    bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 200 },
    plateOriginMm: [10, 20],
    analysis: 'unavailable',
    instances: [
      {
        key: {
          root: { buildIndex: 2, objectId: '20', occurrence: 1 },
          rootPartKey: '3d/3dmodel.model',
          component: {
            kind: 'component',
            componentIndex: 1,
            partKey: '3d/3dmodel.model',
            objectId: '7',
          },
        },
        geometry: { partKey: '3d/3dmodel.model', objectId: '7' },
        platePositionsMm: [4, 6, 5, -2, 6, 5, 4, 15, 5],
        indices: [0, 1, 2],
      },
    ],
  },
})
describe('mesh display response boundary', () => {
  it('accepts the literal transformed fixture and distinct component instances', () => {
    const value = fixture()
    const second = structuredClone(value.mesh.instances[0]!)
    second.key.component.componentIndex = 2
    value.mesh.instances.push(second)
    expect(parseMeshDisplayResponse(value)).toEqual(value)
    expect(MESH_DISPLAY_LIMITS).toMatchObject({
      maxInstances: 32,
      maxExpandedVertices: 6144,
      maxExpandedTriangles: 2048,
      maxOutputBytes: 1048576,
    })
  })
  it('rejects unknown fields, malformed identity, numeric and cardinality violations', () => {
    const cases: unknown[] = []
    const extra = fixture()
    Object.assign(extra.mesh, { vertices: [] })
    cases.push(extra)
    const digest = fixture()
    digest.mesh.sourceSHA = 'A'.repeat(64)
    cases.push(digest)
    const plate = fixture()
    plate.mesh.plate = 257
    cases.push(plate)
    const target = fixture()
    target.mesh.instances[0]!.geometry.objectId = '8'
    cases.push(target)
    const duplicate = fixture()
    duplicate.mesh.instances.push(structuredClone(duplicate.mesh.instances[0]!))
    cases.push(duplicate)
    const index = fixture()
    index.mesh.instances[0]!.indices = [0, 1, 3]
    cases.push(index)
    const nan = fixture()
    nan.mesh.instances[0]!.platePositionsMm[0] = Infinity
    cases.push(nan)
    const incomplete = fixture()
    incomplete.mesh.instances[0]!.indices = [0, 1]
    cases.push(incomplete)
    const large = fixture()
    large.mesh.instances[0]!.key.root.objectId = 'é'.repeat(513)
    cases.push(large)
    const count = fixture()
    count.mesh.instances = Array.from({ length: 33 }, (_, i) => {
      const x = structuredClone(count.mesh.instances[0]!)
      x.key.component.componentIndex = i
      return x
    })
    cases.push(count)
    const triangles = fixture()
    triangles.mesh.instances[0]!.indices = Array.from(
      { length: 2049 * 3 },
      (_, i) => i % 3,
    )
    cases.push(triangles)
    const vertices = fixture()
    vertices.mesh.instances[0]!.platePositionsMm = Array(6145 * 3).fill(0)
    cases.push(vertices)
    for (const value of cases)
      expect(() => parseMeshDisplayResponse(value)).toThrow()
  })
  it('accepts only closed bounded refusal envelopes', () => {
    expect(
      parseMeshDisplayResponse({
        ok: false,
        code: 'source-changed',
        reason: 'O arquivo mudou.',
      }),
    ).toEqual({ ok: false, code: 'source-changed', reason: 'O arquivo mudou.' })
    for (const value of [
      { ok: false, code: 'other', reason: 'x' },
      { ok: false, code: 'cancelled', reason: 'x'.repeat(1024) },
      { ok: false, code: 'cancelled', reason: 'x', extra: true },
    ])
      expect(() => parseMeshDisplayResponse(value)).toThrow()
  })
})
