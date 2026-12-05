// Pure placement stage bbox-quarter-v1 over a validated PlateModel.
//
// Every model below is an original literal built in-test; expected numbers are
// worked out by hand from the grid and transform rules in
// docs/roadmap/organizer-application-design.md, never recomputed through the
// module under test. No slicer, archive or hardware round trip is involved.

import { describe, expect, it } from 'vitest'
import type {
  Matrix4,
  PlateModel,
  PlateModelItem,
  RectMm,
} from '../../packages/shared/src/print-file/3mf-plate-model.ts'
import {
  planPlateArrangement,
  type PlateArrangementChoices,
  type PlateArrangementResult,
} from '../../packages/shared/src/print-file/plate-arrangement.ts'

const translate = (x: number, y: number, z: number): Matrix4 => [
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
  z,
  0,
  0,
  0,
  1,
]

function item(
  buildIndex: number,
  objectId: string,
  occurrence: number,
  bounds: RectMm,
  transform: Matrix4,
  printable = true,
): PlateModelItem {
  return {
    key: { buildIndex, objectId, occurrence, name: `obj-${objectId}` },
    printable,
    transform,
    worldBoundsMm: bounds,
    vertexCount: 8,
  }
}

function model(overrides: Partial<PlateModel>): PlateModel {
  return {
    profile: 'plate-model-v1',
    plate: 1,
    plateCount: 1,
    bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
    plateOriginMm: [0, 0],
    blockedMm: [],
    printSequence: 'by-layer',
    printSequenceSource: 'project',
    clearanceMm: 0,
    items: [],
    facts: {
      sliced: false,
      assemble: false,
      primeTower: 'disabled',
      buildItemCount: 1,
      otherPlateItemCount: 0,
      offPlateItemCount: 0,
      nonPrintableOnPlateCount: 0,
      entryNames: ['3D/3dmodel.model'],
    },
    ...overrides,
  }
}

/** Design fixture: four plates, plate 4 at (240, −216), one 30 × 10 part. */
function plate4(blockedMm: readonly RectMm[]): PlateModel {
  return model({
    plate: 4,
    plateCount: 4,
    bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 180 },
    plateOriginMm: [240, -216],
    blockedMm,
    items: [
      item(
        0,
        '1',
        0,
        { minX: 250, minY: -200, maxX: 280, maxY: -190 },
        translate(250, -200, 2),
      ),
    ],
  })
}

/** Fixed obstacle in plate frame: cells 25..30 × 0..5 refuse turn 0 at (0, 0). */
const OBSTACLE: RectMm = { minX: 25, minY: 0, maxX: 30, maxY: 5 }

function ok(result: PlateArrangementResult) {
  if (!result.ok) throw new Error(`refused: ${result.code}`)
  return result.plan
}

function refusal(result: PlateArrangementResult) {
  if (result.ok) throw new Error('expected a refusal')
  return result
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFreeze(inner)
    Object.freeze(value)
  }
  return value
}

