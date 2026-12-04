// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// Expected values were produced by running the pinned shape_arrange.py
// (_mat_from_3mf, Package._collect, _mesh_arrays, _silhouette, _hull_parts)
// with NumPy on the same literal inputs.
import { describe, expect, it } from 'vitest'
import {
  ORGANIZER_MESH_LIMITS,
  organizerHullParts,
  organizerMeshArrays,
  organizerSilhouette,
  prepareOrganizerMeshFootprints,
  type OrganizerMeshPart,
  type OrganizerMeshSnapshot,
  type OrganizerObjectSnapshot,
} from '../../../packages/shared/src/orca-organizer/organizer-mesh-footprints'

const snap = (
  vs: readonly (readonly [number, number, number])[],
  ts: readonly (readonly [number, number, number])[],
): OrganizerMeshSnapshot => ({
  vertices: vs.map(([x, y, z]) => ({ x, y, z })),
  triangles: ts.map(([v1, v2, v3]) => ({ v1, v2, v3 })),
})

// Concave L-shaped top face at z=2 plus one vertical wall triangle (0, 1, 6).
const L = snap(
  [
    [0, 0, 2],
    [4, 0, 2],
    [4, 1, 2],
    [1, 1, 2],
    [1, 3, 2],
    [0, 3, 2],
    [0, 0, 0],
  ],
  [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 5],
    [0, 1, 6],
  ],
)
const SQUARE = snap(
  [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ],
  [
    [0, 1, 2],
    [0, 2, 3],
  ],
)
const lObject: OrganizerObjectSnapshot = { kind: 'mesh', mesh: L }

// object 4 -> component(object 3, translate 1,1,1) -> components:
//   object 1 (L) rotated 90deg CCW then moved (10, 20), object 2 (square) scaled x2 then moved (5, 0)
const nested: OrganizerObjectSnapshot = {
  kind: 'components',
  components: [
    {
      transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1],
      object: {
        kind: 'components',
        components: [
          {
            transform: [0, 1, 0, -1, 0, 0, 0, 0, 1, 10, 20, 0],
            object: lObject,
          },
          {
            transform: [2, 0, 0, 0, 2, 0, 0, 0, 1, 5, 0, 0],
            object: { kind: 'mesh', mesh: SQUARE },
          },
        ],
      },
    },
  ],
}

const SOURCE_NESTED_PARTS = [
  {
    vertices: [
      [111, 21, 3],
      [111, 25, 3],
      [110, 25, 3],
      [110, 22, 3],
      [108, 22, 3],
      [108, 21, 3],
      [111, 21, 1],
    ],
    triangles: [
      [0, 1, 2],
      [0, 2, 3],
      [0, 3, 4],
      [0, 4, 5],
      [0, 1, 6],
    ],
  },
  {
    vertices: [
      [106, 1, 1],
      [108, 1, 1],
      [108, 3, 1],
      [106, 3, 1],
    ],
    triangles: [
      [0, 1, 2],
      [0, 2, 3],
    ],
  },
]
const SOURCE_NESTED_SILHOUETTE = [
  [
    [111, 21],
    [111, 25],
    [110, 25],
  ],
  [
    [111, 21],
    [110, 25],
    [110, 22],
  ],
  [
    [111, 21],
    [110, 22],
    [108, 22],
  ],
  [
    [111, 21],
    [108, 22],
    [108, 21],
  ],
  [
    [106, 1],
    [108, 1],
    [108, 3],
  ],
  [
    [106, 1],
    [108, 3],
    [106, 3],
  ],
]
const SOURCE_NESTED_HULL = {
  vertices: [
    [106, 1, 0],
    [108, 1, 0],
    [111, 21, 0],
    [111, 25, 0],
    [110, 25, 0],
    [108, 22, 0],
    [106, 3, 0],
  ],
  triangles: [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 5],
    [0, 5, 6],
  ],
}

