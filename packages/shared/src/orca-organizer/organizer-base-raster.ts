// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

import type { OrganizerXY } from './organizer-shape-bounds'

export type OrganizerRasterOptions = {
  /** Fine pixels per pooled cell along one axis. The returned image is still unpooled. */
  readonly pooling?: number
  readonly slop?: 'rotation' | 'drawn'
}

export type OrganizerBaseRasterResult =
  | {
      readonly kind: 'raster'
      readonly size: number
      /** Pixel-corner coordinate of the part center along both image axes. */
      readonly half: number
      readonly fine: number
      /** Row-major Pillow L-mode values, 0 for empty and 255 for occupied. */
      readonly pixels: Uint8Array
    }
  | {
      readonly kind: 'refused'
      readonly reason:
        | 'invalid-options'
        | 'unsupported-geometry'
        | 'coordinate-limit'
        | 'raster-limit'
    }

const MAX_COORDINATE = 1_000_000
const MAX_TRIANGLES = 4_096
const MAX_SIZE = 2_048
const MAX_CELLS = 1_048_576
const MAX_TRIANGLE_CELLS = 67_108_864

type Triangle = readonly [OrganizerXY, OrganizerXY, OrganizerXY]

function isPoint(value: unknown): value is OrganizerXY {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  )
}

function isTriangle(value: unknown): value is Triangle {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isPoint(value[0]) &&
    isPoint(value[1]) &&
    isPoint(value[2])
  )
}

/** Rasterize a center-relative XY triangle union with the upstream edge sweeps. */
export function organizerBaseRaster(
  geometry: unknown,
  fine: number,
  options: OrganizerRasterOptions | null = {},
): OrganizerBaseRasterResult {
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    return { kind: 'refused', reason: 'invalid-options' }
  }
  const { pooling = 1, slop = 'rotation' } = options
  if (
    !Number.isFinite(fine) ||
    fine <= 0 ||
    !Number.isSafeInteger(pooling) ||
    pooling < 1 ||
    (slop !== 'rotation' && slop !== 'drawn')
  ) {
    return { kind: 'refused', reason: 'invalid-options' }
  }
  if (!Array.isArray(geometry) || geometry.length === 0) {
    return { kind: 'refused', reason: 'unsupported-geometry' }
  }
  if (geometry.length > MAX_TRIANGLES || pooling > MAX_SIZE / 2) {
    return { kind: 'refused', reason: 'raster-limit' }
  }

  const triangles: Triangle[] = []
  let radius = 0
  for (const triangle of geometry) {
    if (!isTriangle(triangle))
      return { kind: 'refused', reason: 'unsupported-geometry' }

    for (const [x, y] of triangle) {
      if (Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE) {
        return { kind: 'refused', reason: 'coordinate-limit' }
      }
      radius = Math.max(radius, Math.sqrt(x * x + y * y))
    }

    const [[ax, ay], [bx, by], [cx, cy]] = triangle
    if ((bx - ax) * (cy - ay) === (by - ay) * (cx - ax)) {
      return { kind: 'refused', reason: 'unsupported-geometry' }
    }
    triangles.push(triangle)
  }

  const outline = SLOP_POLYGONS[slop]
  const reach = Math.max(
    ...outline.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]),
  )
  const unalignedHalf = Math.ceil(radius / fine + reach) + 4
  const half = Math.ceil(unalignedHalf / pooling) * pooling
  const size = 2 * half
  const cells = size * size
  if (
    size > MAX_SIZE ||
    cells > MAX_CELLS ||
    cells * triangles.length > MAX_TRIANGLE_CELLS
  ) {
    return { kind: 'refused', reason: 'raster-limit' }
  }

  const pixels = new Uint8Array(cells)
  const drawnEdges = new Set<string>()
  const toPixel = ([x, y]: OrganizerXY): OrganizerXY => [
    x / fine + half,
    y / fine + half,
  ]
  for (const [first, second, third] of triangles) {
    const a = toPixel(first)
    const b = toPixel(second)
    const c = toPixel(third)
    drawPolygon(pixels, size, [a, b, c])
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ] satisfies [OrganizerXY, OrganizerXY][]) {
      const [p, q] =
        from[0] > to[0]
          ? [roundedPoint(to), roundedPoint(from)]
          : [roundedPoint(from), roundedPoint(to)]
      const key = `${p[0]},${p[1]},${q[0]},${q[1]}`
      if (drawnEdges.has(key)) continue
      drawnEdges.add(key)
      drawPolygon(pixels, size, sweepSegment(p, q, outline))
    }
  }

  return { kind: 'raster', size, half, fine, pixels }
}

// Values from upstream _slop_polygon. Preserve its double precision at tied sweep extrema.
const SLOP_POLYGONS = {
  rotation: [
    [1.4642135623730952, 1.1564971157455597],
    [0.6064971157455599, 2.0142135623730955],
    [-0.6064971157455596, 2.0142135623730955],
    [-1.4642135623730952, 1.1564971157455601],
    [-1.4642135623730952, -1.1564971157455597],
    [-0.6064971157455593, -2.0142135623730955],
    [0.6064971157455601, -2.014213562373095],
    [1.4642135623730952, -1.1564971157455595],
  ],
  drawn: [
    [0.7571067811865476, 0.8636038969321074],
    [0.31360389693210733, 1.3071067811865476],
    [-0.3136038969321073, 1.3071067811865476],
    [-0.7571067811865476, 0.8636038969321074],
    [-0.7571067811865477, -0.8636038969321073],
    [-0.31360389693210705, -1.3071067811865478],
    [0.3136038969321075, -1.3071067811865476],
    [0.7571067811865477, -0.8636038969321072],
  ],
} satisfies Record<NonNullable<OrganizerRasterOptions['slop']>, OrganizerXY[]>

