// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** Row-major homogeneous matrix, mapping object coordinates in millimetres. */
export type Matrix4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]
export type Point2 = readonly [number, number]
export type BedBounds = readonly [Point2, Point2]

export interface LayerState {
  readonly profile: boolean
  readonly objects: ReadonlyMap<string, { readonly index: number }>
  readonly ranges: ReadonlySet<number>
}

/** An unknown object is an error unless the global profile already answers the query. */
export function variableLayers(state: LayerState, objectId: string): boolean {
  if (state.profile) return true
  const object = state.objects.get(objectId)
  if (!object) throw new Error(`Unknown object: ${objectId}`)
  return state.ranges.has(object.index)
}

export class PlateOriginError extends Error {
  readonly code = 'no_bed'
  readonly detail = 'the printable area is unknown; plates cannot be told apart'

  constructor() {
    super('the printable area is unknown; plates cannot be told apart')
    this.name = 'PlateOriginError'
  }
}

function roundSix(value: number): number {
  const scaled = value * 1_000_000
  // Exact halfway values are binary fractions with at most seven fractional bits.
  if (Number.isInteger(value * 128) && Math.abs(scaled % 1) === 0.5) {
    const lower = Math.floor(scaled)
    return (lower % 2 === 0 ? lower : lower + 1) / 1_000_000
  }
  return Number(value.toFixed(6))
}

/** Plate grid offsets in millimetres. Plate numbers at or below one use the origin. */
export function plateOrigin(
  plate: number,
  plateCount: number,
  bed: BedBounds | null,
): Point2 {
  if (plate <= 1) return [0, 0]
  if (bed === null) throw new PlateOriginError()
  const cols = Math.max(1, Math.ceil(Math.sqrt(plateCount)))
  const row = Math.floor((plate - 1) / cols)
  const col = plate - 1 - row * cols
  const [[x0, y0], [x1, y1]] = bed
  return [roundSix(col * (x1 - x0) * 1.2), roundSix(-row * (y1 - y0) * 1.2)]
}

/** Convert a build item's object-to-project matrix to an object-to-plate matrix. */
export function toPlate(
  item: { readonly plate: number | null; readonly transform: Matrix4 },
  plateCount: number,
  bed: BedBounds | null,
): Matrix4 {
  const [ox, oy] = plateOrigin(item.plate || 1, plateCount, bed)
  const m = item.transform
  return [
    m[0] - ox * m[12],
    m[1] - ox * m[13],
    m[2] - ox * m[14],
    m[3] - ox * m[15],
    m[4] - oy * m[12],
    m[5] - oy * m[13],
    m[6] - oy * m[14],
    m[7] - oy * m[15],
    m[8],
    m[9],
    m[10],
    m[11],
    m[12],
    m[13],
    m[14],
    m[15],
  ]
}