describe('organizerMeshArrays (_mesh_arrays)', () => {
  it('keeps vertex and triangle document order', () => {
    const r = organizerMeshArrays(L)
    expect(r).toEqual({
      kind: 'mesh',
      part: {
        vertices: [
          [0, 0, 2],
          [4, 0, 2],
          [4, 1, 2],
          [1, 1, 2],
          [1, 3, 2],
          [0, 3, 2],
          [0, 0, 0],
        ],
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
          [0, 3, 4],
          [0, 4, 5],
          [0, 1, 6],
        ],
      },
    })
  })
  it('refuses absent, malformed and out-of-range data with pt-BR text', () => {
    expect(organizerMeshArrays(null)).toMatchObject({
      kind: 'refused',
      reason: 'invalid-snapshot',
    })
    expect(
      organizerMeshArrays({ vertices: [], triangles: 'x' } as never),
    ).toMatchObject({ reason: 'invalid-snapshot' })
    const nanVertex = organizerMeshArrays({
      vertices: [{ x: NaN, y: 0, z: 0 }],
      triangles: [],
    })
    expect(nanVertex).toEqual({
      kind: 'refused',
      reason: 'invalid-vertex',
      message: 'Um vértice precisa de coordenadas x, y e z finitas.',
    })
    expect(
      organizerMeshArrays({
        vertices: [{ x: 0, y: 0 }],
        triangles: [],
      } as never),
    ).toMatchObject({
      reason: 'invalid-vertex',
    })
    // NumPy would wrap -1 to the last vertex; the port refuses instead.
    expect(
      organizerMeshArrays(
        snap(
          [
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
          ],
          [[0, 1, -1]],
        ),
      ),
    ).toMatchObject({
      reason: 'invalid-triangle',
    })
    expect(
      organizerMeshArrays(
        snap(
          [
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
          ],
          [[0, 1, 3]],
        ),
      ),
    ).toMatchObject({
      reason: 'invalid-triangle',
    })
    expect(
      organizerMeshArrays(
        snap(
          [
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
          ],
          [[0, 1, 1.5]],
        ),
      ),
    ).toMatchObject({
      reason: 'invalid-triangle',
    })
  })
  it('bounds vertex and triangle counts', () => {
    const vertices = { length: ORGANIZER_MESH_LIMITS.vertices + 1 }
    const big = {
      vertices: Array.from(vertices, () => ({ x: 0, y: 0, z: 0 })),
      triangles: [],
    }
    expect(organizerMeshArrays(big)).toMatchObject({ reason: 'limit-exceeded' })
  })
})

describe('organizerSilhouette (_silhouette)', () => {
  it('keeps the concave outline triangles and drops vertical faces', () => {
    const r = organizerSilhouette([
      {
        vertices: L.vertices.map((v) => [v.x, v.y, v.z]),
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
          [0, 3, 4],
          [0, 4, 5],
          [0, 1, 6],
        ],
      },
    ])
    expect(r).toEqual({
      kind: 'silhouette',
      triangles: [
        [
          [0, 0],
          [4, 0],
          [4, 1],
        ],
        [
          [0, 0],
          [4, 1],
          [1, 1],
        ],
        [
          [0, 0],
          [1, 1],
          [1, 3],
        ],
        [
          [0, 0],
          [1, 3],
          [0, 3],
        ],
      ],
    })
  })
  it('returns no triangles for an all-vertical part and refuses empty input', () => {
    const wall: OrganizerMeshPart = {
      vertices: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 2, 1],
      ],
      triangles: [[0, 1, 2]],
    }
    expect(organizerSilhouette([wall])).toEqual({
      kind: 'silhouette',
      triangles: [],
    })
    // The source raises ValueError on an empty concatenate.
    expect(organizerSilhouette([])).toMatchObject({
      kind: 'refused',
      reason: 'empty-parts',
    })
    expect(
      organizerSilhouette([{ vertices: [[0, 0, 0]], triangles: [[0, 0, 1]] }]),
    ).toMatchObject({
      reason: 'invalid-snapshot',
    })
  })
})

