// SPDX-License-Identifier: GPL-3.0
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export interface FridgeInsert {
  readonly shape: 'disc' | 'block'
  readonly l: number
  readonly w: number
  readonly t: number
}
export type FridgePoint = readonly [number, number, number]
export interface FridgeTriangle {
  readonly corners: readonly [FridgePoint, FridgePoint, FridgePoint]
  readonly areaMm2: number
}
export type FridgeTarget = readonly [number, number]

function finite(...values: number[]): void {
  if (values.some((value) => !Number.isFinite(value)))
    throw new RangeError('Expected finite numbers')
}

function checkInsert(insert: FridgeInsert): void {
  finite(insert.l, insert.w, insert.t)
  if (Math.min(insert.l, insert.w, insert.t) <= 0)
    throw new RangeError('Insert dimensions must be positive millimetres')
}

/** Returns [count, shear hold per magnet in N, required hold in N].
 * Estimates only; the upstream model is uncalibrated, with no hardware guarantee.
 */
export function requiredFridgeMagnets({
  volumeMm3,
  zComMm,
  spanMm,
  insert,
  coverMm,
  infillPct = 15,
  grade = 'N35',
  surface = 'steel',
  densityGcm3 = 1.24,
}: {
  volumeMm3: number
  zComMm: number
  spanMm: number
  insert: FridgeInsert
  coverMm: number
  infillPct?: number
  grade?: string
  surface?: string
  densityGcm3?: number
}): readonly [number, number, number] {
  checkInsert(insert)
  finite(volumeMm3, zComMm, spanMm, coverMm, infillPct, densityGcm3)
  const fill = Math.min(1, Math.max(0.15, infillPct / 100 + 0.2))
  const massKg =
    ((Math.max(0, volumeMm3) / 1000) * Math.max(0.2, densityGcm3) * fill) / 1000
  const peel = 1 + (0.5 * Math.max(0, zComMm)) / Math.max(10, spanMm)
  const required = 2.5 * (massKg * 9.81) * peel
  const area =
    insert.shape === 'disc'
      ? Math.PI * (insert.l * 0.5) ** 2
      : insert.l * insert.w
  const radius = Math.sqrt(area / Math.PI)
  const gap = Math.max(0, coverMm) + 0.15
  const relative =
    (gap + insert.t) / Math.hypot(gap + insert.t, radius) -
    gap / Math.hypot(gap, radius)
  const grades: Readonly<Record<string, number>> = {
    N35: 1,
    N42: 1.18,
    N52: 1.42,
    ferrite: 0.16,
  }
  const surfaces: Readonly<Record<string, number>> = {
    steel: 1,
    stainless: 0.45,
    board: 0.3,
  }
  const hold = Math.max(
    1e-6,
    0.22 *
      (0.58 *
        area *
        relative ** 2 *
        (Object.hasOwn(grades, grade) ? (grades[grade] ?? 1) : 1) *
        (Object.hasOwn(surfaces, surface) ? (surfaces[surface] ?? 1) : 1)),
  )
  const count = Math.max(1, Math.ceil(required / hold))
  finite(count, hold, required)
  if (!Number.isSafeInteger(count))
    throw new RangeError('Count exceeds safe integer range')
  return [count, hold, required]
}

function prime(n: number): boolean {
  if (n < 2) return false
  for (let d = 2; d <= Math.floor(Math.sqrt(n)); d++)
    if (n % d === 0) return false
  return true
}

function grid(
  count: number,
  maxCols: number,
  maxRows: number,
  sx: number,
  sy: number,
): readonly [number, number] | null {
  let best: readonly [number, number] | null = null
  let bestScore = 1e18
  const aspect = sx / Math.max(1, sy)
  for (let rows = 1; rows <= Math.min(count, maxRows); rows++) {
    if (count % rows !== 0) continue
    const cols = count / rows
    if (cols > maxCols) continue
    const score = Math.abs(Math.log(cols / rows / aspect))
    if (score < bestScore) {
      best = [cols, rows]
      bestScore = score
    }
  }
  return best
}

/** Millimetre target centres, row-major, using the footprint bounds and supplied triangle areas.
 * Allocation/work is bounded to 10,000 targets; invalid geometry and nonfinite inputs throw.
 * Numeric counts truncate toward zero, including upstream's centre fallback for counts <= 0.
 */
