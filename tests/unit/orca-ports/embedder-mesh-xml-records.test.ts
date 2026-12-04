// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  componentMatrix,
  meshObjectXml,
  partXml,
} from '../../../packages/shared/src/orca-embedder/embedder-mesh-xml-records'
import type {
  BedBounds,
  Matrix4,
} from '../../../packages/shared/src/orca-embedder/embedder-variable-layers'

// Every expected string and matrix below is the literal output of
// `src/embedder/threemf.py` at cd06ce1b4120f8e991b632108892edbef760eaee, run
// on CPython 3.14.4 with `uuid.uuid4` pinned to UUID below.

const IDENTITY: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const BED: BedBounds = [
  [0, 0],
  [250, 210],
]
const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

const LIMIT_COORDINATES = [
  0.5009765625, 123456789.5, 123456788.5, 999999999.5, 1234567890.0,
  1234567895.0, 1e-5, 0.0001, 1.0000000005, 0.30000000000000004,
  0.3333333333333333, 0.6666666666666666, 123456789.0, 5e-324,
  1.7976931348623157e308, -0.0, -1e-5, 0.1,
]

describe('embedder mesh object XML', () => {
  it('writes vertices, triangles and the production UUID attribute in order', () => {
    expect(
      meshObjectXml({
        id: '42',
        vertices: [
          [0, 0, 0],
          [1.5, -2.25, 3],
          [4, 5, 6.5],
          [7.25, 8, -9.125],
        ],
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
        ],
        productionPrefix: 'p',
        uuid: UUID,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="42" p:UUID="3f2504e0-4f89-41d3-9a0c-0305e82c3301" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="0" y="0" z="0"/>\n     <vertex x="1.5" y="-2.25" z="3"/>\n     <vertex x="4" y="5" z="6.5"/>\n     <vertex x="7.25" y="8" z="-9.125"/>\n    </vertices>\n    <triangles>\n     <triangle v1="0" v2="1" v3="2"/>\n     <triangle v1="0" v2="2" v3="3"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('omits the UUID attribute when the file binds no production prefix', () => {
    expect(
      meshObjectXml({
        id: '7',
        vertices: [[1, 2, 3]],
        triangles: [[0, 0, 0]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="7" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="1" y="2" z="3"/>\n    </vertices>\n    <triangles>\n     <triangle v1="0" v2="0" v3="0"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('writes empty vertex and triangle blocks for an empty mesh', () => {
    expect(
      meshObjectXml({
        id: '1',
        vertices: [],
        triangles: [],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="1" type="other">\n   <mesh>\n    <vertices>\n    </vertices>\n    <triangles>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('keeps vertex order and triangle winding exactly as supplied', () => {
    expect(
      meshObjectXml({
        id: '9',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        triangles: [
          [2, 1, 0],
          [0, 1, 2],
        ],
        productionPrefix: 'p',
        uuid: UUID,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="9" p:UUID="3f2504e0-4f89-41d3-9a0c-0305e82c3301" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="0" y="0" z="0"/>\n     <vertex x="1" y="0" z="0"/>\n     <vertex x="0" y="1" z="0"/>\n    </vertices>\n    <triangles>\n     <triangle v1="2" v2="1" v3="0"/>\n     <triangle v1="0" v2="1" v3="2"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('writes 9 significant digits and rounds exact ties to even', () => {
    expect(
      meshObjectXml({
        id: '3',
        vertices: [
          [0.5009765625, 1e-5, -0],
          [1.23456789e9, 999999999.5, 1e-4],
          [0.30000000000000004, 123456789, 1.7976931348623157e308],
        ],
        triangles: [[0, 1, 2]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="3" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="0.500976562" y="1e-05" z="0"/>\n     <vertex x="1.23456789e+09" y="1e+09" z="0.0001"/>\n     <vertex x="0.3" y="123456789" z="1.79769313e+308"/>\n    </vertices>\n    <triangles>\n     <triangle v1="0" v2="1" v3="2"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('accepts a triangle index at the last vertex', () => {
    expect(
      meshObjectXml({
        id: '5',
        vertices: [
          [0, 0, 0],
          [1, 1, 1],
          [2, 2, 2],
        ],
        triangles: [[0, 1, 2]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="5" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="0" y="0" z="0"/>\n     <vertex x="1" y="1" z="1"/>\n     <vertex x="2" y="2" z="2"/>\n    </vertices>\n    <triangles>\n     <triangle v1="0" v2="1" v3="2"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('formats every numeric limit the way the source formats it', () => {
    expect(
      meshObjectXml({
        id: '18',
        vertices: LIMIT_COORDINATES.map((value) => [value, 0, 0]),
        triangles: [[0, 1, 2]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: true,
      xml: '  <object id="18" type="other">\n   <mesh>\n    <vertices>\n     <vertex x="0.500976562" y="0" z="0"/>\n     <vertex x="123456790" y="0" z="0"/>\n     <vertex x="123456788" y="0" z="0"/>\n     <vertex x="1e+09" y="0" z="0"/>\n     <vertex x="1.23456789e+09" y="0" z="0"/>\n     <vertex x="1.2345679e+09" y="0" z="0"/>\n     <vertex x="1e-05" y="0" z="0"/>\n     <vertex x="0.0001" y="0" z="0"/>\n     <vertex x="1" y="0" z="0"/>\n     <vertex x="0.3" y="0" z="0"/>\n     <vertex x="0.333333333" y="0" z="0"/>\n     <vertex x="0.666666667" y="0" z="0"/>\n     <vertex x="123456789" y="0" z="0"/>\n     <vertex x="4.94065646e-324" y="0" z="0"/>\n     <vertex x="1.79769313e+308" y="0" z="0"/>\n     <vertex x="0" y="0" z="0"/>\n     <vertex x="-1e-05" y="0" z="0"/>\n     <vertex x="0.1" y="0" z="0"/>\n    </vertices>\n    <triangles>\n     <triangle v1="0" v2="1" v3="2"/>\n    </triangles>\n   </mesh>\n  </object>\n',
    })
  })

  it('refuses a triangle outside its vertices', () => {
    expect(
      meshObjectXml({
        id: '12',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        triangles: [[0, 1, 3]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_mesh',
      detail: 'object 12 has a triangle outside its vertices',
      reason: 'A malha gerada tem um triângulo fora dos vértices informados.',
    })
  })

  it('refuses a negative triangle index', () => {
    expect(
      meshObjectXml({
        id: '12',
        vertices: [[0, 0, 0]],
        triangles: [[0, -1, 0]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_mesh',
      detail: 'object 12 has a triangle outside its vertices',
      reason: 'A malha gerada tem um triângulo fora dos vértices informados.',
    })
  })

  it('refuses a triangle index that is not an integer', () => {
    expect(
      meshObjectXml({
        id: '12',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        triangles: [[0, 1.5, 1]],
        productionPrefix: null,
        uuid: null,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_mesh',
      detail: 'object 12 has a triangle index that is not an integer',
      reason:
        'A malha gerada tem um índice de triângulo que não é um número inteiro.',
    })
  })

  it('refuses non-finite coordinates', () => {
    for (const coordinate of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -Infinity,
    ]) {
      expect(
        meshObjectXml({
          id: '42',
          vertices: [[0, coordinate, 0]],
          triangles: [],
          productionPrefix: null,
          uuid: null,
        }),
      ).toEqual({
        ok: false,
        code: 'non_finite',
        detail: 'a vertex of object 42 is not finite',
        reason: 'Os valores informados precisam ser números finitos.',
      })
    }
  })

  it('refuses an id that is not a safe attribute token', () => {
    for (const id of ['4"2', 'a b', 'a<b', '', 'id/1']) {
      expect(
        meshObjectXml({
          id,
          vertices: [],
          triangles: [],
          productionPrefix: null,
          uuid: null,
        }),
      ).toEqual({
        ok: false,
        code: 'bad_id',
        detail: `id ${id} cannot be written as an XML attribute`,
        reason:
          'O identificador informado não pode ser escrito com segurança no XML.',
      })
    }
  })

  it('refuses a production prefix that is not an XML prefix', () => {
    for (const prefix of ['1p', 'p:q', 'p q', 'p"q', '']) {
      expect(
        meshObjectXml({
          id: '42',
          vertices: [],
          triangles: [],
          productionPrefix: prefix,
          uuid: UUID,
        }),
      ).toEqual({
        ok: false,
        code: 'bad_production_prefix',
        detail: `prefix ${prefix} is not an XML prefix`,
        reason: 'O prefixo do namespace de produção não é um nome XML válido.',
      })
    }
  })

  it('refuses a UUID that is not in canonical form', () => {
    for (const uuid of [
      '3f2504e0-4f89-41d3-9a0c-0305e82c330',
      '3f2504e04f8941d39a0c0305e82c3301',
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301 ',
      'zzzzzzzz-4f89-41d3-9a0c-0305e82c3301',
    ]) {
      expect(
        meshObjectXml({
          id: '42',
          vertices: [],
          triangles: [],
          productionPrefix: 'p',
          uuid,
        }),
      ).toEqual({
        ok: false,
        code: 'bad_uuid',
        detail: `UUID ${uuid} is not in canonical form`,
        reason: 'O UUID informado não está no formato canônico.',
      })
    }
  })

  it('refuses a production prefix without a UUID', () => {
    expect(
      meshObjectXml({
        id: '42',
        vertices: [],
        triangles: [],
        productionPrefix: 'p',
        uuid: null,
      }),
    ).toEqual({
      ok: false,
      code: 'missing_uuid',
      detail: 'the production prefix needs a UUID',
      reason:
        'Informe o UUID da malha quando o prefixo de produção estiver definido.',
    })
  })

  it('refuses a UUID without a production prefix', () => {
    expect(
      meshObjectXml({
        id: '42',
        vertices: [],
        triangles: [],
        productionPrefix: null,
        uuid: UUID,
      }),
    ).toEqual({
      ok: false,
      code: 'unexpected_uuid',
      detail: 'a UUID was supplied for a file without a production prefix',
      reason:
        'Não informe UUID quando o arquivo não tiver prefixo de produção.',
    })
  })
})

describe('embedder part XML', () => {
  it('writes the identity matrix as the Orca matrix metadata', () => {
    expect(
      partXml({
        id: '7',
        name: 'Embedder M3 (embedded)',
        matrix: IDENTITY,
        extruder: '1',
        faceCount: 12,
      }),
    ).toEqual({
      ok: true,
      xml: '    <part id="7" subtype="negative_part">\n      <metadata key="name" value="Embedder M3 (embedded)"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n      <metadata key="extruder" value="1"/>\n      <mesh_stat face_count="12" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n',
    })
  })

  it('escapes every special character the way quoteattr does', () => {
    expect(
      partXml({
        id: '8',
        name: 'M3 "quoted" & <tag> \'single\'\ttab\nnewline',
        matrix: IDENTITY,
        extruder: '2',
        faceCount: 3,
      }),
    ).toEqual({
      ok: true,
      xml: '    <part id="8" subtype="negative_part">\n      <metadata key="name" value="M3 &quot;quoted&quot; &amp; &lt;tag&gt; \'single\'&#9;tab&#10;newline"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n      <metadata key="extruder" value="2"/>\n      <mesh_stat face_count="3" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n',
    })
  })

  it('writes empty name and extruder with a zero face count', () => {
    expect(
      partXml({
        id: '9',
        name: '',
        matrix: IDENTITY,
        extruder: '',
        faceCount: 0,
      }),
    ).toEqual({
      ok: true,
      xml: '    <part id="9" subtype="negative_part">\n      <metadata key="name" value=""/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n      <metadata key="extruder" value=""/>\n      <mesh_stat face_count="0" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n',
    })
  })

  it('writes a translated matrix row-major', () => {
    expect(
      partXml({
        id: '10',
        name: 'Pocket',
        matrix: [1, 0, 0, 10, 0, 1, 0, -20.5, 0, 0, 1, 0, 0, 0, 0, 1],
        extruder: '1',
        faceCount: 1,
      }),
    ).toEqual({
      ok: true,
      xml: '    <part id="10" subtype="negative_part">\n      <metadata key="name" value="Pocket"/>\n      <metadata key="matrix" value="1 0 0 10 0 1 0 -20.5 0 0 1 0 0 0 0 1"/>\n      <metadata key="extruder" value="1"/>\n      <mesh_stat face_count="1" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n',
    })
  })

  it('writes exponential matrix entries at the source limits', () => {
    expect(
      partXml({
        id: '11',
        name: 'Tiny',
        matrix: [
          1e-5, 0, 0, 0, 0, 1234567890, 0, 0, 0, 0, 0.5009765625, 0, 0, 0, 0, 1,
        ],
        extruder: '1',
        faceCount: 64,
      }),
    ).toEqual({
      ok: true,
      xml: '    <part id="11" subtype="negative_part">\n      <metadata key="name" value="Tiny"/>\n      <metadata key="matrix" value="1e-05 0 0 0 0 1.23456789e+09 0 0 0 0 0.500976562 0 0 0 0 1"/>\n      <metadata key="extruder" value="1"/>\n      <mesh_stat face_count="64" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n',
    })
  })

  it('refuses an id that is not a safe attribute token', () => {
    expect(
      partXml({
        id: '7"',
        name: 'Pocket',
        matrix: IDENTITY,
        extruder: '1',
        faceCount: 1,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_id',
      detail: 'id 7" cannot be written as an XML attribute',
      reason:
        'O identificador informado não pode ser escrito com segurança no XML.',
    })
  })

  it('refuses a non-finite matrix', () => {
    expect(
      partXml({
        id: '7',
        name: 'Pocket',
        matrix: [1, 0, 0, Number.NaN, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        extruder: '1',
        faceCount: 1,
      }),
    ).toEqual({
      ok: false,
      code: 'non_finite',
      detail: 'the matrix of part 7 is not finite',
      reason: 'Os valores informados precisam ser números finitos.',
    })
  })

  it('refuses a face count that is not a non-negative integer', () => {
    for (const faceCount of [-1, 1.5, Number.NaN, 2 ** 53]) {
      expect(
        partXml({
          id: '7',
          name: 'Pocket',
          matrix: IDENTITY,
          extruder: '1',
          faceCount,
        }),
      ).toEqual({
        ok: false,
        code: 'bad_face_count',
        detail: 'part 7 has a face count that is not a non-negative integer',
        reason:
          'A contagem de faces precisa ser um número inteiro não negativo.',
      })
    }
  })
})

describe('embedder component matrix', () => {
  it('returns the identity record for an identity item on plate 1', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: null }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
        0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 0 0 0',
      matrixConfig: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1',
      mirrored: false,
    })
  })

  it('treats plate 0 as plate 1, as the source does', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 0 }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
        0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 0 0 0',
      matrixConfig: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1',
      mirrored: false,
    })
  })

  it('moves the pocket from plate 2 into the object frame', () => {
    expect(
      componentMatrix({
        items: [
          {
            index: 0,
            transform: [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1],
            plate: 2,
          },
        ],
        itemIndex: 0,
        plateCount: 4,
        bed: BED,
        transform: [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3, 0, 0, 0, 1],
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, 291.0, 0.0, 1.0, 0.0, -18.0, 0.0, 0.0, 1.0, -27.0, 0.0,
        0.0, 0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 291 -18 -27',
      matrixConfig: '1 0 0 291 0 1 0 -18 0 0 1 -27 0 0 0 1',
      mirrored: false,
    })
  })

  it('mirrors a left-handed pocket transform back to right-handed', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 1 }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: [-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, 5.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
        0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 5 0 0',
      matrixConfig: '1 0 0 5 0 1 0 0 0 0 1 0 0 0 0 1',
      mirrored: true,
    })
  })

  it('uses the first item when two items share an index', () => {
    expect(
      componentMatrix({
        items: [
          {
            index: 3,
            transform: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            plate: 1,
          },
          {
            index: 3,
            transform: [1, 0, 0, 99, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            plate: 1,
          },
        ],
        itemIndex: 3,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
        0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 -1 0 0',
      matrixConfig: '1 0 0 -1 0 1 0 0 0 0 1 0 0 0 0 1',
      mirrored: false,
    })
  })

  it('lays out a plate beyond the plate count on the source grid', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 5 }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: true,
      matrix: [
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1008.0, 0.0, 0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0,
      ],
      transform3mf: '1 0 0 0 1 0 0 0 1 0 -1008 0',
      matrixConfig: '1 0 0 0 0 1 0 -1008 0 0 1 0 0 0 0 1',
      mirrored: false,
    })
  })

  it('inverts a rotated item transform at the source precision', () => {
    expect(
      componentMatrix({
        items: [
          {
            index: 0,
            transform: [
              6.123233995736766e-17, -1, 0, 0, 1, 6.123233995736766e-17, 0, 0,
              0, 0, 1, 0, 0, 0, 0, 1,
            ],
            plate: 1,
          },
        ],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      }),
    ).toEqual({
      ok: true,
      matrix: [
        6.123233995736766e-17, 1.0, 0.0, 6.123233995736766e-17, -1.0,
        6.123233995736766e-17, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0,
        1.0,
      ],
      transform3mf:
        '6.123234e-17 -1 0 1 6.123234e-17 0 0 0 1 6.123234e-17 -1 0',
      matrixConfig:
        '6.123234e-17 1 0 6.123234e-17 -1 6.123234e-17 0 -1 0 0 1 0 0 0 0 1',
      mirrored: false,
    })
  })

  it('refuses a build item that does not exist', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 1 }],
        itemIndex: 99,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_item',
      detail: 'no build item 99',
      reason: 'O item de construção informado não existe no projeto.',
    })
  })

  it('refuses plate 2 and beyond when the printable area is unknown', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 2 }],
        itemIndex: 0,
        plateCount: 1,
        bed: null,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'no_bed',
      detail: 'the printable area is unknown; plates cannot be told apart',
      reason:
        'A área imprimível é desconhecida; não é possível distinguir as placas.',
    })
  })

  it('refuses a singular item transform', () => {
    expect(
      componentMatrix({
        items: [
          {
            index: 0,
            transform: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            plate: 1,
          },
        ],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'singular_matrix',
      detail: 'singular matrix',
      reason: 'A transformação do item de construção não pode ser invertida.',
    })
  })

  it('refuses non-finite transforms and bed bounds', () => {
    expect(
      componentMatrix({
        items: [
          {
            index: 0,
            transform: [
              1,
              0,
              0,
              Number.NaN,
              0,
              1,
              0,
              0,
              0,
              0,
              1,
              0,
              0,
              0,
              0,
              1,
            ],
            plate: 1,
          },
        ],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'non_finite',
      detail: 'the item transform is not finite',
      reason: 'Os valores informados precisam ser números finitos.',
    })
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 1 }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: [1, 0, 0, 0, 0, 1, 0, Infinity, 0, 0, 1, 0, 0, 0, 0, 1],
      }),
    ).toEqual({
      ok: false,
      code: 'non_finite',
      detail: 'the pocket transform is not finite',
      reason: 'Os valores informados precisam ser números finitos.',
    })
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 2 }],
        itemIndex: 0,
        plateCount: 2,
        bed: [
          [0, 0],
          [Number.NaN, 210],
        ],
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'non_finite',
      detail: 'the printable area is not finite',
      reason: 'Os valores informados precisam ser números finitos.',
    })
  })

  it('refuses a plate or plate count that is not a non-negative integer', () => {
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: Number.NaN }],
        itemIndex: 0,
        plateCount: 1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_plate',
      detail: 'build item 0 has a plate that is not a non-negative integer',
      reason:
        'A placa do item de construção precisa ser um número inteiro não negativo.',
    })
    expect(
      componentMatrix({
        items: [{ index: 0, transform: IDENTITY, plate: 1 }],
        itemIndex: 0,
        plateCount: -1,
        bed: BED,
        transform: IDENTITY,
      }),
    ).toEqual({
      ok: false,
      code: 'bad_plate_count',
      detail: 'plate count -1 is not a non-negative integer',
      reason:
        'A quantidade de placas precisa ser um número inteiro não negativo.',
    })
  })
})