describe('organizerHullParts (_hull_parts)', () => {
  it('replaces disconnected parts by one flat convex hull fan', () => {
    const r = organizerHullParts(SOURCE_NESTED_PARTS as never)
    expect(r).toEqual({
      kind: 'hull',
      ring: SOURCE_NESTED_HULL.vertices.map(([x, y]) => [x, y]),
      parts: [SOURCE_NESTED_HULL],
    })
  })
  it('fills the concave notch of the L, unlike the outline', () => {
    const part: OrganizerMeshPart = {
      vertices: [
        [0, 0, 2],
        [4, 0, 2],
        [4, 1, 2],
        [1, 1, 2],
        [1, 3, 2],
        [0, 3, 2],
        [0, 0, 0],
      ],
      triangles: [[0, 1, 2]],
    }
    expect(organizerHullParts([part])).toMatchObject({
      kind: 'hull',
      parts: [
        {
          vertices: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 1, 0],
            [1, 3, 0],
            [0, 3, 0],
          ],
          triangles: [
            [0, 1, 2],
            [0, 2, 3],
            [0, 3, 4],
          ],
        },
      ],
    })
  })
  it('rounds to 1e-6 with ties to even and merges duplicates', () => {
    const part: OrganizerMeshPart = {
      vertices: [
        [-3.5e-6, 0, 0],
        [4, 0, 0],
        [4, 3, 0],
        [2.5e-6, 3, 0],
        [2e-6, 3, 7],
        [-1e-7, 1, 0],
      ],
      triangles: [[0, 1, 2]],
    }
    expect(organizerHullParts([part])).toMatchObject({
      kind: 'hull',
      parts: [
        {
          vertices: [
            [-4e-6, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [2e-6, 3, 0],
          ],
          triangles: [
            [0, 1, 2],
            [0, 2, 3],
          ],
        },
      ],
    })
  })
  it('keeps collinear parts unchanged (same reference) and refuses empty input', () => {
    const parts: OrganizerMeshPart[] = [
      {
        vertices: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 2, 1],
        ],
        triangles: [[0, 1, 2]],
      },
    ]
    const r = organizerHullParts(parts)
    expect(r.kind).toBe('unchanged')
    expect(r.kind === 'unchanged' && r.parts).toBe(parts)
    expect(organizerHullParts([])).toMatchObject({ reason: 'empty-parts' })
  })
})

