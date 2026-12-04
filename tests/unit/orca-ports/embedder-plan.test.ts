// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  Blocked,
  plan,
  snapDown,
  snapUp,
  top,
} from '../../../packages/shared/src/orca-embedder/embedder-plan'

const grid = { first: 0.2, height: 0.2 }
const insert = { shape: 'disc', l: 6, w: 6, t: 2 }
const context = { grid }
describe('upstream pocket planner', () => {
  it('snaps on the first layer grid including its epsilon boundaries', () => {
    expect([
      top(grid, 3),
      snapDown(grid, 0.199998),
      snapDown(grid, 0.5999999),
      snapUp(grid, 0),
      snapUp(grid, 0.2000001),
      snapUp(grid, 0.61),
    ]).toEqual([0.8, 0, 0.6, 0, 0.2, 0.8])
    expect(
      [1.2345645, 1.2345655, 2.6750005].map((first) =>
        top({ first, height: 1 }, 0),
      ),
    ).toEqual([1.234565, 1.234565, 2.675])
    expect(() => top({ first: 0, height: 0.2 }, 0)).toThrow(
      'layer heights must be positive',
    )
  })
  it('returns the source open and embedded top results', () => {
    expect(
      plan(
        { insert, mode: 'open', point: [1, 2, 10], normal: [0, 0, 1] },
        context,
      ),
    ).toEqual({
      insert,
      mode: 'open',
      face: 'top',
      shape: 'hexagon',
      size: [6.4, 6.4, 3.2],
      transform: [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 7.8, 0, 0, 0, 1],
      floor: null,
      top: null,
      pauseZ: null,
      cover: null,
      warnings: [],
      turned: false,
      polarity: null,
    })
    expect(
      plan(
        { insert, mode: 'embedded', point: [1, 2, 10], normal: [0, 0, 1] },
        context,
      ),
    ).toEqual({
      insert,
      mode: 'embedded',
      face: 'top',
      shape: 'hexagon',
      size: [6.4, 6.4, 2.2],
      transform: [1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 6.8, 0, 0, 0, 1],
      floor: 6.8,
      top: 9,
      pauseZ: 9.2,
      cover: 1,
      warnings: [],
      turned: false,
      polarity: null,
    })
  })
  it('places bottom and side cavities on the grid', () => {
    expect(
      plan(
        { insert, mode: 'embedded', point: [1, 2, 0], normal: [0, 0, -1] },
        context,
      ),
    ).toMatchObject({
      face: 'bottom',
      size: [6.4, 6.4, 2.2],
      floor: 1,
      top: 3.2,
      pauseZ: 3.4,
      cover: 1,
    })
    expect(
      plan(
        {
          insert,
          mode: 'embedded',
          point: [1, 2, 5],
          normal: [1, 0, 0],
          cover: 0.5,
          polarity: 'N',
        },
        context,
      ),
    ).toMatchObject({
      face: 'side',
      shape: 'slot',
      size: [6.4, 2.4, 6.2],
      floor: 1.8,
      top: 8,
      pauseZ: 8.2,
      cover: 0.5,
      warnings: ['thin_cover'],
      polarity: 'N',
    })
  })
  it('fits a block to each requested shape', () => {
    const block = { shape: 'block', l: 4, w: 2, t: 1 }
    const request = {
      insert: block,
      mode: 'open',
      point: [0, 0, 4] as const,
      normal: [0, 0, 1] as const,
    }
    expect(
      ['circle', 'hexagon', 'square', 'rectangle'].map((shape) => {
        const result = plan({ ...request, shape }, context)
        return [result.size, result.turned]
      }),
    ).toEqual([
      [[5.011985634456668, 5.011985634456668, 2.2], false],
      [[4.4, 4.4, 2.2], true],
      [[4.4, 4.4, 2.2], false],
      [[4.4, 2.4, 2.2], false],
    ])
  })
  it('preserves source errors and their precedence', () => {
    const request = {
      insert,
      mode: 'embedded',
      point: [0, 0, 1] as const,
      normal: [0, 0, 1] as const,
    }
    const code = (fn: () => unknown) => {
      try {
        fn()
        return null
      } catch (error) {
        return error instanceof Blocked ? error.code : 'other'
      }
    }
    expect([
      code(() => plan({ ...request, mode: 'bad' }, context)),
      code(() => plan(request, { grid, instancesRigid: false })),
      code(() => plan({ ...request, normal: [1, 0, 1] }, context)),
      code(() => plan(request, { grid, block: 'unsupported' })),
      code(() => plan(request, context)),
      code(() => plan({ ...request, mode: 'open', shape: 'bad' }, context)),
    ]).toEqual([
      'bad_mode',
      'instances_differ',
      'tilted_face',
      'unsupported',
      'below_bed',
      'bad_shape',
    ])
  })
})
