// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// shape_arrange.py: nest(), _fill() with next_spot(), and _pattern_layout() fits().

/** Fill cap, upstream MAX_COPIES. */
export const ORGANIZER_MAX_COPIES = 300

export type OrganizerGrid<T> = readonly (readonly T[])[]

/** Raster footprint of one rotation, in grid cells (upstream Shape). */
export interface OrganizerShape {
  readonly angle: number
  /** Footprint cells. */
  readonly raw: OrganizerGrid<boolean>
  /** Footprint dilated by spacing; raw sits at (pad, pad) inside it. */
  readonly kernel: OrganizerGrid<boolean>
  readonly pad: number
}

export type OrganizerSpot = readonly [
  shape: OrganizerShape,
  x: number,
  y: number,
]
/** Layout bbox [x0, y0, x1, y1] in cells, or null before anything is placed. */
export type OrganizerBBox = readonly [number, number, number, number] | null

export interface OrganizerNestItem {
  readonly index: number
  readonly objectId: number | string
  readonly name: string
}

export interface OrganizerPrepared<I extends OrganizerNestItem, C> {
  readonly item: I
  readonly center: C
  readonly shapes: readonly OrganizerShape[]
}

export interface OrganizerPlacement<C> {
  readonly shape: OrganizerShape
  readonly x: number
  readonly y: number
  readonly center: C
}

export interface OrganizerCopy<I, C> extends OrganizerPlacement<C> {
  readonly source: I
}

/** Upstream Phase: a progress message with its structured code. */
export interface OrganizerPhase {
  readonly text: string
  readonly code: string
  readonly subject: string
  readonly counted: boolean
}

export type OrganizerProgress = (
  n: number,
  total: number,
  phase: OrganizerPhase,
) => void

// ------------------------------------------------------------------ fits

/** Python slice bounds of [start, stop) on a sequence of `length`. */
function pySlice(
  length: number,
  start: number,
  stop: number,
): [number, number] {
  const clamp = (i: number) =>
    i < 0 ? Math.max(0, i + length) : Math.min(i, length)
  const s = clamp(start)
  return [s, Math.max(s, clamp(stop))]
}

function region(
  rows: number,
  cols: number,
  x: number,
  y: number,
  h: number,
  w: number,
): [number, number, number, number] {
  const [y0, y1] = pySlice(rows, y, y + h)
  const [x0, x1] = pySlice(cols, x, x + w)
  if (y1 - y0 !== h || x1 - x0 !== w) {
    throw new RangeError(
      `Grid region ${y1 - y0}x${x1 - x0} does not match footprint ${h}x${w}`,
    )
  }
  return [y0, x0, h, w]
}

const height = (g: OrganizerGrid<unknown>) => g.length
const width = (g: OrganizerGrid<unknown>) => g[0]?.length ?? 0

/**
 * Pattern-copy guard of upstream _pattern_layout().fits: a spot fits when its kernel
 * hits no occupied cell other than cells already claimed by pattern copies (`mine`).
 * On success the footprint is added to a new `mine` grid; inputs are not mutated.
 * Regions follow numpy slicing; a region that does not match the footprint throws.
 */
export function organizerPatternFits(
  occ: OrganizerGrid<number>,
  mine: OrganizerGrid<boolean>,
  shape: OrganizerShape,
  x: number,
  y: number,
): { readonly ok: boolean; readonly mine: OrganizerGrid<boolean> } {
  const kh = height(shape.kernel)
  const kw = width(shape.kernel)
  const [ky, kx] = region(height(occ), width(occ), x, y, kh, kw)
  for (let i = 0; i < kh; i++) {
    for (let j = 0; j < kw; j++) {
      if (
        shape.kernel[i]?.[j] === true &&
        (occ[ky + i]?.[kx + j] ?? 0) > 0 &&
        mine[ky + i]?.[kx + j] !== true
      ) {
        return { ok: false, mine }
      }
    }
  }
  const h = height(shape.raw)
  const w = width(shape.raw)
  const [ry, rx] = region(
    height(mine),
    width(mine),
    x + shape.pad,
    y + shape.pad,
    h,
    w,
  )
  const next = mine.map((row, i) =>
    i < ry || i >= ry + h
      ? row
      : row.map((cell, j) =>
          j >= rx && j < rx + w
            ? cell || shape.raw[i - ry]?.[j - rx] === true
            : cell,
        ),
  )
  return { ok: true, mine: next }
}

// ------------------------------------------------------------- next_spot

/** Upstream fill pattern: (lead item, its center, remaining spots, fits). */
export interface OrganizerFillPattern<I extends OrganizerNestItem, C> {
  readonly lead: I
  readonly center: C
  readonly spots: readonly OrganizerSpot[]
  readonly fits: (spot: OrganizerSpot) => boolean
}