describe('prepareOrganizerMeshFootprints (Package._collect + _plan hull step)', () => {
  it('composes item and component transforms in source order', () => {
    const r = prepareOrganizerMeshFootprints({
      items: [
        {
          index: 0,
          objectId: '4',
          transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 100, 0, 0],
          object: nested,
        },
      ],
    })
    expect(r).toEqual({
      kind: 'prepared',
      items: [
        {
          index: 0,
          objectId: '4',
          parts: SOURCE_NESTED_PARTS,
          silhouette: SOURCE_NESTED_SILHOUETTE,
          clearance: { kind: 'not-requested' },
        },
      ],
    })
  })
  it('swaps in the hull only when clearance is positive', () => {
    const r = prepareOrganizerMeshFootprints(
      {
        unit: 'millimeter',
        items: [
          {
            index: 3,
            objectId: '4',
            transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 100, 0, 0],
            object: nested,
          },
        ],
      },
      { clearance: 0.5 },
    )
    expect(r.kind === 'prepared' && r.items[0]?.clearance).toMatchObject({
      kind: 'hull',
      parts: [SOURCE_NESTED_HULL],
    })
    // Outline semantics stay available alongside the hull.
    expect(r.kind === 'prepared' && r.items[0]?.silhouette).toEqual(
      SOURCE_NESTED_SILHOUETTE,
    )
  })
  it('skips non-normal subtypes and triangle-less meshes', () => {
    const r = prepareOrganizerMeshFootprints(
      {
        items: [
          {
            index: 0,
            objectId: '9',
            object: {
              kind: 'components',
              components: [
                {
                  object: {
                    kind: 'mesh',
                    subtype: 'modifier_part',
                    mesh: SQUARE,
                  },
                },
                { object: { kind: 'mesh', mesh: snap([[0, 0, 0]], []) } },
                { object: { kind: 'components', components: [] } },
              ],
            },
          },
        ],
      },
      { clearance: 1 },
    )
    expect(r).toEqual({
      kind: 'prepared',
      items: [
        {
          index: 0,
          objectId: '9',
          parts: [],
          silhouette: [],
          clearance: { kind: 'no-parts' },
        },
      ],
    })
  })
  it('keeps instances with the same object id independent and in input order', () => {
    const r = prepareOrganizerMeshFootprints({
      items: [
        {
          index: 5,
          objectId: '2',
          transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 0, 0],
          object: { kind: 'mesh', mesh: SQUARE },
        },
        { index: 1, objectId: '2', object: { kind: 'mesh', mesh: SQUARE } },
      ],
    })
    expect(
      r.kind === 'prepared' &&
        r.items.map((i) => [i.index, i.objectId, i.silhouette[0]]),
    ).toEqual([
      [
        5,
        '2',
        [
          [10, 0],
          [11, 0],
          [11, 1],
        ],
      ],
      [
        1,
        '2',
        [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      ],
    ])
  })
  it('refuses collisions, bad identities, transforms, units and options', () => {
    const item = {
      index: 0,
      objectId: '2',
      object: { kind: 'mesh', mesh: SQUARE },
    } as const
    expect(
      prepareOrganizerMeshFootprints({ items: [item, item] }),
    ).toMatchObject({ reason: 'duplicate-item-index' })
    expect(
      prepareOrganizerMeshFootprints({ items: [{ ...item, objectId: '' }] }),
    ).toMatchObject({ reason: 'invalid-identity' })
    expect(
      prepareOrganizerMeshFootprints({ items: [{ ...item, index: -1 }] }),
    ).toMatchObject({ reason: 'invalid-identity' })
    expect(
      prepareOrganizerMeshFootprints({
        items: [{ ...item, transform: [1, 0, 0] }],
      }),
    ).toMatchObject({
      reason: 'invalid-transform',
    })
    expect(
      prepareOrganizerMeshFootprints({
        items: [
          { ...item, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, Infinity, 0, 0] },
        ],
      }),
    ).toMatchObject({ reason: 'invalid-transform' })
    expect(
      prepareOrganizerMeshFootprints({ unit: 'inch', items: [item] }),
    ).toEqual({
      kind: 'refused',
      reason: 'unsupported-unit',
      message: 'Unidade do 3MF não suportada; apenas arquivos em milímetros.',
    })
    expect(prepareOrganizerMeshFootprints(null)).toMatchObject({
      reason: 'invalid-snapshot',
    })
    expect(
      prepareOrganizerMeshFootprints({ items: [item] }, { clearance: -1 }),
    ).toMatchObject({
      reason: 'invalid-snapshot',
    })
    expect(prepareOrganizerMeshFootprints({ items: [] })).toEqual({
      kind: 'prepared',
      items: [],
    })
  })
  it('bounds component depth and item count', () => {
    let object: OrganizerObjectSnapshot = { kind: 'mesh', mesh: SQUARE }
    for (let i = 0; i <= ORGANIZER_MESH_LIMITS.componentDepth; i++) {
      object = { kind: 'components', components: [{ object }] }
    }
    expect(
      prepareOrganizerMeshFootprints({
        items: [{ index: 0, objectId: '1', object }],
      }),
    ).toMatchObject({
      reason: 'limit-exceeded',
    })
    const items = Array.from(
      { length: ORGANIZER_MESH_LIMITS.items + 1 },
      (_, index) => ({
        index,
        objectId: '1',
        object: { kind: 'components', components: [] } as const,
      }),
    )
    // Shared children fan out to 2^31 visits in a naive walk; the visit budget refuses quickly.
    let shared: OrganizerObjectSnapshot = { kind: 'components', components: [] }
    for (let i = 0; i < 31; i++) {
      shared = {
        kind: 'components',
        components: [{ object: shared }, { object: shared }],
      }
    }
    expect(
      prepareOrganizerMeshFootprints({
        items: [{ index: 0, objectId: '1', object: shared }],
      }),
    ).toMatchObject({ reason: 'limit-exceeded' })
    expect(prepareOrganizerMeshFootprints({ items })).toMatchObject({
      reason: 'limit-exceeded',
    })
  })
})