describe('planPlateArrangement: design plate 4 fixture', () => {
  it('turns the part a quarter and seats it at spot (0, 0) past a fixed obstacle', () => {
    const plan = ok(
      planPlateArrangement(plate4([OBSTACLE]), {
        plate: 4,
        spacingMm: 6,
        quarterTurns: true,
      }),
    )
    expect(plan.algorithm).toBe('bbox-quarter-v1')
    expect(plan.plate).toBe(4)
    expect(plan.plateCount).toBe(4)
    expect(plan.plateOriginMm).toEqual([240, -216])
    expect(plan.gridResolutionMm).toBe(1)
    expect(plan.effectiveSpacingMm).toBe(6)
    expect(plan.spacingSource).toBe('requested')
    expect(plan.blockedMm).toEqual([OBSTACLE])
    expect(plan.items).toEqual([
      {
        key: { buildIndex: 0, objectId: '1', occurrence: 0, name: 'obj-1' },
        quarterTurns: 1,
        spotCell: [0, 0],
        beforeWorldMm: { minX: 250, minY: -200, maxX: 280, maxY: -190 },
        afterWorldMm: { minX: 246, minY: -210, maxX: 256, maxY: -180 },
        // 3MF text 0 1 0 -1 0 0 0 0 1 256 -210 2 in row-major form.
        transform: [0, -1, 0, 256, 1, 0, 0, -210, 0, 0, 1, 2, 0, 0, 0, 1],
      },
    ])
  })

  it('keeps turn 0 at spot (0, 0) without the obstacle', () => {
    const plan = ok(
      planPlateArrangement(plate4([]), {
        plate: 4,
        spacingMm: 6,
        quarterTurns: true,
      }),
    )
    expect(plan.items[0]?.quarterTurns).toBe(0)
    expect(plan.items[0]?.spotCell).toEqual([0, 0])
    expect(plan.items[0]?.afterWorldMm).toEqual({
      minX: 246,
      minY: -210,
      maxX: 276,
      maxY: -200,
    })
    expect(plan.items[0]?.transform).toEqual(translate(246, -210, 2))
  })

  it('slides right of the obstacle when quarter turns are off', () => {
    const plan = ok(
      planPlateArrangement(plate4([OBSTACLE]), {
        plate: 4,
        spacingMm: 6,
        quarterTurns: false,
      }),
    )
    expect(plan.items[0]?.quarterTurns).toBe(0)
    expect(plan.items[0]?.spotCell).toEqual([31, 0])
    expect(plan.items[0]?.afterWorldMm).toEqual({
      minX: 277,
      minY: -210,
      maxX: 307,
      maxY: -200,
    })
    expect(plan.items[0]?.transform).toEqual(translate(277, -210, 2))
  })
})

describe('planPlateArrangement: geometry', () => {
  it('honours a nonzero bed origin on plate 2 of 2 with zero spacing', () => {
    const plan = ok(
      planPlateArrangement(
        model({
          plate: 2,
          plateCount: 2,
          bedMm: { minX: 10, minY: -20, maxX: 110, maxY: 80 },
          plateOriginMm: [120, 0],
          items: [
            item(
              0,
              '5',
              0,
              { minX: 170, minY: 30, maxX: 180, maxY: 40 },
              translate(170, 30, 0),
            ),
          ],
        }),
        { plate: 2, spacingMm: 0, quarterTurns: false },
      ),
    )
    expect(plan.effectiveSpacingMm).toBe(0)
    expect(plan.items[0]?.spotCell).toEqual([0, 0])
    expect(plan.items[0]?.afterWorldMm).toEqual({
      minX: 130,
      minY: -20,
      maxX: 140,
      maxY: -10,
    })
    expect(plan.items[0]?.transform).toEqual(translate(130, -20, 0))
  })

  it('keeps repeated-object occurrences distinct, largest first, in build order', () => {
    const plan = ok(
      planPlateArrangement(
        model({
          items: [
            item(
              0,
              '3',
              0,
              { minX: 10, minY: 10, maxX: 20, maxY: 20 },
              translate(10, 10, 0),
            ),
            item(
              1,
              '7',
              0,
              { minX: 30, minY: 70, maxX: 50, maxY: 80 },
              translate(30, 70, 0),
            ),
            item(
              2,
              '3',
              1,
              { minX: 50, minY: 50, maxX: 60, maxY: 60 },
              translate(50, 50, 0),
            ),
          ],
        }),
        { plate: 1, spacingMm: 2, quarterTurns: false },
      ),
    )
    expect(plan.items.map((i) => i.key)).toEqual([
      { buildIndex: 0, objectId: '3', occurrence: 0, name: 'obj-3' },
      { buildIndex: 1, objectId: '7', occurrence: 0, name: 'obj-7' },
      { buildIndex: 2, objectId: '3', occurrence: 1, name: 'obj-3' },
    ])
    expect(plan.items.map((i) => i.spotCell)).toEqual([
      [22, 0],
      [0, 0],
      [34, 0],
    ])
    expect(plan.items.map((i) => i.afterWorldMm)).toEqual([
      { minX: 24, minY: 2, maxX: 34, maxY: 12 },
      { minX: 2, minY: 2, maxX: 22, maxY: 12 },
      { minX: 36, minY: 2, maxX: 46, maxY: 12 },
    ])
    expect(plan.items.map((i) => i.transform)).toEqual([
      translate(24, 2, 0),
      translate(2, 2, 0),
      translate(36, 2, 0),
    ])
  })

  it('uses the by-object clearance when it exceeds the requested spacing', () => {
    const base = {
      printSequence: 'by-object' as const,
      clearanceMm: 5,
      items: [
        item(
          0,
          '1',
          0,
          { minX: 40, minY: 40, maxX: 50, maxY: 50 },
          translate(40, 40, 0),
        ),
      ],
    }
    const byClearance = ok(
      planPlateArrangement(model(base), {
        plate: 1,
        spacingMm: 2,
        quarterTurns: false,
      }),
    )
    expect(byClearance.requestedSpacingMm).toBe(2)
    expect(byClearance.effectiveSpacingMm).toBe(5)
    expect(byClearance.spacingSource).toBe('by-object-clearance')
    expect(byClearance.items[0]?.afterWorldMm).toEqual({
      minX: 5,
      minY: 5,
      maxX: 15,
      maxY: 15,
    })
    const requested = ok(
      planPlateArrangement(model(base), {
        plate: 1,
        spacingMm: 8,
        quarterTurns: false,
      }),
    )
    expect(requested.effectiveSpacingMm).toBe(8)
    expect(requested.spacingSource).toBe('requested')
    expect(requested.items[0]?.transform).toEqual(translate(8, 8, 0))
  })
})