export interface OrganizerNextSpot<I, C> {
  readonly source: I
  readonly center: C
  readonly spot: OrganizerSpot
}

/**
 * Upstream _fill().next_spot: on the lead object's turns, consume pattern spots from
 * `cursor` until one fits. Rejected spots stay consumed, as with the Python iterator.
 * Other objects (or no pattern) leave the cursor unchanged and return null.
 */
export function organizerNextSpot<I extends OrganizerNestItem, C>(
  pattern: OrganizerFillPattern<I, C> | null | undefined,
  cursor: number,
  item: OrganizerNestItem,
): { readonly next: OrganizerNextSpot<I, C> | null; readonly cursor: number } {
  if (pattern && item.objectId === pattern.lead.objectId) {
    let at = cursor
    for (const spot of pattern.spots.slice(cursor)) {
      at++
      if (pattern.fits(spot)) {
        return {
          next: { source: pattern.lead, center: pattern.center, spot },
          cursor: at,
        }
      }
    }
    return { next: null, cursor: Math.max(cursor, pattern.spots.length) }
  }
  return { next: null, cursor }
}

// ------------------------------------------------------------------ fill

export interface OrganizerFillOps {
  /** Best spot for one part on the caller's current occupancy, or null (upstream _try_place). */
  readonly tryPlace: (
    shapes: readonly OrganizerShape[],
    bbox: OrganizerBBox,
  ) => OrganizerSpot | null
  /** Mark the spot occupied in the caller's occupancy; return the grown bbox (upstream _stamp). */
  readonly stamp: (spot: OrganizerSpot, bbox: OrganizerBBox) => OrganizerBBox
}

/**
 * Upstream _fill: add copies round-robin, one object at a time (largest first,
 * one entry per objectId), until no object fits or `limit` copies exist.
 */
export function organizerFill<I extends OrganizerNestItem, C>(
  prepared: readonly OrganizerPrepared<I, C>[],
  bbox: OrganizerBBox,
  ops: OrganizerFillOps,
  options: {
    readonly limit?: number
    readonly pattern?: OrganizerFillPattern<I, C> | null
    readonly progress?: OrganizerProgress | null
  } = {},
): OrganizerCopy<I, C>[] {
  const limit = options.limit ?? ORGANIZER_MAX_COPIES
  const { pattern, progress } = options
  let cursor = 0
  const seen = new Set<number | string>()
  let active: OrganizerPrepared<I, C>[] = []
  for (const entry of prepared) {
    if (!seen.has(entry.item.objectId)) {
      seen.add(entry.item.objectId)
      active.push(entry)
    }
  }
  const copies: OrganizerCopy<I, C>[] = []
  let box = bbox
  while (active.length > 0 && copies.length < limit) {
    const still: OrganizerPrepared<I, C>[] = []
    for (const entry of active) {
      if (copies.length >= limit) break
      progress?.(copies.length, copies.length + active.length, {
        text: `Filling: ${copies.length} copies added`,
        code: 'fill',
        subject: '',
        counted: false,
      })
      const found = organizerNextSpot(pattern, cursor, entry.item)
      cursor = found.cursor
      const source = found.next?.source ?? entry.item
      const center = found.next?.center ?? entry.center
      const best = found.next?.spot ?? ops.tryPlace(entry.shapes, box)
      if (best === null) continue
      box = ops.stamp(best, box)
      const [shape, x, y] = best
      copies.push({ source, shape, x, y, center })
      still.push(entry)
    }
    active = still
  }
  return copies
}

// ------------------------------------------------------------------ nest

export interface OrganizerNestParams {
  readonly center?: boolean
  readonly fill?: boolean
  readonly copies?: number
}

export interface OrganizerLayout<I, C, O> {
  readonly placed: ReadonlyMap<number, OrganizerPlacement<C>>
  readonly failed: readonly I[]
  readonly bbox: OrganizerBBox
  /** Occupancy after the pass (upstream _place's returned grid). */
  readonly occ: O
}

