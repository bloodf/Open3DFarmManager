// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

export type FillGrid = readonly (readonly number[])[]
export type FillBox = readonly [number, number, number, number]
export interface FillShape {
  id: string
  raw: FillGrid
  kernel: FillGrid
  pad: number
}
export interface FillOriginal {
  objectId: string
  center: readonly [number, number]
  shapes: readonly FillShape[]
}
export interface FillSpot {
  shape: FillShape
  x: number
  y: number
}
export interface FillInput {
  prepared: readonly FillOriginal[]
  occupancy: FillGrid
  bbox: FillBox | null
  failedOriginals: readonly string[]
  copies: number
  limits: { cells: number; work: number; copies: number }
  pattern?: { lead: FillOriginal; spots: readonly FillSpot[] }
}
export interface FillCopy extends FillSpot {
  objectId: string
  center: readonly [number, number]
}
export type FillResult =
  | {
      status: 'success'
      copies: FillCopy[]
      occupancy: number[][]
      bbox: FillBox | null
      work: number
    }
  | {
      status: 'refused'
      reason:
        | 'invalid-input'
        | 'cell-limit'
        | 'copy-limit'
        | 'work-limit'
        | 'failed-originals'
      work: number
    }

/** Pure bounded raster port of _fill, _try_place, _best_position and _stamp.
 * Prepared order is authoritative; at most eight rotations bypass source _screen.
 * Refusals never expose partial copies or mutate caller-owned masks.
 */
