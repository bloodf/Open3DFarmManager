// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  PLATE_OWNERSHIP_LIMITS,
  printableAreaBounds,
  resolvePlateOwnership,
  type BuildItemSnapshot,
  type PartBoundsSnapshot,
  type PlateOwnershipInput,
} from '../../../packages/shared/src/orca-embedder/embedder-plate-ownership'
import type { Matrix4 } from '../../../packages/shared/src/orca-embedder/embedder-variable-layers'

const I: Matrix4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const at = (x: number, y = 0): Matrix4 => [
  1,
  0,
  0,
  x,
  0,
  1,
  0,
  y,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
]
const cube: PartBoundsSnapshot = {
  subtype: 'normal_part',
  matrix: I,
  bbox: [0, 0, 0, 10, 10, 10],
}
const BED = '0x0,200x0,200x200,0x200'
const twoPlates = {
  plates: [
    { platerId: '1', modelInstances: [] },
    { platerId: '2', modelInstances: [] },
  ],
}
const item = (objectId: string, transform: Matrix4 = I): BuildItemSnapshot => ({
  objectId,
  transform,
})
const base = (over: Partial<PlateOwnershipInput>): PlateOwnershipInput => ({
  modelSettings: twoPlates,
  projectPrintableArea: BED,
  items: [],
  objects: new Map(),
  ...over,
})

describe('printableAreaBounds (source _bed)', () => {
  it('reads comma strings and point lists into min/max corners', () => {
    expect(printableAreaBounds(BED)).toEqual([
      [0, 0],
      [200, 200],
    ])
    expect(
      printableAreaBounds(['-5x10', '250x10', '250x260', '-5x260']),
    ).toEqual([
      [-5, 10],
      [250, 260],
    ])
    expect(printableAreaBounds('0x0x1,3x0x1,3x4x1')).toEqual([
      [0, 0],
      [3, 4],
    ])
  })

  it('returns null for missing, short or unparsable areas', () => {
    expect(printableAreaBounds(undefined)).toBeNull()
    expect(printableAreaBounds(null)).toBeNull()
    expect(printableAreaBounds('0x0,200x0')).toBeNull()
    expect(printableAreaBounds('0x0,ax0,200x200')).toBeNull()
    expect(printableAreaBounds('0x0,200,200x200')).toBeNull()
  })
})

describe('resolvePlateOwnership: model_settings listing', () => {
  it('maps (object id, instance number) to the listed plate across plates', () => {
    const result = resolvePlateOwnership(
      base({
        modelSettings: {
          plates: [
            {
              platerId: '1',
              modelInstances: [{ objectId: '2', instanceId: '0' }],
            },
            {
              platerId: '2',
              modelInstances: [
                { objectId: '2', instanceId: '1' },
                { objectId: '5' },
              ],
            },
          ],
        },
        projectPrintableArea: undefined,
        items: [item('2'), item('2'), item('5')],
      }),
    )
    expect(result).toEqual({
      ok: true,
      plateCount: 2,
      items: [
        {
          index: 0,
          objectId: '2',
          instance: 0,
          plate: 1,
          source: 'model_settings',
        },
        {
          index: 1,
          objectId: '2',
          instance: 1,
          plate: 2,
          source: 'model_settings',
        },
        {
          index: 2,
          objectId: '5',
          instance: 0,
          plate: 2,
          source: 'model_settings',
        },
      ],
    })
  })

  it('numbers plates by position when plater_id is absent and parses digit instance ids', () => {
    const result = resolvePlateOwnership(
      base({
        modelSettings: {
          plates: [
            { modelInstances: [] },
            {
              platerId: '',
              modelInstances: [
                { objectId: '9', instanceId: '' },
                { objectId: '9', instanceId: '007' },
              ],
            },
          ],
        },
        items: [
          item('9'),
          ...Array.from({ length: 7 }, () => item('x', at(0))),
        ],
        objects: new Map([['x', [cube]]]),
      }),
    )
    expect(result.ok && result.items[0]).toEqual({
      index: 0,
      objectId: '9',
      instance: 0,
      plate: 2,
      source: 'model_settings',
    })
  })

  it('keeps identifiers exact: "02" is not "2"', () => {
    const result = resolvePlateOwnership(
      base({
        modelSettings: {
          plates: [
            {
              platerId: '1',
              modelInstances: [{ objectId: '2', instanceId: '0' }],
            },
            { platerId: '2', modelInstances: [] },
          ],
        },
        items: [item('02', at(250))],
        objects: new Map([['02', [cube]]]),
      }),
    )
    expect(result).toEqual({
      ok: true,
      plateCount: 2,
      items: [
        { index: 0, objectId: '02', instance: 0, plate: 2, source: 'bounds' },
      ],
    })
  })

  it('tolerates the same instance repeated on the same plate', () => {
    const result = resolvePlateOwnership(
      base({
        modelSettings: {
          plates: [
            {
              platerId: '1',
              modelInstances: [
                { objectId: '3', instanceId: '0' },
                { objectId: '3', instanceId: '0' },
              ],
            },
          ],
        },
        items: [item('3')],
      }),
    )
    expect(result).toEqual({
      ok: true,
      plateCount: 1,
      items: [
        {
          index: 0,
          objectId: '3',
          instance: 0,
          plate: 1,
          source: 'model_settings',
        },
      ],
    })
  })
})

