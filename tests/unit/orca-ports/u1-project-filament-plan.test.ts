import { describe, expect, it } from 'vitest'
import { planProjectFilaments } from '../../../packages/shared/src/orca-u1/u1-project-filament-plan'

describe('project filament planning', () => {
  const printer = [
    { type: 'PLA', preset: 'Matched PLA', colour: 'ff0000ff' },
    { loaded: false, type: 'PETG' },
    { type: 'PETG', preset: 'Missing', colour: '#00ff00' },
  ]
  const project = [{ preset: 'Matched PLA', colour: '#FF0000' }]
  it('keeps tool positions for U1 and compacts Kobra slots', () => {
    expect(
      planProjectFilaments({
        printer,
        project,
        available: ['Matched PLA', 'Generic PETG @System'],
        keepPositions: true,
      }),
    ).toEqual({
      kind: 'planned',
      count: 1,
      add: 2,
      steps: [
        {
          slot: 1,
          type: 'PLA',
          current: 'Matched PLA',
          preset: null,
          colour: null,
        },
        {
          slot: 3,
          type: 'PETG',
          current: '',
          preset: 'Generic PETG @System',
          colour: '#00FF00',
        },
      ],
    })
    expect(
      planProjectFilaments({
        printer,
        project,
        available: ['Matched PLA', 'Generic PETG @System'],
      }),
    ).toEqual({
      kind: 'planned',
      count: 1,
      add: 1,
      steps: [
        {
          slot: 1,
          type: 'PLA',
          current: 'Matched PLA',
          preset: null,
          colour: null,
        },
        {
          slot: 2,
          type: 'PETG',
          current: '',
          preset: 'Generic PETG @System',
          colour: '#00FF00',
        },
      ],
    })
  })
  it('keeps unmatched and malformed colours unchanged, preserving extra project slots', () => {
    expect(
      planProjectFilaments({
        printer: [{ type: 'unknown', colour: 'nope' }, {}],
        project: [{ preset: 'Old', colour: '#123456' }, {}, {}],
        available: [],
      }),
    ).toEqual({
      kind: 'planned',
      count: 3,
      add: 0,
      steps: [
        {
          slot: 1,
          type: 'unknown',
          current: 'Old',
          preset: null,
          colour: null,
        },
        { slot: 2, type: '', current: '', preset: null, colour: null },
      ],
    })
    expect(
      planProjectFilaments({ printer: [{ type: 'PLA-CF' }], project: [] }),
    ).toEqual({
      kind: 'planned',
      count: 0,
      add: 1,
      steps: [
        {
          slot: 1,
          type: 'PLA-CF',
          current: '',
          preset: 'Generic PLA-CF',
          colour: null,
        },
      ],
    })
  })
  it('selects exact generic before the first qualified generic and ignores empty positions', () => {
    expect(
      planProjectFilaments({
        printer: [
          { loaded: false },
          { type: 'high speed PLA-CF', colour: '12345678' },
          { type: 'PETG', preset: 'Chosen' },
        ],
        project: [{ preset: 'Generic PLA-CF', colour: '#123456' }],
        available: [
          'Generic PLA-CF @A',
          'Generic PLA-CF',
          'Generic PETG @A',
          'Generic PETG @B',
        ],
      }),
    ).toEqual({
      kind: 'planned',
      count: 1,
      add: 1,
      steps: [
        {
          slot: 1,
          type: 'high speed PLA-CF',
          current: 'Generic PLA-CF',
          preset: null,
          colour: null,
        },
        {
          slot: 2,
          type: 'PETG',
          current: '',
          preset: 'Generic PETG @A',
          colour: null,
        },
      ],
    })
    expect(
      planProjectFilaments({
        printer: [{ loaded: false }],
        project: [{}],
        keepPositions: true,
      }),
    ).toEqual({
      kind: 'planned',
      count: 1,
      add: 0,
      steps: [],
    })
  })
  it('refuses invalid and oversized inputs', () => {
    expect(
      planProjectFilaments({
        printer: [{ loaded: 'yes' }],
        project: [],
      } as never),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      planProjectFilaments({
        printer: Array.from({ length: 257 }, () => ({})),
        project: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'too-many-items' })
    expect(
      planProjectFilaments({
        printer: [{ type: 'a'.repeat(1025) }],
        project: [],
      }),
    ).toEqual({ kind: 'refused', reason: 'input-too-large' })
  })
})