export interface OrganizerNestOps<I extends OrganizerNestItem, C, O> {
  /** Items with equal keys share footprints (upstream _footprint_key). */
  readonly footprintKey: (item: I) => string
  /** Candidate footprints, shapes[0] the current rotation (upstream _shapes). */
  readonly shapes: (item: I) => readonly OrganizerShape[]
  readonly center: (item: I) => C
  /** One greedy pass, in order, on a fresh copy of the blocked grid (upstream _place). */
  readonly place: (
    prepared: readonly OrganizerPrepared<I, C>[],
  ) => OrganizerLayout<I, C, O>
  /** Repeating-pattern alternative, or null (upstream _lattice_layout). */
  readonly latticeLayout: (prepared: readonly OrganizerPrepared<I, C>[]) => {
    readonly placed: ReadonlyMap<number, OrganizerPlacement<C>>
    readonly failed: readonly I[]
    readonly copies: readonly OrganizerCopy<I, C>[]
    readonly bbox: OrganizerBBox
  } | null
  /** Greedy fill on the pass's occupancy (upstream _fill without a pattern). */
  readonly fill: (
    prepared: readonly OrganizerPrepared<I, C>[],
    occ: O,
    bbox: OrganizerBBox,
    limit: number,
  ) => readonly OrganizerCopy<I, C>[]
  /** Shift the layout to the plate's middle when it stays clear (upstream _center_layout). */
  readonly centerLayout: (
    placed: ReadonlyMap<number, OrganizerPlacement<C>>,
    bbox: OrganizerBBox,
    copies: readonly OrganizerCopy<I, C>[],
  ) => {
    readonly placed: ReadonlyMap<number, OrganizerPlacement<C>>
    readonly copies: readonly OrganizerCopy<I, C>[]
  }
}

export interface OrganizerNestResult<I, C> {
  readonly placed: ReadonlyMap<number, OrganizerPlacement<C>>
  readonly failed: readonly I[]
  readonly copies: readonly OrganizerCopy<I, C>[]
}

function footprintArea(shapes: readonly OrganizerShape[]): number {
  const first = shapes[0]
  if (first === undefined) throw new RangeError('Item has no footprints')
  let n = 0
  for (const row of first.raw) for (const cell of row) if (cell) n++
  return n
}

/**
 * Upstream nest(): place items largest-first; retry once with the failed parts first;
 * prefer a lattice layout that places more originals (or as many plus copies); otherwise
 * fill greedily when asked; then centre the layout, including any fill copies.
 */
export function organizerNest<I extends OrganizerNestItem, C, O>(
  items: readonly I[],
  params: OrganizerNestParams,
  ops: OrganizerNestOps<I, C, O>,
  progress?: OrganizerProgress | null,
): OrganizerNestResult<I, C> {
  const center = params.center ?? true
  const fill = params.fill ?? false
  const limit = params.copies ?? ORGANIZER_MAX_COPIES
  const cache = new Map<string, readonly OrganizerShape[]>()
  const keyed = items.map((item, n) => {
    const key = ops.footprintKey(item)
    if (!cache.has(key)) {
      progress?.(n, items.length, {
        text: `Footprint ${item.name}`,
        code: 'footprint',
        subject: item.name,
        counted: true,
      })
      cache.set(key, ops.shapes(item))
    }
    const shapes = cache.get(key) as readonly OrganizerShape[]
    return {
      key,
      area: footprintArea(shapes),
      entry: { item, center: ops.center(item), shapes },
    }
  })
  const sorted = [...keyed].sort((a, b) => b.area - a.area)
  const prepared = sorted.map((k) => k.entry)
  const keys = sorted.map((k) => k.key)

  let { placed, failed, bbox, occ } = ops.place(prepared)
  if (failed.length > 0) {
    const left = new Set<I>(failed)
    const order = [
      ...sorted.filter((k) => left.has(k.entry.item)),
      ...sorted.filter((k) => !left.has(k.entry.item)),
    ]
    if (order.some((k, i) => k.key !== keys[i])) {
      const alt = ops.place(order.map((k) => k.entry))
      if (alt.failed.length < failed.length)
        ({ placed, failed, bbox, occ } = alt)
    }
  }
  let copies: readonly OrganizerCopy<I, C>[] = []
  if (failed.length > 0 || fill) {
    const alt = ops.latticeLayout(prepared)
    if (
      alt &&
      (alt.placed.size > placed.size ||
        (alt.placed.size === placed.size && alt.copies.length > 0))
    ) {
      ;({ placed, failed, copies, bbox } = alt)
    } else if (fill && failed.length === 0) {
      copies = ops.fill(prepared, occ, bbox, limit)
    }
  }
  if (center && placed.size > 0) {
    if (copies.length > 0) {
      const spots = [...placed.values(), ...copies]
      bbox = [
        Math.min(...spots.map((s) => s.x)),
        Math.min(...spots.map((s) => s.y)),
        Math.max(...spots.map((s) => s.x + width(s.shape.kernel))),
        Math.max(...spots.map((s) => s.y + height(s.shape.kernel))),
      ]
    }
    ;({ placed, copies } = ops.centerLayout(placed, bbox, copies))
  }
  return { placed, failed, copies }
}
