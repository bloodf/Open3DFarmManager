// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  centerOrganizerLayout,
  organizerDelta,
} from '../../../packages/shared/src/orca-organizer/organizer-center-layout'

const empty = [
  [false, false, false, false, false],
  [false, false, false, false, false],
  [false, false, false, false, false],
  [false, false, false, false, false],
]
const placed = [{ kernel: [[true]], x: 0, y: 0, id: 'original' }]
const copies = [{ kernel: [[true, false]], x: 1, y: 0, id: 'copy' }]

describe('organizer center layout', () => {
  it('shifts originals and copies together without mutating inputs', () => {
    expect(
      centerOrganizerLayout({
        placed,
        copies,
        blocked: empty,
        bbox: [0, 0, 3, 1],
      }),
    ).toEqual({
      kind: 'centered',
      offset: [1, 1],
      placed: [{ kernel: [[true]], x: 1, y: 1, id: 'original' }],
      copies: [{ kernel: [[true, false]], x: 2, y: 1, id: 'copy' }],
    })
    expect(placed[0]?.x).toBe(0)
    expect(copies[0]?.x).toBe(1)
  })
  it('floors negative odd shifts as Python does', () => {
    expect(
      centerOrganizerLayout({
        placed: [{ kernel: [[true]], x: 2, y: 1 }],
        blocked: empty,
        bbox: [0, 0, 6, 4],
      }),
    ).toEqual({
      kind: 'centered',
      offset: [-1, 0],
      placed: [{ kernel: [[true]], x: 1, y: 1 }],
      copies: [],
    })
  })
  it('refuses the whole move when a copy collides, but ignores false kernel cells', () => {
    const blocked = [
      [false, false, false, false, false],
      [false, false, true, true, false],
      [false, false, false, false, false],
      [false, false, false, false, false],
    ]
    expect(
      centerOrganizerLayout({ placed, copies, blocked, bbox: [0, 0, 3, 1] }),
    ).toEqual({ kind: 'refused', reason: 'blocked', placed, copies })
    expect(
      centerOrganizerLayout({
        placed: [],
        copies: [{ kernel: [[true, false]], x: 1, y: 0 }],
        blocked: [
          [false, false, false, false, false],
          [false, false, false, true, false],
          [false, false, false, false, false],
          [false, false, false, false, false],
        ],
        bbox: [0, 0, 3, 1],
      }),
    ).toEqual({
      kind: 'centered',
      offset: [1, 1],
      placed: [],
      copies: [{ kernel: [[true, false]], x: 2, y: 1 }],
    })
  })
  it('leaves zero-shift layouts alone even when already blocked or outside the grid', () => {
    expect(
      centerOrganizerLayout({
        placed: [{ kernel: [[true]], x: 5, y: 0 }],
        blocked: [[true]],
        bbox: [0, 0, 1, 1],
      }),
    ).toEqual({
      kind: 'centered',
      offset: [0, 0],
      placed: [{ kernel: [[true]], x: 5, y: 0 }],
      copies: [],
    })
  })
  it('refuses out of bounds and malformed grids', () => {
    expect(
      centerOrganizerLayout({
        placed,
        copies,
        blocked: empty,
        bbox: [0, 0, 10, 4],
      }),
    ).toEqual({ kind: 'refused', reason: 'out-of-bounds', placed, copies })
    expect(
      centerOrganizerLayout({
        placed,
        blocked: [[true], []],
        bbox: [0, 0, 1, 1],
      }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input', placed, copies: [] })
    expect(
      centerOrganizerLayout({
        placed: [{ kernel: [], x: 0, y: 0 }],
        blocked: empty,
        bbox: [0, 0, 1, 1],
      }),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
      placed: [{ kernel: [], x: 0, y: 0 }],
      copies: [],
    })
    // @ts-expect-error Exercise a missing external argument.
    expect(centerOrganizerLayout()).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
      placed: [],
      copies: [],
    })
  })
})

describe('organizer delta', () => {
  it('maps the source to the destination with a counterclockwise rotation', () => {
    expect(
      organizerDelta({ angleDegrees: 90, src: [2, 3], dst: [7, 11] }),
    ).toEqual({
      kind: 'transformed',
      matrix: [
        [6.123233995736766e-17, -1, 0, 10],
        [1, 6.123233995736766e-17, 0, 9],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
    })
    expect(
      organizerDelta({ angleDegrees: 0, src: [2, 3], dst: [7, 11] }),
    ).toEqual({
      kind: 'transformed',
      matrix: [
        [1, -0, 0, 5],
        [0, 1, 0, 8],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
    })
  })
  it('refuses non-finite inputs', () => {
    // @ts-expect-error Exercise a missing external argument.
    expect(organizerDelta()).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      organizerDelta({ angleDegrees: Infinity, src: [0, 0], dst: [1, 1] }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
  })
})