describe('resolvePlateOwnership: fallback (source _plate_of)', () => {
  it('puts unlisted items on plate 1 when there is one plate or no model_settings', () => {
    expect(
      resolvePlateOwnership(
        base({
          modelSettings: null,
          projectPrintableArea: undefined,
          items: [item('1', at(5000))],
        }),
      ),
    ).toEqual({
      ok: true,
      plateCount: 1,
      items: [
        {
          index: 0,
          objectId: '1',
          instance: 0,
          plate: 1,
          source: 'single_plate',
        },
      ],
    })
  })

  it('numbers repeated instances in build order and mixes listing with bounds', () => {
    const result = resolvePlateOwnership(
      base({
        modelSettings: {
          plates: [
            { platerId: '1', modelInstances: [] },
            {
              platerId: '2',
              modelInstances: [{ objectId: 'r', instanceId: '1' }],
            },
          ],
        },
        items: [item('r', at(0)), item('r', at(0)), item('r', at(250))],
        objects: new Map([['r', [cube]]]),
      }),
    )
    expect(result).toEqual({
      ok: true,
      plateCount: 2,
      items: [
        { index: 0, objectId: 'r', instance: 0, plate: 1, source: 'bounds' },
        {
          index: 1,
          objectId: 'r',
          instance: 1,
          plate: 2,
          source: 'model_settings',
        },
        { index: 2, objectId: 'r', instance: 2, plate: 2, source: 'bounds' },
      ],
    })
  })

  it('returns the first touched plate when a box spans two plates', () => {
    const wide: PartBoundsSnapshot = { ...cube, bbox: [190, 0, 0, 250, 10, 10] }
    const result = resolvePlateOwnership(
      base({ items: [item('w')], objects: new Map([['w', [wide]]]) }),
    )
    expect(result.ok && result.items[0]?.plate).toBe(1)
  })

  it('composes item and part matrices and uses the grid rows', () => {
    const shifted: PartBoundsSnapshot = {
      subtype: 'normal_part',
      matrix: at(5),
      bbox: [0, 0, 0, 1, 1, 1],
    }
    const four = {
      plates: ['1', '2', '3', '4'].map((platerId) => ({
        platerId,
        modelInstances: [],
      })),
    }
    const result = resolvePlateOwnership(
      base({
        modelSettings: four,
        items: [item('p', at(240)), item('q', at(240, -235))],
        objects: new Map([
          ['p', [shifted]],
          ['q', [shifted]],
        ]),
      }),
    )
    expect(result).toEqual({
      ok: true,
      plateCount: 4,
      items: [
        { index: 0, objectId: 'p', instance: 0, plate: 2, source: 'bounds' },
        { index: 1, objectId: 'q', instance: 0, plate: 4, source: 'bounds' },
      ],
    })
  })

  it('uses the preset printable area only when the project lacks the key', () => {
    const input = base({
      projectPrintableArea: undefined,
      fallbackPrintableArea: ['0x0', '200x0', '200x200', '0x200'],
      items: [item('f', at(250))],
      objects: new Map([['f', [cube]]]),
    })
    expect(resolvePlateOwnership(input).ok).toBe(true)
    expect(
      resolvePlateOwnership({ ...input, projectPrintableArea: null }),
    ).toMatchObject({
      ok: false,
      code: 'no_bed',
      itemIndex: 0,
    })
  })
})

