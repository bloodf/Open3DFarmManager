// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  MAX_LAYERS,
  MAX_POSITIONS_PER_PART,
  MAX_REMOVED_PART_IDS,
  selectKeptPauses,
  type KeptPausePlan,
  type LayerSettingsSnapshot,
  type PartSnapshot,
  type SettingValue,
} from '../../../packages/shared/src/orca-embedder/embedder-kept-pause-selection'

/**
 * Expected heights come from the upstream definitions, evaluated in Python with
 * bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee `pocket.Grid.snap_up`, `session.READ_SLACK` and
 * `round()`: an 8.6 mm cavity top read back as float32 pauses at 8.8 mm, a 4.4 mm one at 4.6 mm, a 2.2 mm one
 * at 2.4 mm, a 2.8 mm one at 3.0 mm (3.28 mm on a 0.28 mm grid), a 1.2 mm one at 1.4 mm, a 3.4 mm one at
 * 3.6 mm, a 5.6 mm one at 5.8 mm, a 0.1 mm one at 0.4 mm and a cavity top at or below the bed at 0.2 mm.
 */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** An Embedder negative part whose cavity top is the float32 reading of `maxZ`. */
const embedded = (id: string, label: string, maxZ: number): PartSnapshot => ({
  id,
  name: `Embedder ${label} (embedded)`,
  subtype: 'negative_part',
  positions: [0, 0, 0, 1, 1, maxZ],
})

const keptPocket = (label: string, pauseZ: number) => ({
  insert: {
    id: 'kept',
    label,
    kind: 'magnet',
    shape: 'disc',
    l: 0,
    w: 0,
    t: 0,
    builtin: false,
  },
  mode: 'embedded',
  face: '',
  shape: '',
  size: [0, 0, 0],
  transform: IDENTITY,
  floor: null,
  top: null,
  pauseZ,
  cover: null,
  warnings: [],
  turned: false,
  polarity: null,
})

const selectionOf = (plan: KeptPausePlan) => {
  const result = selectKeptPauses(plan)
  if (!result.ok) throw new Error(`refused: ${result.code} ${result.detail}`)
  return result
}

function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null) return
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
}

const base: KeptPausePlan = {
  plate: 1,
  settings: { layerHeight: 0.2, firstLayerHeight: 0.2 },
  layers: [],
  entries: [],
  removedPartIds: [],
}

const withPart = (part: unknown): unknown => ({
  ...base,
  entries: [{ objectId: '1', instance: 0, layerHeight: null, parts: [part] }],
})

