// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** Coordinates, dimensions and clearances are in millimetres; spin is in degrees. */
export type Vector3 = readonly [number, number, number]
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
export interface Insert {
  readonly shape: string
  readonly l: number
  readonly w: number
  readonly t: number
}
export interface Grid {
  readonly first: number
  readonly height: number
}
export interface Context {
  readonly grid: Grid
  readonly xyClearance?: number
  readonly zClearance?: number
  readonly block?: string | null
  readonly instancesRigid?: boolean
}
export interface Request {
  readonly insert: Insert
  readonly mode: string
  readonly point: Vector3
  readonly normal: Vector3
  readonly spin?: number
  readonly cover?: number
  readonly shape?: string | null
  readonly polarity?: string | null
}
export type Shape = 'circle' | 'hexagon' | 'square' | 'rectangle' | 'slot'
export interface Pocket {
  readonly insert: Insert
  readonly mode: 'open' | 'embedded'
  readonly face: 'top' | 'bottom' | 'side' | 'tilted'
  readonly shape: Shape
  readonly size: Vector3
  readonly transform: Matrix4
  readonly floor: number | null
  readonly top: number | null
  readonly pauseZ: number | null
  readonly cover: number | null
  readonly warnings: readonly string[]
  readonly turned: boolean
  readonly polarity: string | null
}
export class Blocked extends Error {
  constructor(
    readonly code: string,
    readonly detail = '',
  ) {
    super(detail || code)
    this.name = 'Blocked'
  }
}
const EPS = 1e-6
function validateGrid(grid: Grid): void {
  if (!(
    grid.first > 0 &&
    grid.height > 0 &&
    Number.isFinite(grid.first + grid.height)
  ))
    throw new Error('layer heights must be positive')
}
// Round the exact binary float to six decimal places, matching Python's ties-to-even rule.
export function round6(value: number): number {
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) >= 1e16)
    return value
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(value))
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n)
  const shift = (exponent === 0 ? -1022 : exponent - 1023) - 52
  const scaled = significand * 1_000_000n
  let rounded: bigint
  if (shift >= 0) rounded = scaled << BigInt(shift)
  else {
    const divisor = 1n << BigInt(-shift)
    const quotient = scaled / divisor
    const remainder = scaled % divisor
    rounded =
      quotient +
      (remainder * 2n > divisor ||
      (remainder * 2n === divisor && quotient % 2n !== 0n)
        ? 1n
        : 0n)
  }
  return (value < 0 ? -1 : 1) * (Number(rounded) / 1e6)
}
export function checkPause(z: number, grid: Grid): void {
  if (z < grid.first + grid.height - EPS)
    throw new Blocked(
      'pause_too_low',
      'the pause would come before the second layer',
    )
}
export function top(grid: Grid, k: number): number {
  validateGrid(grid)
  return round6(grid.first + k * grid.height)
}
export function snapDown(grid: Grid, z: number): number {
  validateGrid(grid)
  return z < grid.first - EPS
    ? 0
    : top(grid, Math.floor((z - grid.first) / grid.height + EPS))
}
export function snapUp(grid: Grid, z: number): number {
  validateGrid(grid)
  if (z <= EPS) return 0
  if (z <= grid.first + EPS) return round6(grid.first)
  return top(grid, Math.ceil((z - grid.first) / grid.height - EPS))
}
function normalize(v: Vector3): Vector3 {
  const length = Math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
  if (length < 1e-12) throw new Error('zero-length vector')
  return [v[0] / length, v[1] / length, v[2] / length]
}
function frame(origin: Vector3, axis: Vector3, spin: number): Matrix4 {
  const z = normalize(axis)
  const h: Vector3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const d = h[0] * z[0] + h[1] * z[1] + h[2] * z[2]
  const x = normalize([h[0] - d * z[0], h[1] - d * z[1], h[2] - d * z[2]])
  const y: Vector3 = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ]
  const c = Math.cos((spin * Math.PI) / 180),
    s = Math.sin((spin * Math.PI) / 180)
  return [
    c * x[0] + s * y[0],
    -s * x[0] + c * y[0],
    z[0],
    origin[0],
    c * x[1] + s * y[1],
    -s * x[1] + c * y[1],
    z[1],
    origin[1],
    c * x[2] + s * y[2],
    -s * x[2] + c * y[2],
    z[2],
    origin[2],
    0,
    0,
    0,
    1,
  ]
}
function flats(l: number, w: number): readonly [number, number] {
  return [
    Math.max(w, (Math.sqrt(3) * l + w) / 2),
    Math.max(l, (l + Math.sqrt(3) * w) / 2),
  ]
}
function shapeFor(req: Request): Exclude<Shape, 'slot'> {
  const shape =
    req.shape ?? (req.insert.shape === 'disc' ? 'hexagon' : 'rectangle')
  if (
    shape === 'circle' ||
    shape === 'hexagon' ||
    shape === 'square' ||
    shape === 'rectangle'
  )
    return shape
  throw new Blocked('bad_shape', String(shape))
}
function fit(
  ins: Insert,
  shape: Exclude<Shape, 'slot'>,
  c: number,
): readonly [number, number] {
  const l = ins.l + 2 * c,
    w = ins.w + 2 * c
  if (shape === 'rectangle') return [l, w]
  const d =
    shape === 'circle'
      ? ins.shape === 'disc'
        ? l
        : Math.hypot(l, w)
      : shape === 'hexagon'
        ? ins.shape === 'disc'
          ? l
          : Math.min(...flats(l, w))
        : Math.max(l, w)
  return [d, d]
}
function turned(ins: Insert, shape: Shape, c: number): boolean {
  const [a, b] = flats(ins.l + 2 * c, ins.w + 2 * c)
  return shape === 'hexagon' && ins.shape !== 'disc' && b < a
}
function cavity(floor: number, ceiling: number): readonly [number, number] {
  if (floor < -EPS)
    throw new Blocked('below_bed', 'the pocket would reach below the bed')
  if (floor < EPS)
    throw new Blocked('no_floor', 'no printed layer would sit under the pocket')
  return [floor, ceiling]
}
export function plan(req: Request, ctx: Context): Pocket {
  validateGrid(ctx.grid)
  if (req.mode !== 'open' && req.mode !== 'embedded')
    throw new Blocked('bad_mode', String(req.mode))
  if (ctx.instancesRigid === false)
    throw new Blocked(
      'instances_differ',
      'the copies of this object differ by more than a turn about Z',
    )
  const n = normalize(req.normal),
    nz = Math.abs(n[2])
  const kind =
    nz >= Math.cos((5 * Math.PI) / 180)
      ? 'flat'
      : nz <= Math.sin((5 * Math.PI) / 180)
        ? 'side'
        : 'tilted'
  const face = kind === 'flat' ? (req.normal[2] > 0 ? 'top' : 'bottom') : kind
  const xy = ctx.xyClearance ?? 0.2,
    zc = ctx.zClearance ?? 0.2,
    spin = req.spin ?? 0,
    requestedCover = req.cover ?? 1
  const base = {
    insert: req.insert,
    polarity: req.polarity ?? null,
    warnings: [] as readonly string[],
  }
  if (req.mode === 'open') {
    const shape = shapeFor(req),
      [sx, sy] = fit(req.insert, shape, xy),
      depth = req.insert.t + zc
    const origin: Vector3 = [
      req.point[0] - depth * n[0],
      req.point[1] - depth * n[1],
      req.point[2] - depth * n[2],
    ]
    return {
      ...base,
      mode: 'open',
      face,
      shape,
      size: [sx, sy, depth + 1],
      transform: frame(origin, n, spin),
      floor: null,
      top: null,
      pauseZ: null,
      cover: null,
      turned: turned(req.insert, shape, xy),
    }
  }
  if (kind === 'tilted') throw new Blocked('tilted_face')
  if (ctx.block) throw new Blocked(ctx.block)
  let floor: number,
    ceiling: number,
    cover: number,
    shape: Shape,
    size: Vector3,
    transform: Matrix4
  if (kind === 'flat') {
    const height = req.insert.t + zc,
      z = req.point[2]
    if (face === 'top') {
      if (z - requestedCover - height < -EPS)
        throw new Blocked('below_bed', 'the pocket would reach below the bed')
      ceiling = snapDown(ctx.grid, z - requestedCover)
      ;[floor, ceiling] = cavity(snapDown(ctx.grid, ceiling - height), ceiling)
    } else {
      floor = snapUp(ctx.grid, z + requestedCover)
      ;[floor, ceiling] = cavity(floor, snapUp(ctx.grid, floor + height))
    }
    cover = round6(face === 'top' ? z - ceiling : floor - z)
    shape = shapeFor(req)
    const [sx, sy] = fit(req.insert, shape, xy)
    size = [sx, sy, ceiling - floor]
    transform = frame([req.point[0], req.point[1], floor], [0, 0, 1], spin)
  } else {
    shapeFor(req)
    const nh = normalize([req.normal[0], req.normal[1], 0])
    const width = req.insert.l + 2 * xy,
      depth = req.insert.t + 2 * xy,
      height = (req.insert.shape === 'disc' ? req.insert.l : req.insert.w) + zc
    const nominal = req.point[2] - height / 2
    if (nominal < -EPS)
      throw new Blocked('below_bed', 'the pocket would reach below the bed')
    floor = snapDown(ctx.grid, nominal)
    ;[floor, ceiling] = cavity(floor, snapUp(ctx.grid, floor + height))
    const back = requestedCover + depth / 2
    transform = frame(
      [req.point[0] - nh[0] * back, req.point[1] - nh[1] * back, floor],
      [0, 0, 1],
      (Math.atan2(nh[0], -nh[1]) * 180) / Math.PI,
    )
    shape = 'slot'
    size = [width, depth, ceiling - floor]
    cover = requestedCover
  }
  const pauseZ = round6(ceiling + ctx.grid.height)
  checkPause(pauseZ, ctx.grid)
  const limit = face === 'side' ? 0.8 : 2 * ctx.grid.height
  return {
    ...base,
    mode: 'embedded',
    face,
    shape,
    size,
    transform,
    floor,
    top: ceiling,
    pauseZ,
    cover,
    warnings: cover < limit - EPS ? ['thin_cover'] : [],
    turned: turned(req.insert, shape, xy),
  }
}