describe('resolvePlateOwnership: refusals', () => {
  it('refuses an instance listed on two plates', () => {
    expect(
      resolvePlateOwnership(
        base({
          modelSettings: {
            plates: [
              {
                platerId: '1',
                modelInstances: [{ objectId: '4', instanceId: '0' }],
              },
              { platerId: '2', modelInstances: [{ objectId: '4' }] },
            ],
          },
        }),
      ),
    ).toEqual({
      ok: false,
      code: 'ambiguous_instance',
      message: 'A mesma instância está atribuída a mais de uma placa.',
      plate: 2,
      objectId: '4',
      instance: 0,
    })
  })

  it('refuses repeated, non-digit or zero plater ids', () => {
    const plates = (ids: string[]) => ({
      plates: ids.map((platerId) => ({ platerId, modelInstances: [] })),
    })
    expect(
      resolvePlateOwnership(base({ modelSettings: plates(['1', '1']) })),
    ).toMatchObject({
      ok: false,
      code: 'ambiguous_plate',
      plate: 1,
    })
    expect(
      resolvePlateOwnership(base({ modelSettings: plates(['1', 'a']) })),
    ).toMatchObject({
      ok: false,
      code: 'malformed_plate',
      plate: 2,
    })
    expect(
      resolvePlateOwnership(base({ modelSettings: plates(['0']) })),
    ).toMatchObject({
      ok: false,
      code: 'malformed_plate',
    })
    expect(
      resolvePlateOwnership(base({ modelSettings: plates([' 2']) })),
    ).toMatchObject({
      ok: false,
      code: 'malformed_plate',
    })
  })

  it('refuses model instances without object id or with non-digit instance id', () => {
    const one = (mi: { objectId?: string; instanceId?: string }) => ({
      plates: [{ platerId: '1', modelInstances: [mi] }],
    })
    expect(
      resolvePlateOwnership(base({ modelSettings: one({ instanceId: '0' }) })),
    ).toMatchObject({ ok: false, code: 'malformed_instance', plate: 1 })
    expect(
      resolvePlateOwnership(
        base({ modelSettings: one({ objectId: '1', instanceId: '-1' }) }),
      ),
    ).toMatchObject({ ok: false, code: 'malformed_instance' })
  })

  it('refuses unlisted items it cannot place', () => {
    const negative: PartBoundsSnapshot = { ...cube, subtype: 'negative_part' }
    const empty: PartBoundsSnapshot = { ...cube, bbox: [] }
    const cases: [PlateOwnershipInput, object][] = [
      [
        base({ projectPrintableArea: undefined, items: [item('a')] }),
        { code: 'no_bed' },
      ],
      [base({ items: [item('a')] }), { code: 'unknown_object', objectId: 'a' }],
      [
        base({
          items: [item('a', at(1000))],
          objects: new Map([['a', [cube]]]),
        }),
        { code: 'unassigned', itemIndex: 0, objectId: 'a', instance: 0 },
      ],
      [
        base({
          items: [item('a')],
          objects: new Map([['a', [negative, empty]]]),
        }),
        { code: 'unassigned' },
      ],
    ]
    for (const [input, expected] of cases)
      expect(resolvePlateOwnership(input)).toMatchObject({
        ok: false,
        ...expected,
      })
    expect(resolvePlateOwnership(cases[0]![0])).toMatchObject({
      message:
        'A área de impressão é desconhecida; não é possível distinguir as placas.',
    })
  })

  it('refuses malformed items and geometry', () => {
    expect(resolvePlateOwnership(base({ items: [item('')] }))).toMatchObject({
      ok: false,
      code: 'malformed_item',
      itemIndex: 0,
    })
    expect(
      resolvePlateOwnership(
        base({
          items: [
            { objectId: 'a', transform: [1, 0, 0] as unknown as Matrix4 },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, code: 'malformed_item' })
    expect(
      resolvePlateOwnership(
        base({
          objects: new Map([
            [
              'a',
              [
                {
                  ...cube,
                  bbox: [0, 0, 0] as unknown as PartBoundsSnapshot['bbox'],
                },
              ],
            ],
          ]),
        }),
      ),
    ).toMatchObject({ ok: false, code: 'malformed_geometry', objectId: 'a' })
    expect(
      resolvePlateOwnership(
        base({
          objects: new Map([
            ['a', [{ ...cube, bbox: [0, 0, 0, Number.NaN, 1, 1] }]],
          ]),
        }),
      ),
    ).toMatchObject({ ok: false, code: 'malformed_geometry' })
  })

  it('refuses snapshots past the record limits instead of truncating', () => {
    expect(PLATE_OWNERSHIP_LIMITS).toEqual({
      plates: 36,
      modelInstances: 10_000,
      buildItems: 10_000,
      objects: 10_000,
      partsPerObject: 1_000,
      printableAreaPoints: 256,
    })
    const manyPlates = {
      plates: Array.from({ length: 37 }, () => ({ modelInstances: [] })),
    }
    expect(
      resolvePlateOwnership(base({ modelSettings: manyPlates })),
    ).toMatchObject({
      ok: false,
      code: 'limit_exceeded',
      limit: 'plates',
    })
    const manyInstances = {
      plates: [
        {
          modelInstances: Array.from({ length: 10_001 }, (_, i) => ({
            objectId: 'o',
            instanceId: String(i),
          })),
        },
      ],
    }
    expect(
      resolvePlateOwnership(base({ modelSettings: manyInstances })),
    ).toMatchObject({
      limit: 'modelInstances',
    })
    expect(
      resolvePlateOwnership(
        base({ items: Array.from({ length: 10_001 }, () => item('a')) }),
      ),
    ).toMatchObject({ limit: 'buildItems' })
    expect(
      resolvePlateOwnership(
        base({
          objects: new Map([['a', Array.from({ length: 1_001 }, () => cube)]]),
        }),
      ),
    ).toMatchObject({ limit: 'partsPerObject', objectId: 'a' })
  })
})