export function organizerRoundRobinFill(input: FillInput): FillResult {
  let work = 0
  const refuse = (
    reason: Extract<FillResult, { status: 'refused' }>['reason'],
  ): FillResult => ({ status: 'refused', reason, work })
  const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (!integer(input.copies) || !Object.values(input.limits).every(integer))
    return refuse('invalid-input')
  // Hard ceilings bound even boundary validation and caller-provided budgets.
  if (
    input.prepared.length > 256 ||
    input.failedOriginals.length > 256 ||
    (input.pattern?.spots.length ?? 0) > 4096 ||
    input.limits.cells > 1000000 ||
    input.limits.copies > 10000 ||
    input.limits.work > 10000000
  )
    return refuse('invalid-input')
  let remainingCells = input.limits.cells
  const boundedGrid = (g: FillGrid) => {
    if (g.length > remainingCells) return false
    for (const row of g) {
      if (row.length > remainingCells) return false
      remainingCells -= row.length
    }
    return true
  }
  if (!boundedGrid(input.occupancy)) return refuse('cell-limit')
  const originals = [
    ...input.prepared,
    ...(input.pattern ? [input.pattern.lead] : []),
  ]
  for (const original of originals) {
    if (original.shapes.length > 8) return refuse('invalid-input')
    for (const shape of original.shapes)
      if (!boundedGrid(shape.raw) || !boundedGrid(shape.kernel))
        return refuse('cell-limit')
  }
  for (const spot of input.pattern?.spots ?? [])
    if (!boundedGrid(spot.shape.raw) || !boundedGrid(spot.shape.kernel))
      return refuse('cell-limit')
  const grid = (g: FillGrid) =>
    g.length > 0 &&
    g[0]!.length > 0 &&
    g.every(
      (row) =>
        row.length === g[0]!.length && row.every((v) => v === 0 || v === 1),
    )
  if (
    !integer(input.copies) ||
    !Object.values(input.limits).every(integer) ||
    !grid(input.occupancy)
  )
    return refuse('invalid-input')
  const height = input.occupancy.length,
    width = input.occupancy[0]!.length
  if (height * width > input.limits.cells) return refuse('cell-limit')
  if (input.copies > input.limits.copies) return refuse('copy-limit')
  if (input.failedOriginals.length) return refuse('failed-originals')
  const validShape = (s: FillShape) =>
    grid(s.raw) &&
    grid(s.kernel) &&
    integer(s.pad) &&
    s.raw.length + 2 * s.pad === s.kernel.length &&
    s.raw[0]!.length + 2 * s.pad === s.kernel[0]!.length
  const validOriginal = (o: FillOriginal) =>
    o.objectId.length > 0 &&
    o.center.length === 2 &&
    o.center.every(Number.isFinite) &&
    o.shapes.length > 0 &&
    o.shapes.length <= 8 &&
    o.shapes.every(validShape)
  if (
    !input.prepared.every(validOriginal) ||
    (input.bbox !== null &&
      (input.bbox.length !== 4 ||
        !input.bbox.every(integer) ||
        input.bbox[0] > input.bbox[2] ||
        input.bbox[1] > input.bbox[3] ||
        input.bbox[2] > width ||
        input.bbox[3] > height))
  )
    return refuse('invalid-input')
  if (
    input.pattern &&
    (!validOriginal(input.pattern.lead) ||
      !input.pattern.spots.every(
        (p) => validShape(p.shape) && integer(p.x) && integer(p.y),
      ))
  )
    return refuse('invalid-input')
  const occupancy = input.occupancy.map((row) => [...row])
  let bbox = input.bbox
  const copies: FillCopy[] = []
  let exhausted = false
  const tick = () => {
    if (work >= input.limits.work) {
      exhausted = true
      return false
    }
    work++
    return true
  }
  const fits = (s: FillShape, x: number, y: number) => {
    if (y + s.kernel.length > height || x + s.kernel[0]!.length > width)
      return false
    for (let ky = 0; ky < s.kernel.length; ky++)
      for (let kx = 0; kx < s.kernel[0]!.length; kx++) {
        if (!tick()) return false
        if (s.kernel[ky]![kx] && occupancy[y + ky]![x + kx]) return false
      }
    return true
  }
  const search = (shapes: readonly FillShape[]): FillSpot | null => {
    let best: (FillSpot & { score: number }) | null = null
    for (const shape of shapes) {
      let angleBest: (FillSpot & { score: number }) | null = null
      for (let y = 0; y <= height - shape.kernel.length; y++)
        for (let x = 0; x <= width - shape.kernel[0]!.length; x++) {
          if (!fits(shape, x, y)) {
            if (exhausted) return null
            continue
          }
          const [x0, y0, x1, y1] = bbox ?? [width, height, 0, 0]
          const score =
            Math.fround(
              (Math.max(x1, x + shape.kernel[0]!.length) - Math.min(x0, x)) *
                (Math.max(y1, y + shape.kernel.length) - Math.min(y0, y)),
            ) +
            0.001 * (x + y)
          if (!angleBest || score < angleBest.score)
            angleBest = { shape, x, y, score }
        }
      if (angleBest && (!best || angleBest.score < best.score * 0.99))
        best = angleBest
    }
    return best
  }
  let active = input.prepared.filter(
    (entry, i, entries) =>
      entries.findIndex((e) => e.objectId === entry.objectId) === i,
  )
  let patternIndex = 0
  while (active.length && copies.length < input.copies) {
    const still: FillOriginal[] = []
    for (const entry of active) {
      if (copies.length >= input.copies) break
      let source = entry,
        best: FillSpot | null = null
      if (input.pattern && entry.objectId === input.pattern.lead.objectId) {
        while (patternIndex < input.pattern.spots.length) {
          const spot = input.pattern.spots[patternIndex++]!
          if (fits(spot.shape, spot.x, spot.y)) {
            best = spot
            source = input.pattern.lead
            break
          }
          if (exhausted) return refuse('work-limit')
        }
      }
      best ??= search(entry.shapes)
      if (exhausted) return refuse('work-limit')
      if (!best) continue
      const { shape, x, y } = best
      for (let ry = 0; ry < shape.raw.length; ry++)
        for (let rx = 0; rx < shape.raw[0]!.length; rx++) {
          if (!tick()) return refuse('work-limit')
          occupancy[y + shape.pad + ry]![x + shape.pad + rx] = Math.max(
            occupancy[y + shape.pad + ry]![x + shape.pad + rx]!,
            shape.raw[ry]![rx]!,
          )
        }
      bbox =
        bbox === null
          ? [x, y, x + shape.kernel[0]!.length, y + shape.kernel.length]
          : [
              Math.min(bbox[0], x),
              Math.min(bbox[1], y),
              Math.max(bbox[2], x + shape.kernel[0]!.length),
              Math.max(bbox[3], y + shape.kernel.length),
            ]
      copies.push({
        objectId: source.objectId,
        center: source.center,
        shape,
        x,
        y,
      })
      still.push(entry)
    }
    active = still
  }
  return { status: 'success', copies, occupancy, bbox, work }
}