export function fridgeTargets({
  downTris,
  insert,
  xyClearance,
  rawCount = 'auto',
  spread = 0.28,
  neededCount = 1,
}: {
  downTris: readonly FridgeTriangle[]
  insert: FridgeInsert
  xyClearance: number
  rawCount?: number | 'auto' | null
  spread?: number
  neededCount?: number
}): FridgeTarget[] {
  checkInsert(insert)
  finite(xyClearance, spread, neededCount)
  if (!downTris.length || downTris.length > 100000)
    throw new RangeError('Expected 1 to 100000 triangles')
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    area = 0
  for (const tri of downTris) {
    finite(tri.areaMm2)
    if (tri.areaMm2 < 0)
      throw new RangeError('Triangle area must be nonnegative')
    area += tri.areaMm2
    for (const [x, y, z] of tri.corners) {
      finite(x, y, z)
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  const sx = Math.max(1, maxX - minX),
    sy = Math.max(1, maxY - minY)
  const cx = 0.5 * (minX + maxX),
    cy = 0.5 * (minY + maxY)
  const radius = 0.5 * Math.max(insert.l, insert.w) + xyClearance
  const margin = radius + 1.2,
    sep = Math.max(12, 4.4 * radius)
  const maxCols =
    sx < sep + 2 * margin ? 1 : 1 + Math.floor((sx - 2 * margin) / sep)
  const maxRows =
    sy < sep + 2 * margin ? 1 : 1 + Math.floor((sy - 2 * margin) / sep)
  const maxFit = maxCols * maxRows
  finite(sx, sy, cx, cy, area, radius, maxFit)
  if (maxFit > 10000 || Math.abs(neededCount) > 10000)
    throw new RangeError('Target capacity exceeds 10000')
  let count: number, dims: readonly [number, number] | null
  if (rawCount === 'auto' || rawCount === null) {
    const footprint =
      area >= 2200 && maxCols >= 2 && maxRows >= 2
        ? 4
        : (area >= 480 || Math.max(sx, sy) >= 1.35 * sep) &&
            Math.max(maxCols, maxRows) >= 2
          ? 2
          : 1
    let n = Math.max(footprint, Math.trunc(neededCount))
    if (n >= 3 && prime(n)) n++
    count = Math.min(maxFit, n)
    dims = grid(count, maxCols, maxRows, sx, sy)
    while (dims === null && count < maxFit) {
      count++
      if (count >= 3 && prime(count)) continue
      dims = grid(count, maxCols, maxRows, sx, sy)
    }
    if (dims === null) {
      dims = [maxCols, maxRows]
      count = maxFit
    }
  } else {
    finite(rawCount)
    if (Math.abs(rawCount) > 10000)
      throw new RangeError('Target count exceeds 10000')
    count = Math.trunc(rawCount)
    dims =
      count === 3
        ? null
        : grid(
            count,
            Math.max(count, maxCols),
            Math.max(count, maxRows),
            sx,
            sy,
          )
  }
  const dx = Math.max(0, 0.5 * sx - margin),
    dy = Math.max(0, 0.5 * sy - margin)
  const offset = (max: number, half: number, span: number) =>
    Math.min(max, Math.max(max >= half ? half : max, spread * span))
  if (count === 3 && dims === null) {
    const ox = offset(dx, 0.5 * sep, sx),
      oy = offset(dy, 0.5 * sep, sy)
    return sx >= sy
      ? [
          [cx - ox, cy - 0.85 * oy],
          [cx + ox, cy - 0.85 * oy],
          [cx, cy + 0.9 * oy],
        ]
      : [
          [cx - 0.85 * ox, cy - oy],
          [cx - 0.85 * ox, cy + oy],
          [cx + 0.9 * ox, cy],
        ]
  }
  const [cols, rows] = dims ?? [1, 1]
  const axis = (n: number, centre: number, max: number, span: number) => {
    if (n <= 1) return [centre]
    const off = offset(max, 0.5 * (n - 1) * sep, span)
    return Array.from(
      { length: n },
      (_, i) => centre - off + (2 * off * i) / (n - 1),
    )
  }
  const gx = axis(cols, cx, dx, sx),
    gy = axis(rows, cy, dy, sy)
  return gy.flatMap((y) => gx.map((x): FridgeTarget => [x, y]))
}
