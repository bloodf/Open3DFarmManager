// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

export type OrganizerRasterMask = readonly (readonly boolean[])[]
/** Raster dimensions and kernel corners are ordered [row, column]. */
export type OrganizerRasterPosition = readonly [number, number]

export interface OrganizerRasterShape {
  readonly angle: number
  readonly raw: OrganizerRasterMask
  readonly kernel: OrganizerRasterMask
  readonly pad: number
  readonly cx: number
  readonly cy: number
}

export interface OrganizerPairMotif {
  readonly shape: OrganizerRasterShape
  readonly aCorner: OrganizerRasterPosition
  readonly bCorner: OrganizerRasterPosition
}

type ShapeRefusal = 'invalid-shape' | 'work-budget'
export type OrganizerHalfTurnSymmetryResult =
  | { readonly kind: 'success'; readonly symmetric: boolean }
  | { readonly kind: 'refused'; readonly reason: ShapeRefusal }

type RefusalReason = ShapeRefusal | 'invalid-bed'
export type OrganizerPairMotifResult =
  | { readonly kind: 'success'; readonly motifs: readonly OrganizerPairMotif[] }
  | { readonly kind: 'refused'; readonly reason: RefusalReason }

const MAX_MASK_CELLS = 65_536
const MAX_SEARCH_CELLS = 262_144
const MAX_CORRELATION_CELL_CHECKS = 8_000_000
const PAIR_TOP = 2

type Raster = {
  readonly rows: OrganizerRasterMask
  readonly height: number
  readonly width: number
}
type ValidShape = {
  readonly angle: number
  readonly raw: Raster
  readonly kernel: Raster
  readonly pad: number
}

function raster(
  mask: OrganizerRasterMask | null | undefined,
): Raster | ShapeRefusal {
  if (!Array.isArray(mask) || !Array.isArray(mask[0]) || mask[0].length === 0)
    return 'invalid-shape'
  const height = mask.length
  const width = mask[0].length
  if (height * width > MAX_MASK_CELLS) return 'work-budget'

  for (const row of mask) {
    if (!Array.isArray(row) || row.length !== width) return 'invalid-shape'
    for (const cell of row) {
      if (typeof cell !== 'boolean') return 'invalid-shape'
    }
  }
  return { rows: mask, height, width }
}

/** Compare the raw masks of a shape and its already-rotated half-turn twin. */
export function organizerHalfTurnSymmetric(
  a: Pick<OrganizerRasterShape, 'raw'> | null | undefined,
  b: Pick<OrganizerRasterShape, 'raw'> | null | undefined,
): OrganizerHalfTurnSymmetryResult {
  const first = raster(a?.raw)
  if (typeof first === 'string') return { kind: 'refused', reason: first }
  const twin = raster(b?.raw)
  if (typeof twin === 'string') return { kind: 'refused', reason: twin }
  if (first.height !== twin.height || first.width !== twin.width)
    return { kind: 'success', symmetric: false }

  let occupied = 0
  let mismatched = 0
  for (let y = 0; y < first.height; y++) {
    for (let x = 0; x < first.width; x++) {
      const cell = first.rows[y]?.[x]
      if (cell) occupied++
      if (cell !== twin.rows[y]?.[x]) mismatched++
    }
  }
  return { kind: 'success', symmetric: 100 * mismatched <= occupied }
}

function readShape(
  shape: OrganizerRasterShape | null | undefined,
): ValidShape | ShapeRefusal {
  if (
    !shape ||
    !Number.isFinite(shape.angle) ||
    !Number.isFinite(shape.cx) ||
    !Number.isFinite(shape.cy) ||
    !Number.isSafeInteger(shape.pad) ||
    shape.pad < 0
  )
    return 'invalid-shape'

  const raw = raster(shape.raw)
  if (typeof raw === 'string') return raw
  const kernel = raster(shape.kernel)
  if (typeof kernel === 'string') return kernel
  const { angle, pad } = shape
  if (
    raw.height + 2 * pad !== kernel.height ||
    raw.width + 2 * pad !== kernel.width
  )
    return 'invalid-shape'

  for (let y = 0; y < raw.height; y++) {
    for (let x = 0; x < raw.width; x++) {
      if (raw.rows[y]?.[x] && !kernel.rows[y + pad]?.[x + pad])
        return 'invalid-shape'
    }
  }
  return { raw, kernel, angle, pad }
}

/** Count overlapping occupied cells with b's corner at [dy, dx] in a's coordinates. */
function overlap(a: Raster, b: Raster, dy: number, dx: number): number {
  const bottom = Math.min(b.height, a.height - dy)
  const right = Math.min(b.width, a.width - dx)
  let count = 0
  for (let y = Math.max(0, -dy); y < bottom; y++) {
    const aRow = a.rows[y + dy]
    const bRow = b.rows[y]
    for (let x = Math.max(0, -dx); x < right; x++) {
      if (aRow?.[x + dx] && bRow?.[x]) count++
    }
  }
  return count
}

