import { describe, expect, it } from 'vitest'
import {
  planInsertion,
  type Input,
} from '../../../apps/farm/app/utils/insertion-planner/plan'

const base: Input = {
  insert: 'disc',
  shape: 'hexagon',
  face: 'top',
  length: 10,
  width: 10,
  thickness: 2,
  xyClearance: 0.2,
  zClearance: 0.2,
  faceZ: 10,
  cover: 1,
  firstLayer: 0.2,
  layerHeight: 0.2,
}

describe('insertion planner source parity', () => {
  it('snaps a top cavity and pause to the source layer grid', () => {
    expect(planInsertion(base)).toMatchObject({
      x: 10.4,
      y: 10.4,
      floor: 6.8,
      top: 9,
      height: 2.2,
      cover: 1,
      pauseZ: 9.2,
      turned: false,
    })
  })
  it('matches the upstream 6 by 3 disc fixture', () => {
    expect(
      planInsertion({ ...base, length: 6, width: 6, thickness: 3, faceZ: 20 }),
    ).toMatchObject({ x: 6.4, floor: 15.8, top: 19, pauseZ: 19.2, cover: 1 })
  })
  it('uses block diagonal and bottom cover snapping', () => {
    expect(
      planInsertion({
        ...base,
        insert: 'block',
        shape: 'circle',
        length: 3,
        width: 4,
        face: 'bottom',
        faceZ: 0,
        cover: 0.3,
      }),
    ).toMatchObject({
      x: Math.hypot(3.4, 4.4),
      floor: 0.4,
      top: 2.6,
      pauseZ: 2.8,
      cover: 0.4,
    })
  })
  it('rejects invalid dimensions and a cavity without a floor', () => {
    expect(() => planInsertion({ ...base, length: Infinity })).toThrow()
    expect(() => planInsertion({ ...base, faceZ: 3, cover: 1 })).toThrow()
  })
})
