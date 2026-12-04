// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

import type { OrganizerXY } from './organizer-shape-bounds'

/** A rectangular row-major boolean grid. True cells are occupied or blocked. */
export type OrganizerGrid = readonly (readonly boolean[])[]
export interface OrganizerPlacement {
  readonly kernel: OrganizerGrid
  readonly x: number
  readonly y: number
}
export type OrganizerCenterResult<
  T extends OrganizerPlacement,
  C extends OrganizerPlacement,
> =
  | {
      readonly kind: 'centered'
      readonly placed: T[]
      readonly copies: C[]
      readonly offset: OrganizerXY
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'invalid-input' | 'out-of-bounds' | 'blocked'
      readonly placed: readonly T[]
      readonly copies: readonly C[]
    }

function gridSize(grid: OrganizerGrid): OrganizerXY | null {
  if (
    !Array.isArray(grid) ||
    grid.length === 0 ||
    !Array.isArray(grid[0]) ||
    grid[0].length === 0
  )
    return null
  const width = grid[0].length
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y]
    if (!Array.isArray(row) || row.length !== width) return null
    for (let x = 0; x < width; x++) if (typeof row[x] !== 'boolean') return null
  }
  return [width, grid.length]
}

/**
 * Center a layout using its exclusive grid bounding box [minX, minY, maxX, maxY].
 * Positions and kernels are in cells. All originals and copies shift together, or
 * the original arrays are returned unchanged on refusal. Inputs are not mutated.
 * `copies` defaults to an empty array. Bounding boxes need not fit the plate: the
 * source calculates the shift from the supplied box and validates shifted kernels.
 */
export function centerOrganizerLayout<
  T extends OrganizerPlacement,
  C extends OrganizerPlacement = T,
>(input: {
  readonly placed: readonly T[]
  readonly copies?: readonly C[]
  readonly blocked: OrganizerGrid
  readonly bbox: readonly [number, number, number, number]
}): OrganizerCenterResult<T, C> {
  const placed = input?.placed
  const copies = input?.copies ?? []
  const blocked = input?.blocked
  const bbox = input?.bbox
  if (
    !Array.isArray(placed) ||
    !Array.isArray(copies) ||
    !Array.isArray(blocked) ||
    !Array.isArray(bbox) ||
    bbox.length !== 4 ||
    !bbox.every(Number.isSafeInteger)
  ) {
    return {
      kind: 'refused',
      reason: 'invalid-input',
      placed: placed ?? [],
      copies,
    }
  }
  const size = gridSize(blocked)
  if (!size || bbox[0] > bbox[2] || bbox[1] > bbox[3])
    return { kind: 'refused', reason: 'invalid-input', placed, copies }
  const [width, height] = size
  const dx = Math.floor((width - bbox[2] - bbox[0]) / 2)
  const dy = Math.floor((height - bbox[3] - bbox[1]) / 2)
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy))
    return { kind: 'refused', reason: 'invalid-input', placed, copies }
  for (const part of [...placed, ...copies]) {
    if (
      !part ||
      !Number.isSafeInteger(part.x) ||
      !Number.isSafeInteger(part.y) ||
      !Array.isArray(part.kernel)
    )
      return { kind: 'refused', reason: 'invalid-input', placed, copies }
    const kernelSize = gridSize(part.kernel)
    if (!kernelSize)
      return { kind: 'refused', reason: 'invalid-input', placed, copies }
    const [w, h] = kernelSize
    if (dx === 0 && dy === 0) continue
    const x = part.x + dx
    const y = part.y + dy
    if (
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(y) ||
      x < 0 ||
      y < 0 ||
      x + w > width ||
      y + h > height
    )
      return { kind: 'refused', reason: 'out-of-bounds', placed, copies }
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        if (part.kernel[row]?.[col] && blocked[y + row]?.[x + col])
          return { kind: 'refused', reason: 'blocked', placed, copies }
      }
    }
  }
  return {
    kind: 'centered',
    offset: [dx, dy],
    placed: placed.map((part) => ({ ...part, x: part.x + dx, y: part.y + dy })),
    copies: copies.map((part) => ({ ...part, x: part.x + dx, y: part.y + dy })),
  }
}

export type OrganizerMatrix4 = readonly [
  readonly [number, number, number, number],
  readonly [number, number, number, number],
  readonly [number, number, number, number],
  readonly [number, number, number, number],
]
/** Rotate counterclockwise about src, then translate src to dst. Angles are degrees. */
export function organizerDelta(input: {
  readonly angleDegrees: number
  readonly src: OrganizerXY
  readonly dst: OrganizerXY
}):
  | { readonly kind: 'transformed'; readonly matrix: OrganizerMatrix4 }
  | { readonly kind: 'refused'; readonly reason: 'invalid-input' } {
  if (
    !input ||
    !Number.isFinite(input.angleDegrees) ||
    !Array.isArray(input.src) ||
    input.src.length !== 2 ||
    !input.src.every(Number.isFinite) ||
    !Array.isArray(input.dst) ||
    input.dst.length !== 2 ||
    !input.dst.every(Number.isFinite)
  )
    return { kind: 'refused', reason: 'invalid-input' }
  const angle = (input.angleDegrees * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const x = input.dst[0] - (cos * input.src[0] - sin * input.src[1])
  const y = input.dst[1] - (sin * input.src[0] + cos * input.src[1])
  if (![cos, sin, x, y].every(Number.isFinite))
    return { kind: 'refused', reason: 'invalid-input' }
  return {
    kind: 'transformed',
    matrix: [
      [cos, -sin, 0, x],
      [sin, cos, 0, y],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ],
  }
}