describe('embedder kept pause selection', () => {
  it('selects the user layers and the pauses the plan keeps', () => {
    expect(
      selectKeptPauses({
        plate: 1,
        settings: { layerHeight: 0.2, firstLayerHeight: 0.2 },
        layers: [
          { plate: 1, topZ: 2.2, extra: 'Embedder: insert 1 x 6x2 magnet' },
          { plate: 1, topZ: 4.4, extra: 'M104 S200' },
          { plate: 2, topZ: 6.6, extra: 'M104 S200' },
          { plate: 1, topZ: 8.8, extra: '' },
        ],
        entries: [
          {
            objectId: '1',
            instance: 0,
            layerHeight: null,
            parts: [
              embedded('10', '6x2 magnet', 8.600000381469727),
              {
                id: '11',
                name: 'Embedder 6x2 magnet (open)',
                subtype: 'negative_part',
                positions: [0, 0, 0, 1, 1, 8.600000381469727],
              },
              {
                id: '12',
                name: 'Body',
                subtype: 'negative_part',
                positions: [0, 0, 0, 1, 1, 8.600000381469727],
              },
              {
                id: '13',
                name: 'Embedder 6x2 magnet (embedded)',
                subtype: 'normal_part',
                positions: [0, 0, 0, 1, 1, 8.600000381469727],
              },
              {
                id: '14',
                name: 'Embedder 6x2 magnet (embedded)',
                subtype: 'negative_part',
                positions: [],
              },
            ],
          },
          {
            objectId: '1',
            instance: 1,
            layerHeight: null,
            parts: [embedded('15', '6x2 magnet', 8.600000381469727)],
          },
          {
            objectId: '2',
            instance: 0,
            layerHeight: null,
            parts: [
              embedded('20', '10x3 magnet', 4.400000095367432),
              embedded('30', '6x2 magnet', 2.200000047683716),
            ],
          },
        ],
        removedPartIds: ['30'],
      }),
    ).toEqual({
      ok: true,
      retainedLayers: [
        { topZ: 4.4, ownership: 'foreign' },
        { topZ: 8.8, ownership: 'foreign' },
      ],
      keptPauses: [
        {
          objectId: '1',
          partId: '10',
          copies: 2,
          pocket: keptPocket('6x2 magnet', 8.8),
        },
        {
          objectId: '2',
          partId: '20',
          copies: 1,
          pocket: keptPocket('10x3 magnet', 4.6),
        },
      ],
    })
  })

  it('drops only the parts the plan removes', () => {
    const plan = (removedPartIds: readonly string[]): KeptPausePlan => ({
      plate: 1,
      settings: { layerHeight: 0.2, firstLayerHeight: 0.2 },
      layers: [],
      entries: [
        {
          objectId: '1',
          instance: 0,
          layerHeight: null,
          parts: [
            embedded('10', '6x2 magnet', 8.600000381469727),
            embedded('30', '6x2 magnet', 2.200000047683716),
          ],
        },
      ],
      removedPartIds,
    })
    const kept = (removedPartIds: readonly string[]) =>
      selectionOf(plan(removedPartIds)).keptPauses.map((record) => [
        record.partId,
        record.pocket.pauseZ,
      ])
    expect(kept([])).toEqual([
      ['10', 8.8],
      ['30', 2.4],
    ])
    expect(kept(['30'])).toEqual([['10', 8.8]])
    expect(kept(['10', '30'])).toEqual([])
  })

  it('keeps source order for the layers and for the retained pauses', () => {
    const selection = selectionOf({
      plate: 1,
      settings: { layerHeight: 0.2, firstLayerHeight: 0.2 },
      layers: [
        { plate: 1, topZ: 9.9, extra: 'M104 S200' },
        { plate: 1, topZ: 1.1, extra: 'Embedder: insert 1 x 6x2 magnet' },
        { plate: 1, topZ: 5.5, extra: 'M104 S200' },
        { plate: 1, topZ: 3.3, extra: 'M104 S200' },
      ],
      entries: [
        {
          objectId: 'a',
          instance: 0,
          layerHeight: null,
          parts: [
            embedded('1', 'first', 1.2000000476837158),
            embedded('2', 'second', 3.4000000953674316),
          ],
        },
        {
          objectId: 'b',
          instance: 0,
          layerHeight: null,
          parts: [embedded('3', 'third', 5.599999904632568)],
        },
      ],
      removedPartIds: [],
    })
    expect(selection.retainedLayers).toEqual([
      { topZ: 9.9, ownership: 'foreign' },
      { topZ: 5.5, ownership: 'foreign' },
      { topZ: 3.3, ownership: 'foreign' },
    ])
    expect(
      selection.keptPauses.map((record) => [
        record.partId,
        record.pocket.insert.label,
        record.pocket.pauseZ,
      ]),
    ).toEqual([
      ['1', 'first', 1.4],
      ['2', 'second', 3.6],
      ['3', 'third', 5.8],
    ])
  })

  it('keeps a layer whose ownership metadata is unknown and marks it', () => {
    expect(
      selectionOf({
        ...base,
        layers: [
          { plate: 1, topZ: 3.3, extra: null },
          { plate: 1, topZ: 4.4, extra: 'M104 S200' },
        ],
      }).retainedLayers,
    ).toEqual([
      { topZ: 3.3, ownership: 'unknown' },
      { topZ: 4.4, ownership: 'foreign' },
    ])
  })

  it('builds the grid from the object layer height, else from the project', () => {
    const plan = (layerHeight: SettingValue): KeptPausePlan => ({
      ...base,
      entries: [
        {
          objectId: '1',
          instance: 0,
          layerHeight,
          parts: [embedded('10', '6x2 magnet', 2.799999952316284)],
        },
      ],
    })
    const pauseZ = (layerHeight: SettingValue) =>
      selectionOf(plan(layerHeight)).keptPauses.map(
        (record) => record.pocket.pauseZ,
      )
    expect(pauseZ('0.28')).toEqual([3.28])
    expect(pauseZ(0.28)).toEqual([3.28])
    expect(pauseZ('0')).toEqual([3.0])
    expect(pauseZ(null)).toEqual([3.0])
    expect(pauseZ('2,8 mm')).toEqual([3.0])
    // Python's float() would read 10.0 here; this port reads digit groups as unreadable and keeps 0.2 mm.
    expect(pauseZ('1_0')).toEqual([3.0])
  })

  it('skips the pockets of an entry whose layer grid is unknown', () => {
    const plan = (settings: LayerSettingsSnapshot): KeptPausePlan => ({
      ...base,
      settings,
      entries: [
        {
          objectId: '1',
          instance: 0,
          layerHeight: null,
          parts: [embedded('10', '6x2 magnet', 8.600000381469727)],
        },
      ],
    })
    expect(
      selectionOf(plan({ layerHeight: 0.2, firstLayerHeight: 0.2 })).keptPauses,
    ).toEqual([
      {
        objectId: '1',
        partId: '10',
        copies: 1,
        pocket: keptPocket('6x2 magnet', 8.8),
      },
    ])
    const kept = (settings: LayerSettingsSnapshot) =>
      selectionOf(plan(settings)).keptPauses
    expect(kept({ layerHeight: null, firstLayerHeight: null })).toEqual([])
    expect(kept({ layerHeight: 0, firstLayerHeight: 0 })).toEqual([])
    expect(kept({ layerHeight: 0.2, firstLayerHeight: -0.2 })).toEqual([])
    expect(kept({ layerHeight: '0.2 mm', firstLayerHeight: 0.2 })).toEqual([])
  })

  it('builds each retained pocket with the identity placement upstream uses', () => {
    const selection = selectionOf({
      ...base,
      entries: [
        {
          objectId: '1',
          instance: 0,
          layerHeight: null,
          parts: [
            embedded('10', '6x2 magnet', 8.600000381469727),
            embedded('11', '10x3 magnet', 4.400000095367432),
          ],
        },
      ],
    })
    expect(selection.keptPauses.map((record) => record.pocket)).toEqual([
      keptPocket('6x2 magnet', 8.8),
      keptPocket('10x3 magnet', 4.6),
    ])
    const [first, second] = selection.keptPauses
    expect(first?.pocket.transform).not.toBe(second?.pocket.transform)
  })

  it('pauses one layer above a cavity top that sits at or below the bed', () => {
    const pauseZ = (maxZ: number) =>
      selectionOf({
        ...base,
        entries: [
          {
            objectId: '1',
            instance: 0,
            layerHeight: null,
            parts: [embedded('10', '6x2 magnet', maxZ)],
          },
        ],
      }).keptPauses.map((record) => record.pocket.pauseZ)
    expect(pauseZ(0.1)).toEqual([0.4])
    expect(pauseZ(0)).toEqual([0.2])
    expect(pauseZ(-3)).toEqual([0.2])
  })

  it('leaves the caller snapshots untouched', () => {
    const plan: KeptPausePlan = {
      plate: 2,
      settings: { layerHeight: 0.2, firstLayerHeight: 0.2 },
      layers: [
        { plate: 2, topZ: 1.1, extra: null },
        { plate: 1, topZ: 2.2, extra: 'M104 S200' },
      ],
      entries: [
        {
          objectId: '9',
          instance: 0,
          layerHeight: null,
          parts: [
            embedded('10', '6x2 magnet', 1.2000000476837158),
            embedded('11', '6x2 magnet', 3.4000000953674316),
          ],
        },
        { objectId: '9', instance: 1, layerHeight: null, parts: [] },
      ],
      removedPartIds: ['11'],
    }
    deepFreeze(plan)
    expect(selectKeptPauses(plan)).toEqual({
      ok: true,
      retainedLayers: [{ topZ: 1.1, ownership: 'unknown' }],
      keptPauses: [
        {
          objectId: '9',
          partId: '10',
          copies: 2,
          pocket: keptPocket('6x2 magnet', 1.4),
        },
      ],
    })
  })

  it('answers a refusal in Brazilian Portuguese', () => {
    expect(selectKeptPauses({ ...base, plate: 1.5 })).toEqual({
      ok: false,
      code: 'bad_request',
      detail: 'O número da placa é inválido.',
    })
  })

  const malformed: readonly (readonly [string, unknown])[] = [
    ['a plan that is not an object', null],
    ['a plate number that is not a whole number', { ...base, plate: 1.5 }],
    [
      'a layer height that is not finite',
      { ...base, layers: [{ plate: 1, topZ: Number.NaN, extra: '' }] },
    ],
    [
      'a layer plate that is not a whole number',
      { ...base, layers: [{ plate: 1.5, topZ: 1, extra: '' }] },
    ],
    [
      'pause metadata that is not text',
      { ...base, layers: [{ plate: 1, topZ: 1, extra: 7 }] },
    ],
    [
      'an object without an id',
      {
        ...base,
        entries: [{ objectId: 1, instance: 0, layerHeight: null, parts: [] }],
      },
    ],
    [
      'a negative instance number',
      {
        ...base,
        entries: [
          { objectId: '1', instance: -1, layerHeight: null, parts: [] },
        ],
      },
    ],
    [
      'an object layer height that is not a setting value',
      {
        ...base,
        entries: [{ objectId: '1', instance: 0, layerHeight: true, parts: [] }],
      },
    ],
    [
      'part metadata that is unknown',
      withPart({
        id: '10',
        name: null,
        subtype: 'negative_part',
        positions: [],
      }),
    ],
    ['a removal entry that is not an id', { ...base, removedPartIds: [7] }],
    [
      'positions that are not a list',
      withPart({
        id: '10',
        name: 'Embedder 6x2 magnet (embedded)',
        subtype: 'negative_part',
        positions: 'none',
      }),
    ],
    [
      'positions that are not whole triples',
      withPart({
        id: '10',
        name: 'Embedder 6x2 magnet (embedded)',
        subtype: 'negative_part',
        positions: [0, 0, 0, 1],
      }),
    ],
    [
      'a coordinate that is not finite',
      withPart({
        id: '10',
        name: 'Embedder 6x2 magnet (embedded)',
        subtype: 'negative_part',
        positions: [0, 0, Number.NaN],
      }),
    ],
  ]

  // The snapshot arrives from outside the type system, so these cases cross the boundary on purpose.
  for (const [name, plan] of malformed) {
    it(`refuses ${name}`, () => {
      expect(selectKeptPauses(plan as KeptPausePlan)).toEqual({
        ok: false,
        code: 'bad_request',
        detail: expect.any(String),
      })
    })
  }

  it('refuses a snapshot beyond a bound', () => {
    const layer = { plate: 1, topZ: 1, extra: '' }
    expect(
      selectKeptPauses({
        ...base,
        layers: new Array(MAX_LAYERS + 1).fill(layer),
      }),
    ).toEqual({
      ok: false,
      code: 'too_large',
      detail: expect.any(String),
    })
    expect(
      selectKeptPauses({
        ...base,
        removedPartIds: new Array(MAX_REMOVED_PART_IDS + 1).fill('1'),
      }),
    ).toEqual({
      ok: false,
      code: 'too_large',
      detail: expect.any(String),
    })
    expect(
      selectKeptPauses(
        withPart({
          id: '10',
          name: 'Embedder 6x2 magnet (embedded)',
          subtype: 'negative_part',
          positions: new Array<number>(MAX_POSITIONS_PER_PART + 3).fill(0),
        }) as KeptPausePlan,
      ),
    ).toEqual({
      ok: false,
      code: 'too_large',
      detail: expect.any(String),
    })
  })

  it('refuses when the retained candidates read more coordinates than the pass allows', () => {
    const part = (id: string) => ({
      id,
      name: 'Embedder 6x2 magnet (embedded)',
      subtype: 'negative_part',
      positions: new Array<number>(2_000_001).fill(0),
    })
    const plan = (ids: readonly string[]): KeptPausePlan => ({
      ...base,
      entries: [
        {
          objectId: '1',
          instance: 0,
          layerHeight: null,
          parts: ids.map(part),
        },
      ],
    })
    expect(
      selectionOf(plan(['10', '11'])).keptPauses.map(
        (record) => record.pocket.pauseZ,
      ),
    ).toEqual([0.2, 0.2])
    expect(selectKeptPauses(plan(['10', '11', '12']))).toEqual({
      ok: false,
      code: 'too_large',
      detail: expect.any(String),
    })
  })
})