type Candidate = {
  readonly dy: number
  readonly dx: number
  readonly height: number
  readonly width: number
  readonly area: number
  readonly shared: number
}

function keepBest(
  best: Candidate[],
  candidate: Candidate,
  score: 'area' | 'shared',
): void {
  const index = best.findIndex((other) =>
    score === 'area'
      ? candidate.area < other.area
      : candidate.shared > other.shared,
  )
  if (index >= 0) best.splice(index, 0, candidate)
  else if (best.length < PAIR_TOP) best.push(candidate)
  if (best.length > PAIR_TOP) best.pop()
}

function union(
  height: number,
  width: number,
  a: Raster,
  b: Raster,
  [ay, ax]: OrganizerRasterPosition,
  [by, bx]: OrganizerRasterPosition,
): OrganizerRasterMask {
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) =>
      Boolean(a.rows[y - ay]?.[x - ax] || b.rows[y - by]?.[x - bx]),
    ),
  )
}

/** Find up to four no-fit boundary motifs using exact, bounded raster correlation. */
export function organizerPairMotifs(
  a: OrganizerRasterShape | null | undefined,
  b: OrganizerRasterShape | null | undefined,
  bedShape: OrganizerRasterPosition | null | undefined,
): OrganizerPairMotifResult {
  const [bedHeight, bedWidth] =
    Array.isArray(bedShape) && bedShape.length === 2 ? bedShape : [0, 0]
  if (
    !Number.isSafeInteger(bedHeight) ||
    bedHeight <= 0 ||
    !Number.isSafeInteger(bedWidth) ||
    bedWidth <= 0 ||
    !Number.isSafeInteger(bedHeight * bedWidth)
  )
    return { kind: 'refused', reason: 'invalid-bed' }

  const first = readShape(a)
  if (typeof first === 'string') return { kind: 'refused', reason: first }
  const twin = readShape(b)
  if (typeof twin === 'string') return { kind: 'refused', reason: twin }

  const { height: ah, width: aw } = first.kernel
  const { height: bh, width: bw } = twin.kernel
  const { pad } = first
  const motifs: OrganizerPairMotif[] = []
  if (pad !== twin.pad || 4 * (ah * aw + bh * bw) > bedHeight * bedWidth) {
    return { kind: 'success', motifs }
  }

  // The source only considers positions where b's kernel fits inside its padded canvas.
  const height = ah + bh + 1
  const width = aw + bw + 1
  const cells = height * width
  if (
    cells > MAX_SEARCH_CELLS ||
    2 * cells * bh * bw > MAX_CORRELATION_CELL_CHECKS
  ) {
    return { kind: 'refused', reason: 'work-budget' }
  }
  const forbidden = new Uint8Array(cells)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      forbidden[y * width + x] = Number(
        overlap(first.raw, twin.kernel, y - bh - pad, x - bw - pad) > 0,
      )
    }
  }

  const smallest: Candidate[] = []
  const mostShared: Candidate[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      if (forbidden[index]) continue
      if (!(
        (y > 0 && forbidden[index - width]) ||
        (y + 1 < height && forbidden[index + width]) ||
        (x > 0 && forbidden[index - 1]) ||
        (x + 1 < width && forbidden[index + 1])
      ))
        continue

      const dy = y - bh
      const dx = x - bw
      const pairHeight = Math.max(ah, dy + bh) - Math.min(0, dy)
      const pairWidth = Math.max(aw, dx + bw) - Math.min(0, dx)
      const candidate = {
        dy,
        dx,
        height: pairHeight,
        width: pairWidth,
        area: pairHeight * pairWidth,
        shared: overlap(first.kernel, twin.kernel, dy, dx),
      }
      keepBest(smallest, candidate, 'area')
      keepBest(mostShared, candidate, 'shared')
    }
  }

  for (const candidate of new Set([...smallest, ...mostShared])) {
    const { dy, dx, height, width } = candidate
    if (height > bedHeight || width > bedWidth) continue
    const ay = -Math.min(0, dy) || 0
    const ax = -Math.min(0, dx) || 0
    const aCorner: OrganizerRasterPosition = [ay, ax]
    const bCorner: OrganizerRasterPosition = [dy + ay, dx + ax]
    motifs.push({
      shape: {
        angle: first.angle,
        raw: union(
          height - 2 * pad,
          width - 2 * pad,
          first.raw,
          twin.raw,
          aCorner,
          bCorner,
        ),
        kernel: union(
          height,
          width,
          first.kernel,
          twin.kernel,
          aCorner,
          bCorner,
        ),
        pad,
        cx: 0,
        cy: 0,
      },
      aCorner,
      bCorner,
    })
  }
  return { kind: 'success', motifs }
}
