// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import { u1TopView } from '../../../packages/shared/src/orca-u1/u1-top-view'

describe('U1 top view', () => {
  it('matches the pinned raster for one extrusion', () => {
    expect(
      u1TopView(['G1 X0 Y0 E0', ';LAYER_CHANGE', 'G1 X2 Y0 E1'], 4),
    ).toEqual({
      kind: 'preview',
      preview: { w: 4, h: 2, bounds: [-1, -1, 3, 1], runs: 'CAD/AQ==' },
    })
  })
  it('paints later tools above earlier layers while preserving the tool mask', () => {
    expect(
      u1TopView(
        [
          'G1 X0 Y0 E0',
          ';LAYER_CHANGE',
          'G1 X2 Y0 E1',
          'T1',
          ';LAYER_CHANGE',
          'G1 X2 Y2 E2',
        ],
        4,
      ),
    ).toEqual({
      kind: 'preview',
      preview: {
        w: 4,
        h: 4,
        bounds: [-1, -1, 3, 3],
        runs: 'AgABAQIB/wMCAAEBAgH/AwL/AAACAf8CAv8AAAIB/wI=',
      },
    })
  })
  it('excludes skirt geometry but keeps its head position', () => {
    expect(
      u1TopView(
        [
          'G1 X0 Y0 E0',
          ';LAYER_CHANGE',
          ';TYPE:Skirt',
          'G1 X2 Y0 E1',
          ';TYPE:External perimeter',
          'G1 X2 Y2 E2',
        ],
        4,
      ),
    ).toEqual({
      kind: 'preview',
      preview: { w: 2, h: 4, bounds: [1, -1, 3, 3], runs: 'CAD/AQ==' },
    })
  })
  it('tracks relative extrusion when the previous position has no E value', () => {
    expect(
      u1TopView(
        ['G1 X0 Y0', 'M83', ';CHANGE_LAYER', 'G1 X2 E.5', 'G1 Y2 E.5'],
        4,
      ),
    ).toEqual({
      kind: 'preview',
      preview: {
        w: 4,
        h: 4,
        bounds: [-1, -1, 3, 3],
        runs: 'CAD/AQL/AAACAP8BAv8AAAIA/wE=',
      },
    })
  })
  it('distinguishes empty input and malformed or excessive input', () => {
    expect(u1TopView([';LAYER_CHANGE', 'G1 X1 Y2'])).toEqual({ kind: 'empty' })
    expect(u1TopView([';LAYER_CHANGE'], 0)).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(u1TopView(['T256', ';LAYER_CHANGE'])).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(u1TopView(['X'.repeat(4097)])).toEqual({
      kind: 'refused',
      reason: 'limit-exceeded',
    })
  })
})
