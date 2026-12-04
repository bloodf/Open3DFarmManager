// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py.
// Expected values are literals recorded by running the source _walk/_objects on the equivalent XML.
import { describe, expect, it } from 'vitest'
import {
  type ModelFileRecord,
  type ObjectSettings,
  walkModel,
} from '../../../packages/shared/src/orca-embedder/embedder-component-mesh-walk'

const M = '3D/3dmodel.model'
const P = '3D/Objects/part.model'
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const files = (entries: [string, ModelFileRecord][]) => new Map(entries)
const one = (record: ModelFileRecord) =>
  walkModel({ main: M, files: files([[M, record]]) })
const vertex = (x: string, y: string, z: string) => ({ x, y, z })

describe('embedder component/mesh walk', () => {
  it('walks plain and component objects with transforms, repeated instances and source order', () => {
    const settings = new Map<string, ObjectSettings>([
      [
        '3',
        {
          name: 'Box',
          extruder: '2',
          layerHeight: '0.2',
          parts: new Map([
            ['7', { name: 'Body', subtype: 'normal_part', extruder: '3' }],
            ['8', { name: 'Hole', subtype: 'negative_volume', extruder: '' }],
          ]),
        },
      ],
    ])
    const result = walkModel({
      main: M,
      settings,
      files: files([
        [
          M,
          {
            unit: 'millimeter',
            objects: [
              {
                id: '1',
                mesh: {
                  vertices: [
                    vertex('0', '0', '0'),
                    vertex('10.1', '0', '0'),
                    vertex('0', '-2.5', '3'),
                  ],
                  triangles: [{ v1: '0', v2: '1', v3: '2' }],
                },
              },
              {
                id: '3',
                components: [
                  {
                    path: '/3D/Objects/part.model',
                    file: P,
                    objectId: '7',
                    transform: '1 0 0 0 1 0 0 0 1 5 6 7',
                  },
                  { path: '/3D/Objects/part.model', file: P, objectId: '8' },
                ],
              },
              { id: '9', mesh: { vertices: [], triangles: [] } },
            ],
            items: [
              { objectId: '3', transform: '0 1 0 -1 0 0 0 0 1 100 50 0' },
              { objectId: '1', printable: '0' },
              { objectId: '42' },
              { objectId: '3', transform: '1 0 0 0 1 0 0 0 1 20 0 0' },
            ],
          },
        ],
        [
          P,
          {
            objects: [
              {
                id: '7',
                mesh: {
                  vertices: [
                    vertex('1', '2', '3'),
                    vertex('-1', '0.5', '1e1'),
                    vertex('0', '0', '0'),
                  ],
                  triangles: [{ v1: '2', v2: '1', v3: '0' }],
                },
              },
              {
                id: '8',
                mesh: { vertices: [vertex('0', '0', '0')], triangles: [] },
              },
            ],
            items: [{ objectId: '7' }],
          },
        ],
      ]),
    })
    expect(result).toEqual({
      ok: true,
      main: M,
      objects: [
        {
          id: '1',
          name: 'object 1',
          index: 1,
          extruder: '1',
          usesPath: false,
          plain: true,
          layerHeight: '',
          parts: [
            {
              id: '1',
              name: '',
              subtype: 'normal_part',
              matrix: I,
              file: M,
              extruder: '',
            },
          ],
        },
        {
          id: '3',
          name: 'Box',
          index: 2,
          extruder: '2',
          usesPath: true,
          plain: false,
          layerHeight: '0.2',
          parts: [
            {
              id: '7',
              name: 'Body',
              subtype: 'normal_part',
              matrix: [1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1],
              file: P,
              extruder: '3',
            },
            {
              id: '8',
              name: 'Hole',
              subtype: 'negative_volume',
              matrix: I,
              file: P,
              extruder: '',
            },
          ],
        },
      ],
      items: [
        {
          index: 0,
          objectId: '3',
          transform: [0, -1, 0, 100, 1, 0, 0, 50, 0, 0, 1, 0, 0, 0, 0, 1],
          printable: true,
          instance: 0,
        },
        {
          index: 1,
          objectId: '1',
          transform: I,
          printable: false,
          instance: 0,
        },
        {
          index: 3,
          objectId: '3',
          transform: [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          printable: true,
          instance: 1,
        },
      ],
      droppedItems: [2],
      meshes: [
        {
          file: M,
          objectId: '1',
          mesh: {
            positions: [0, 0, 0, 10.100000381469727, 0, 0, 0, -2.5, 3],
            indices: [0, 1, 2],
            bbox: [0, -2.5, 0, 10.100000381469727, 0, 3],
          },
        },
        {
          file: M,
          objectId: '9',
          mesh: { positions: [], indices: [], bbox: [] },
        },
        {
          file: P,
          objectId: '7',
          mesh: {
            positions: [1, 2, 3, -1, 0.5, 10, 0, 0, 0],
            indices: [2, 1, 0],
            bbox: [-1, 0, 0, 1, 2, 10],
          },
        },
        {
          file: P,
          objectId: '8',
          mesh: { positions: [0, 0, 0], indices: [], bbox: [0, 0, 0, 0, 0, 0] },
        },
      ],
    })
    expect(Object.isFrozen(result)).toBe(true)
  })

  it('keeps source identity for local components and a repeated object id (last definition wins)', () => {
    const result = one({
      objects: [
        { id: '2', mesh: { vertices: [vertex('1', '1', '1')], triangles: [] } },
        { id: '4', components: [{ objectId: '2', transform: ' ' }] },
        { id: '2', mesh: { vertices: [vertex('5', '5', '5')], triangles: [] } },
      ],
      items: [{ objectId: '2' }, { objectId: '4' }],
    })
    expect(
      result.ok &&
        result.objects.map((o) => [o.id, o.index, o.plain, o.usesPath]),
    ).toEqual([
      ['2', 3, true, false],
      ['4', 2, false, false],
    ])
    expect(result.ok && result.objects[1]?.parts).toEqual([
      {
        id: '2',
        name: '',
        subtype: 'normal_part',
        matrix: I,
        file: M,
        extruder: '',
      },
    ])
    expect(result.ok && result.meshes).toEqual([
      {
        file: M,
        objectId: '2',
        mesh: { positions: [5, 5, 5], indices: [], bbox: [5, 5, 5, 5, 5, 5] },
      },
    ])
  })

  it('accepts Python float/int syntax and non-finite coordinates like the source', () => {
    const result = one({
      objects: [
        {
          id: '1',
          mesh: {
            vertices: [
              vertex(' 1_0 ', '-.5', '+2.E1'),
              vertex('Infinity', '-inf', '1e39'),
            ],
            triangles: [{ v1: ' +0 ', v2: '0_1', v3: '00' }],
          },
        },
      ],
      items: [{ objectId: '1' }],
    })
    expect(result.ok && result.meshes[0]?.mesh).toEqual({
      positions: [10, -0.5, 20, Infinity, -Infinity, Infinity],
      indices: [0, 1, 0],
      bbox: [10, -Infinity, 20, Infinity, -0.5, Infinity],
    })
  })

  it.each([
    ['bad float', { x: 'abc', y: '0', z: '0' }, undefined],
    ['missing vertex attribute', { x: '1', y: '0' }, undefined],
    [
      'negative index',
      { x: '1', y: '0', z: '0' },
      { v1: '-1', v2: '0', v3: '0' },
    ],
    [
      'index above uint32',
      { x: '1', y: '0', z: '0' },
      { v1: '4294967296', v2: '0', v3: '0' },
    ],
    [
      'float index',
      { x: '1', y: '0', z: '0' },
      { v1: '1.0', v2: '0', v3: '0' },
    ],
  ])('refuses malformed values as bad_xml: %s', (_, v, t) => {
    const result = one({
      objects: [{ id: '1', mesh: { vertices: [v], triangles: t ? [t] : [] } }],
      items: [],
    })
    expect(result).toMatchObject({ ok: false, code: 'bad_xml', file: M })
    expect(!result.ok && result.message).toBe(
      'O arquivo de modelo tem um valor inválido.',
    )
  })

  it('refuses a transform without 12 numbers and a bad item in a component file', () => {
    expect(
      one({
        objects: [{ id: '1', mesh: { vertices: [], triangles: [] } }],
        items: [{ objectId: '1', transform: '1 0 0 0 1 0 0 0 1 0 0' }],
      }),
    ).toMatchObject({
      ok: false,
      code: 'bad_xml',
      detail: `${M}: a 3MF transform has 12 numbers`,
    })
    expect(
      walkModel({
        main: M,
        files: files([
          [
            M,
            {
              objects: [
                {
                  id: '1',
                  components: [{ path: '/' + P, file: P, objectId: '7' }],
                },
              ],
              items: [{ objectId: '1' }],
            },
          ],
          [
            P,
            {
              objects: [{ id: '7', mesh: { vertices: [], triangles: [] } }],
              items: [{ objectId: '7', transform: 'x' }],
            },
          ],
        ]),
      }),
    ).toMatchObject({ ok: false, code: 'bad_xml', file: P })
  })

  it('refuses unsupported units and out-of-range triangles', () => {
    expect(one({ unit: 'inch', objects: [], items: [] })).toMatchObject({
      ok: false,
      code: 'bad_unit',
      detail: 'unit inch is not supported; only millimetre files',
      message:
        'A unidade do modelo não é suportada; use arquivos em milímetros.',
    })
    const v = { x: '1', y: '0', z: '0' }
    expect(
      one({
        objects: [
          {
            id: '5',
            mesh: {
              vertices: [v, v, v],
              triangles: [{ v1: '0', v2: '1', v3: '3' }],
            },
          },
        ],
        items: [],
      }),
    ).toMatchObject({
      ok: false,
      code: 'bad_mesh',
      detail: 'object 5 has a triangle outside its vertices',
    })
    expect(
      one({
        objects: [
          {
            id: '5',
            mesh: { vertices: [], triangles: [{ v1: '0', v2: '0', v3: '0' }] },
          },
        ],
        items: [],
      }),
    ).toMatchObject({
      ok: false,
      code: 'bad_mesh',
      detail: 'object 5 has a triangle outside its vertices',
    })
  })

  it.each([
    ['missing', [{ id: '1', components: [{ objectId: '99' }] }], '99'],
    ['self_reference', [{ id: '1', components: [{ objectId: '1' }] }], '1'],
    [
      'cycle',
      [
        { id: '1', components: [{ objectId: '2' }] },
        { id: '2', components: [{ objectId: '1' }] },
      ],
      '2',
    ],
  ])(
    'refuses component references that are not meshes: %s',
    (reason, objects, cid) => {
      expect(one({ objects, items: [{ objectId: '1' }] })).toEqual({
        ok: false,
        code: 'nested_components',
        message: 'Um componente não aponta para uma malha.',
        detail: `component ${cid} is not a mesh`,
        file: M,
        reason,
      })
    },
  )

  it('ignores a broken component on an object the build does not reference', () => {
    const result = one({
      objects: [
        { id: '1', components: [{ objectId: '99' }] },
        { id: '2', mesh: { vertices: [], triangles: [] } },
      ],
      items: [{ objectId: '2' }],
    })
    expect(result.ok && result.objects.map((o) => o.id)).toEqual(['2'])
  })

  it('refuses a missing main model, an unresolved path and a missing component file', () => {
    expect(walkModel({ main: M, files: files([]) })).toMatchObject({
      ok: false,
      code: 'no_model',
    })
    expect(
      one({
        objects: [
          { id: '1', components: [{ path: '/3D/x.model', objectId: '7' }] },
        ],
        items: [],
      }),
    ).toMatchObject({
      ok: false,
      code: 'missing_model_file',
      detail: '/3D/x.model',
    })
    expect(
      one({
        objects: [
          { id: '1', components: [{ path: '/' + P, file: P, objectId: '7' }] },
        ],
        items: [],
      }),
    ).toMatchObject({ ok: false, code: 'missing_model_file', file: P })
  })

  it('refuses records over the explicit limits before walking', () => {
    const v = { x: '0', y: '0', z: '0' }
    expect(
      walkModel({
        main: M,
        files: files([
          [
            M,
            {
              objects: [{ id: '1', mesh: { vertices: [v, v], triangles: [] } }],
              items: [],
            },
          ],
        ]),
        limits: { maxVertices: 1 },
      }),
    ).toMatchObject({
      ok: false,
      code: 'limit_exceeded',
      detail: 'vertices: 2 > 1',
      message: 'O modelo é grande demais para ser lido com segurança.',
    })
  })
})