describe('planPlateArrangement: refusals', () => {
  const single = (overrides: Partial<PlateModel> = {}) =>
    model({
      items: [
        item(
          0,
          '1',
          0,
          { minX: 40, minY: 40, maxX: 50, maxY: 50 },
          translate(40, 40, 0),
        ),
      ],
      ...overrides,
    })
  const choices: PlateArrangementChoices = {
    plate: 1,
    spacingMm: 2,
    quarterTurns: true,
  }

  it('refuses invalid choices', () => {
    const bad: unknown[] = [
      null,
      { ...choices, plate: 2 },
      { ...choices, spacingMm: -1 },
      { ...choices, spacingMm: Number.NaN },
      { ...choices, spacingMm: Number.POSITIVE_INFINITY },
      { ...choices, spacingMm: 20.5 },
      { ...choices, spacingMm: '6' },
      { ...choices, quarterTurns: 'yes' },
    ]
    for (const value of bad) {
      const result = refusal(
        planPlateArrangement(single(), value as PlateArrangementChoices),
      )
      expect(result.code).toBe('invalid-choices')
      expect(result.reason).toBe('As opções de organização são inválidas.')
    }
  })

  it('refuses invalid models', () => {
    const one = single().items[0] as PlateModelItem
    const bad: unknown[] = [
      null,
      { ...single(), profile: 'other' },
      single({ plateOriginMm: [1, 0] }),
      single({ bedMm: { minX: 0, minY: 0, maxX: 0, maxY: 100 } }),
      single({ blockedMm: [{ minX: 5, minY: 0, maxX: 4, maxY: 1 }] }),
      single({ blockedMm: [{ minX: 0, minY: 0, maxX: Number.NaN, maxY: 1 }] }),
      single({ items: [] }),
      single({ items: [one, one] }),
      single({
        items: [
          { ...one, worldBoundsMm: { minX: 95, minY: 0, maxX: 105, maxY: 5 } },
        ],
      }),
      single({
        items: [{ ...one, transform: [1, 0, 0] as unknown as Matrix4 }],
      }),
      single({ clearanceMm: 3 }),
    ]
    for (const value of bad) {
      expect(
        refusal(planPlateArrangement(value as PlateModel, choices)).code,
      ).toBe('invalid-model')
    }
  })

  it('refuses a non-printable item instead of dropping it', () => {
    const one = single().items[0] as PlateModelItem
    const result = refusal(
      planPlateArrangement(
        single({ items: [{ ...one, printable: false }] }),
        choices,
      ),
    )
    expect(result.code).toBe('unsupported-item')
  })

  it('refuses unknown and oversized clearance', () => {
    for (const clearanceMm of [Number.NaN, -1]) {
      expect(
        refusal(
          planPlateArrangement(
            single({ printSequence: 'by-object', clearanceMm }),
            choices,
          ),
        ).code,
      ).toBe('unknown-clearance')
    }
    expect(
      refusal(
        planPlateArrangement(
          single({ printSequence: 'by-object', clearanceMm: 50 }),
          choices,
        ),
      ).code,
    ).toBe('spacing-too-large')
    expect(
      refusal(
        planPlateArrangement(
          model({
            bedMm: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
            items: [
              item(
                0,
                '1',
                0,
                { minX: 0, minY: 0, maxX: 5, maxY: 5 },
                translate(0, 0, 0),
              ),
            ],
          }),
          { plate: 1, spacingMm: 20, quarterTurns: false },
        ),
      ).code,
    ).toBe('spacing-too-large')
  })

  it('refuses the whole plan when any part does not fit', () => {
    const result = refusal(
      planPlateArrangement(
        model({
          bedMm: { minX: 0, minY: 0, maxX: 50, maxY: 40 },
          items: [
            item(
              0,
              '1',
              0,
              { minX: 0, minY: 0, maxX: 20, maxY: 20 },
              translate(0, 0, 0),
            ),
            item(
              1,
              '1',
              1,
              { minX: 25, minY: 15, maxX: 45, maxY: 35 },
              translate(25, 15, 0),
            ),
          ],
        }),
        { plate: 1, spacingMm: 5, quarterTurns: true },
      ),
    )
    expect(result).toEqual({
      ok: false,
      code: 'does-not-fit',
      reason: 'Nem todos os objetos cabem na placa com essas opções.',
    })
  })

  it('refuses a plan that moves nothing', () => {
    expect(
      refusal(
        planPlateArrangement(
          model({
            items: [
              item(
                0,
                '1',
                0,
                { minX: 0, minY: 0, maxX: 10, maxY: 10 },
                translate(0, 0, 0),
              ),
            ],
          }),
          { plate: 1, spacingMm: 0, quarterTurns: false },
        ),
      ).code,
    ).toBe('no-change')
  })

  it('refuses when the search budget is exhausted or options are invalid', () => {
    const fixture = plate4([OBSTACLE])
    const four = { plate: 4, spacingMm: 6, quarterTurns: true }
    expect(
      refusal(planPlateArrangement(fixture, four, { maxSearchSteps: 1 })).code,
    ).toBe('search-exhausted')
    expect(
      ok(planPlateArrangement(fixture, four, { maxSearchSteps: 2 })).items[0]
        ?.quarterTurns,
    ).toBe(1)
    for (const maxSearchSteps of [0, 1.5, 16_777_217]) {
      expect(
        refusal(planPlateArrangement(fixture, four, { maxSearchSteps })).code,
      ).toBe('invalid-options')
    }
  })

  it('refuses when cancelled before or during the search', () => {
    const controller = new AbortController()
    controller.abort()
    expect(
      refusal(
        planPlateArrangement(single(), choices, { signal: controller.signal }),
      ).code,
    ).toBe('cancelled')

    // 400 × 400 bed, rows 0..199 blocked: the scan passes 65,536 candidates
    // before the part fits, so the periodic check observes the abort.
    const late = new AbortController()
    let reads = 0
    Object.defineProperty(late.signal, 'aborted', { get: () => ++reads > 3 })
    const result = planPlateArrangement(
      model({
        bedMm: { minX: 0, minY: 0, maxX: 400, maxY: 400 },
        blockedMm: [{ minX: 0, minY: 0, maxX: 399, maxY: 199 }],
        items: [
          item(
            0,
            '1',
            0,
            { minX: 300, minY: 300, maxX: 310, maxY: 310 },
            translate(300, 300, 0),
          ),
        ],
      }),
      { plate: 1, spacingMm: 0, quarterTurns: false },
      { signal: late.signal },
    )
    expect(refusal(result).code).toBe('cancelled')
    expect(reads).toBe(4)
  })
})

describe('planPlateArrangement: determinism and inputs', () => {
  it('returns the same plan on repeat and leaves frozen inputs unchanged', () => {
    const input = deepFreeze(plate4([OBSTACLE]))
    const choices = deepFreeze({ plate: 4, spacingMm: 6, quarterTurns: true })
    const snapshot = structuredClone(input)
    const first = ok(planPlateArrangement(input, choices))
    const second = ok(
      planPlateArrangement(structuredClone(input), { ...choices }),
    )
    expect(second).toEqual(first)
    expect(input).toEqual(snapshot)
    expect(choices).toEqual({ plate: 4, spacingMm: 6, quarterTurns: true })
    expect(Object.isFrozen(first.items[0])).toBe(true)
  })
})