function roundedPoint([x, y]: OrganizerXY): OrganizerXY {
  return [roundToSixPlaces(x), roundToSixPlaces(y)]
}

function roundToSixPlaces(value: number): number {
  const scaled = value * 1_000_000
  const lower = Math.floor(scaled)
  if (scaled - lower === 0.5 && lower % 2 === 0) return lower / 1_000_000
  return Math.round(scaled) / 1_000_000
}

function sweepSegment(
  p: OrganizerXY,
  q: OrganizerXY,
  outline: readonly OrganizerXY[],
): OrganizerXY[] {
  const normalX = p[1] - q[1]
  const normalY = q[0] - p[0]
  let right = 0
  let left = 0
  let min = Infinity
  let max = -Infinity
  for (const [index, [x, y]] of outline.entries()) {
    const across = normalX * x + normalY * y
    if (across < min) {
      min = across
      right = index
    }
    if (across > max) {
      max = across
      left = index
    }
  }
  const count = outline.length
  const split = (left - right + count) % count
  const sweep: OrganizerXY[] = []
  for (let offset = 0; offset < count + 2; offset += 1) {
    const useStart = offset > split
    const point = outline[(right + offset - Number(useStart)) % count]
    if (!point) continue
    const [x, y] = useStart ? p : q
    sweep.push([x + point[0], y + point[1]])
  }
  return sweep
}

type ScanEdge = {
  readonly x: number
  readonly y: number
  readonly firstRow: number
  readonly lastRow: number
  readonly slope: number
}

function intersection(edge: ScanEdge, row: number): number {
  return Math.fround(Math.fround((row - edge.y) * edge.slope) + edge.x)
}

// L-mode scan conversion adapted from Pillow 12.1.1, src/libImaging/Draw.c.
// The Pillow notice and license are in third_party/orca-ports/organizer-base-raster.
function drawPolygon(
  pixels: Uint8Array,
  size: number,
  polygon: readonly OrganizerXY[],
): void {
  const vertices = polygon.map<OrganizerXY>(([x, y]) => [
    Math.trunc(x),
    Math.trunc(y),
  ])
  const [start, ...rest] = vertices
  if (!start) return
  let previous = start

  const edges: ScanEdge[] = []
  let minRow = size
  let maxRow = 0
  for (const current of [...rest, start]) {
    const [x, y] = previous
    const [nextX, nextY] = current
    previous = current
    const firstRow = Math.min(y, nextY)
    const lastRow = Math.max(y, nextY)
    minRow = Math.min(minRow, firstRow)
    maxRow = Math.max(maxRow, lastRow)
    if (y === nextY) {
      const begin = y * size + Math.min(x, nextX)
      const end = y * size + Math.max(x, nextX)
      pixels.fill(255, begin, end + 1)
      continue
    }
    edges.push({
      x,
      y,
      firstRow,
      lastRow,
      slope: Math.fround((nextX - x) / (nextY - y)),
    })
  }

  for (let row = minRow; row <= maxRow; row += 1) {
    const crossings: number[] = []
    for (const [index, edge] of edges.entries()) {
      if (row < edge.firstRow || row > edge.lastRow) continue
      const x = intersection(edge, row)
      if (row === edge.lastRow && row < maxRow) {
        crossings.push(x, x)
      } else {
        crossings.push(joinCorner(edges, index, edge, row, x))
      }
    }
    crossings.sort((a, b) => a - b)
    for (let index = 1; index < crossings.length; index += 2) {
      const left = crossings[index - 1]
      const right = crossings[index]
      if (left === undefined || right === undefined) continue
      const begin = Math.floor(left + 0.5)
      const end = Math.ceil(right - 0.5)
      if (begin <= end)
        pixels.fill(255, row * size + begin, row * size + end + 1)
    }
  }
}

function joinCorner(
  edges: readonly ScanEdge[],
  index: number,
  edge: ScanEdge,
  row: number,
  x: number,
): number {
  if (edge.slope === 0 || (row !== edge.firstRow && row !== edge.lastRow))
    return x
  const adjacentRow = row === edge.lastRow ? row - 1 : row + 1
  const adjacentX = intersection(edge, adjacentRow)
  for (let earlier = 0; earlier < index; earlier += 1) {
    const other = edges[earlier]
    if (
      !other ||
      other.slope === 0 ||
      (row !== other.firstRow && row !== other.lastRow) ||
      Math.round(x) !== Math.round(intersection(other, row)) ||
      adjacentRow < other.firstRow ||
      adjacentRow > other.lastRow
    ) {
      continue
    }

    const otherX = intersection(other, adjacentRow)
    if (x > Math.fround(adjacentX + 1) && x > Math.fround(otherX + 1)) {
      return Math.round(Math.max(adjacentX, otherX)) + 1
    }
    if (x < Math.fround(adjacentX - 1) && x < Math.fround(otherX - 1)) {
      return Math.round(Math.min(adjacentX, otherX)) - 1
    }
    break
  }
  return x
}
