// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import { openEdgeCount } from '../../../packages/shared/src/orca-embedder/embedder-open-edge-count'

const tetra = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]
const closed = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]

describe('openEdgeCount', () => {
  it('counts open surfaces and preserves multiplicity and part boundaries', () => {
    expect(openEdgeCount([])).toEqual({ ok: true, count: 0 })
    expect(openEdgeCount([[0, tetra, [0, 1, 2]]])).toEqual({
      ok: true,
      count: 3,
    })
    expect(openEdgeCount([[0, tetra, [0, 1, 2, 0, 1, 2]]])).toEqual({
      ok: true,
      count: 6,
    })
    expect(
      openEdgeCount([
        [0, tetra, [0, 1, 2]],
        [1, tetra, [2, 1, 0]],
      ]),
    ).toEqual({ ok: true, count: 6 })
    expect(openEdgeCount([[0, tetra, [0, 1, 2, 2, 1, 0]]])).toEqual({
      ok: true,
      count: 0,
    })
  })
  it('accepts independently wound closed parts and split vertices', () => {
    expect(
      openEdgeCount([
        [0, tetra, closed],
        [1, tetra, [1, 2, 0, 3, 1, 0, 3, 2, 1, 3, 0, 2]],
      ]),
    ).toEqual({ ok: true, count: 0 })
    expect(
      openEdgeCount([
        [
          0,
          [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
          [0, 1, 2, 3, 4, 5],
        ],
      ]),
    ).toEqual({ ok: true, count: 0 })
  })
  it('matches Python binary float rounding, including ties and degenerate edges', () => {
    expect(
      openEdgeCount([[0, [0.00005, 0, 0, 0.0001, 0, 0, 1, 0, 0], [0, 1, 2]]]),
    ).toEqual({ ok: true, count: 0 })
    expect(
      openEdgeCount([[0, [0.00015, 0, 0, 0.0001, 0, 0, 1, 0, 0], [0, 1, 2]]]),
    ).toEqual({ ok: true, count: 0 })
    expect(
      openEdgeCount([[0, [0.00025, 0, 0, 0.0002, 0, 0, 1, 0, 0], [0, 1, 2]]]),
    ).toEqual({ ok: true, count: 3 })
  })
  it('refuses malformed and bounded input', () => {
    expect(openEdgeCount(undefined)).toEqual({
      ok: false,
      reason: 'invalid-parts',
    })
    expect(openEdgeCount([[0, [], undefined]])).toEqual({
      ok: false,
      reason: 'invalid-indices',
    })
    expect(openEdgeCount([[0, [0, 0], []]])).toEqual({
      ok: false,
      reason: 'invalid-positions',
    })
    expect(openEdgeCount([[0, [NaN, 0, 0], []]])).toEqual({
      ok: false,
      reason: 'invalid-positions',
    })
    expect(openEdgeCount([[0, [1_000_001, 0, 0], []]])).toEqual({
      ok: false,
      reason: 'invalid-positions',
    })
    expect(openEdgeCount([[0, tetra, [0, 1, 4]]])).toEqual({
      ok: false,
      reason: 'invalid-indices',
    })
    expect(openEdgeCount([[0, tetra, [0, 1]]])).toEqual({
      ok: false,
      reason: 'invalid-indices',
    })
    expect(openEdgeCount([[0, new Array(3_000_003), []]])).toEqual({
      ok: false,
      reason: 'limit-exceeded',
    })
    expect(openEdgeCount([[0, [], new Array(3_000_003)]])).toEqual({
      ok: false,
      reason: 'limit-exceeded',
    })
    expect(openEdgeCount([[0, new Array(3), []]])).toEqual({
      ok: false,
      reason: 'invalid-positions',
    })
    expect(
      openEdgeCount(Array.from({ length: 1025 }, () => [0, [], []])),
    ).toEqual({ ok: false, reason: 'limit-exceeded' })
  })
})
