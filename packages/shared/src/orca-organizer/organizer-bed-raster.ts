// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

export type RasterPoint = readonly [number, number]
export type RasterPolygon = readonly RasterPoint[]
export type BedRasterResult =
  | { kind: 'ok'; origin: RasterPoint; blocked: boolean[][] }
  | { kind: 'invalid'; reason: string }
  | { kind: 'limit'; reason: string }

const MAX_CELLS = 1_000_000
const MAX_POINTS = 10_000

type Edge = { x: number; y: number; min: number; max: number; slope: number }

function isPolygon(value: unknown): value is RasterPolygon {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Array.from(value).every(
      (point: unknown) =>
        Array.isArray(point) &&
        point.length === 2 &&
        Array.from(point).every(
          (coordinate: unknown) =>
            typeof coordinate === 'number' && Number.isFinite(coordinate),
        ),
    )
  )
}

/** Rasterize a plate and its exclusions in plate-local millimetres. */
export function organizerBedRaster(input: unknown): BedRasterResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { kind: 'invalid', reason: 'Invalid input' }
  if (!('bed' in input) || !isPolygon(input.bed))
    return { kind: 'invalid', reason: 'Invalid polygon' }
  if (
    !('resolution' in input) ||
    typeof input.resolution !== 'number' ||
    !Number.isFinite(input.resolution) ||
    input.resolution <= 0
  )
    return { kind: 'invalid', reason: 'Invalid resolution' }
  const bed = input.bed
  const resolution = input.resolution
  const excludes: readonly RasterPolygon[] =
    'excludes' in input && input.excludes !== undefined
      ? Array.isArray(input.excludes) &&
        Array.from(input.excludes).every(isPolygon)
        ? input.excludes
        : []
      : []
  if (
    'excludes' in input &&
    input.excludes !== undefined &&
    (!Array.isArray(input.excludes) ||
      !Array.from(input.excludes).every(isPolygon))
  )
    return { kind: 'invalid', reason: 'Invalid exclusions' }
  const obstacles: readonly (readonly RasterPolygon[])[] =
    'obstacles' in input &&
    input.obstacles !== undefined &&
    Array.isArray(input.obstacles) &&
    Array.from(input.obstacles).every(
      (group: unknown) =>
        Array.isArray(group) && Array.from(group).every(isPolygon),
    )
      ? input.obstacles
      : []
  if (
    'obstacles' in input &&
    input.obstacles !== undefined &&
    (!Array.isArray(input.obstacles) ||
      !Array.from(input.obstacles).every(
        (group: unknown) =>
          Array.isArray(group) && Array.from(group).every(isPolygon),
      ))
  )
    return { kind: 'invalid', reason: 'Invalid obstacles' }
  if (
    obstacles.some((group) => group.some((triangle) => triangle.length !== 3))
  )
    return { kind: 'invalid', reason: 'Invalid obstacles' }
  const polygons = [bed, ...excludes, ...obstacles.flat()]
  const pointCount = polygons.reduce((sum, polygon) => sum + polygon.length, 0)
  if (pointCount > MAX_POINTS)
    return { kind: 'limit', reason: 'Too many polygon points' }
  const xs = bed.map(([x]) => x)
  const ys = bed.map(([, y]) => y)
  const origin: RasterPoint = [Math.min(...xs), Math.min(...ys)]
  const width = Math.floor((Math.max(...xs) - origin[0]) / resolution)
  const height = Math.floor((Math.max(...ys) - origin[1]) / resolution)
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width * height > MAX_CELLS
  )
    return { kind: 'limit', reason: 'Grid is too large' }
  if (width < 1 || height < 1)
    return { kind: 'invalid', reason: 'Grid has no cells' }
  if (
    pointCount * width * height +
      polygons.reduce((sum, polygon) => sum + polygon.length ** 2, 0) * height >
    20_000_000
  )
    return { kind: 'limit', reason: 'Raster work is too large' }
  if (
    polygons.some((polygon) =>
      polygon.some(
        ([x, y]) =>
          Math.abs((x - origin[0]) / resolution - 0.5) > 2_147_483_647 ||
          Math.abs((y - origin[1]) / resolution - 0.5) > 2_147_483_647,
      ),
    )
  )
    return { kind: 'limit', reason: 'Raster coordinates are too large' }
  const image = Array.from({ length: height }, () =>
    Array<boolean>(width).fill(false),
  )
  const draw = (polygon: RasterPolygon, value: boolean) => {
    const points = polygon.map(
      ([x, y]) =>
        [
          Math.trunc((x - origin[0]) / resolution - 0.5),
          Math.trunc((y - origin[1]) / resolution - 0.5),
        ] satisfies RasterPoint,
    )
    const edges: Edge[] = []
    const line = (y: number, x0: number, x1: number) => {
      if (y < 0 || y >= height) return
      for (let x = Math.max(0, x0); x <= Math.min(width - 1, x1); x++)
        image[y]![x] = value
    }
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i]!
      const [x1, y1] = points[(i + 1) % points.length]!
      if (y === y1) line(y, Math.min(x, x1), Math.max(x, x1))
      else
        edges.push({
          x,
          y,
          min: Math.min(y, y1),
          max: Math.max(y, y1),
          slope: Math.fround((x1 - x) / (y1 - y)),
        })
    }
    const roundUp = (n: number) =>
      n >= 0 ? Math.floor(n + 0.5) : -Math.floor(-n + 0.5)
    const roundDown = (n: number) =>
      n >= 0 ? Math.ceil(n - 0.5) : -Math.ceil(-n - 0.5)
    const ymax = Math.min(height, Math.max(...points.map(([, y]) => y)))
    for (
      let y = Math.max(0, Math.min(...points.map(([, py]) => py)));
      y <= ymax && y < height;
      y++
    ) {
      const intersections: number[] = []
      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i]!
        if (y < edge.min || y > edge.max) continue
        const x = Math.fround(Math.fround((y - edge.y) * edge.slope) + edge.x)
        intersections.push(x)
        if (y === edge.max && y < ymax) intersections.push(x)
        else if (edge.slope !== 0 && Number.isInteger(x)) {
          for (let k = 0; k < i; k++) {
            const other = edges[k]!
            if (
              Math.sign(edge.slope) !== Math.sign(other.slope) ||
              !other.slope
            )
              continue
            if (!(
              (y === edge.min && y === other.min) ||
              (y === edge.max && y === other.max)
            ))
              continue
            if (
              x !==
              Math.fround(Math.fround((y - other.y) * other.slope) + other.x)
            )
              continue
            const offset = y === ymax ? -1 : 1
            const a = Math.fround(
              Math.fround((y + offset - edge.y) * edge.slope) + edge.x,
            )
            const b = Math.fround(
              Math.fround((y + offset - other.y) * other.slope) + other.x,
            )
            intersections[k] =
              y === edge.max
                ? edge.slope > 0
                  ? Math.max(a, b) + 1
                  : Math.min(a, b) - 1
                : edge.slope > 0
                  ? Math.min(a, b)
                  : Math.max(a, b) + 1
            break
          }
        }
      }
      intersections.sort((a, b) => a - b)
      for (let i = 1; i < intersections.length; i += 2)
        line(y, roundUp(intersections[i - 1]!), roundDown(intersections[i]!))
    }
  }
  draw(bed, true)
  for (const polygon of excludes) draw(polygon, false)
  for (const group of obstacles)
    for (const triangle of group) draw(triangle, false)
  const blocked = image.map((row, y) =>
    row.map(
      (cell, x) =>
        !cell ||
        (x > 0 && !row[x - 1]) ||
        (x + 1 < width && !row[x + 1]) ||
        (y > 0 && !image[y - 1]![x]) ||
        (y + 1 < height && !image[y + 1]![x]),
    ),
  )
  return { kind: 'ok', origin, blocked }
}
