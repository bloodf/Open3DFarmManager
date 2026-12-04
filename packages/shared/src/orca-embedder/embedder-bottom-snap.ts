// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export type Point3 = readonly [number, number, number]
export type Triangle = readonly [Point3, Point3, Point3]
export type MeshPart = readonly [number, readonly number[], readonly number[]]
export type BottomTriangle = readonly [number, number, Triangle, number]
export type SnapResult = readonly [number, number, Point3]

const sub = (a: Point3, b: Point3): Point3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
]
const dot = (a: Point3, b: Point3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Point3, b: Point3): Point3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
function normalize(v: Point3): Point3 {
  const length = Math.hypot(...v)
  if (!Number.isFinite(length) || length < 1e-12)
    throw new Error('zero-length or invalid vector')
  return [v[0] / length, v[1] / length, v[2] / length]
}
function corners(
  pos: readonly number[],
  idx: readonly number[],
  tri: number,
): Triangle {
  const point = (offset: number): Point3 => {
    const index = idx[3 * tri + offset]
    if (
      index === undefined ||
      !Number.isInteger(index) ||
      index < 0 ||
      3 * index + 2 >= pos.length
    )
      throw new RangeError('invalid mesh index')
    const x = pos[3 * index],
      y = pos[3 * index + 1],
      z = pos[3 * index + 2]
    if (
      x === undefined ||
      y === undefined ||
      z === undefined ||
      ![x, y, z].every(Number.isFinite)
    )
      throw new RangeError('invalid mesh position')
    return [x, y, z]
  }
  return [point(0), point(1), point(2)]
}
const normal = (cs: Triangle): Point3 =>
  normalize(cross(sub(cs[1], cs[0]), sub(cs[2], cs[0])))
export function tilt(vector: Point3): 'flat' | 'side' | 'tilted' {
  const nz = Math.abs(normalize(vector)[2])
  if (nz >= Math.cos((5 * Math.PI) / 180)) return 'flat'
  if (nz <= Math.sin((5 * Math.PI) / 180)) return 'side'
  return 'tilted'
}
export function bottomTriangles(parts: readonly MeshPart[]): BottomTriangle[] {
  if (!parts.length) return []
  let minZ = Infinity
  for (const [, pos] of parts) {
    if (pos.length < 3 || pos.length % 3 !== 0 || !pos.every(Number.isFinite))
      throw new RangeError('invalid mesh positions')
    for (let i = 2; i < pos.length; i += 3) {
      const z = pos[i]
      if (z !== undefined) minZ = Math.min(minZ, z)
    }
  }
  function scan(
    tolerance: number,
    maxNz: number,
    all: boolean,
  ): BottomTriangle[] {
    const result: BottomTriangle[] = []
    for (const [part, pos, idx] of parts) {
      for (let t = 0; t < Math.floor(idx.length / 3); t++) {
        const cs = corners(pos, idx, t)
        if (
          !(all
            ? cs.every((c) => Math.abs(c[2] - minZ) <= tolerance)
            : cs.some((c) => c[2] <= minZ + tolerance))
        )
          continue
        let n: Point3
        try {
          n = normal(cs)
        } catch {
          continue
        }
        if (n[2] > maxNz) continue
        const area =
          Math.abs(
            (cs[1][0] - cs[0][0]) * (cs[2][1] - cs[0][1]) -
              (cs[1][1] - cs[0][1]) * (cs[2][0] - cs[0][0]),
          ) / 2
        if (area > 1e-4 || !all) result.push([part, t, cs, all ? area : 1])
      }
    }
    return result
  }
  const flat = scan(0.25, -0.92, true)
  return flat.length ? flat : scan(1.5, -0.75, false)
}
function rounded(v: number, places: number): number {
  const factor = 10 ** places
  const scaled = v * factor
  const floor = Math.floor(scaled)
  const remainder = scaled - floor
  return (
    (remainder === 0.5
      ? floor % 2 === 0
        ? floor
        : floor + 1
      : Math.round(scaled)) / factor
  )
}
export function snapToBottom(
  tx: number,
  ty: number,
  triangles: readonly BottomTriangle[],
  margin = 0,
): SnapResult | null {
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(margin))
    throw new RangeError('invalid target')
  if (!triangles.length) return null
  let best: SnapResult | null = null
  let bestDistance = 1e18
  for (const [part, tri, cs] of triangles) {
    const [a, b, c] = cs
    const z = rounded((a[2] + b[2] + c[2]) / 3, 6)
    const d = (p: Point3, q: Point3) =>
      (tx - q[0]) * (p[1] - q[1]) - (p[0] - q[0]) * (ty - q[1])
    const ds = [d(a, b), d(b, c), d(c, a)]
    if (!(ds.some((v) => v < -1e-4) && ds.some((v) => v > 1e-4)))
      return [part, tri, [rounded(tx, 6), rounded(ty, 6), z]]
    const cx = (a[0] + b[0] + c[0]) / 3,
      cy = (a[1] + b[1] + c[1]) / 3
    const candidates: [number, number][] = [[cx, cy]]
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const dx = q[0] - p[0],
        dy = q[1] - p[1],
        length = dx * dx + dy * dy
      const t =
        length <= 1e-12
          ? 0
          : Math.max(
              0,
              Math.min(1, ((tx - p[0]) * dx + (ty - p[1]) * dy) / length),
            )
      const x = p[0] + t * dx,
        y = p[1] + t * dy,
        distance = Math.hypot(cx - x, cy - y)
      const pull =
        distance > 1e-6
          ? Math.min(
              0.95,
              Math.max(0.08, Math.min(distance, margin) / distance),
            )
          : 0.08
      candidates.push([x + pull * (cx - x), y + pull * (cy - y)])
    }
    for (const [x, y] of candidates) {
      const distance = Math.hypot(x - tx, y - ty)
      if (distance < bestDistance) {
        bestDistance = distance
        best = [part, tri, [rounded(x, 6), rounded(y, 6), z]]
      }
    }
  }
  return best
}
export function faceCentre(
  pos: readonly number[],
  idx: readonly number[],
  tri: number,
  vector: Point3,
  dist = 1e-3,
  cosTol = 1 - 1e-4,
): Point3 | null {
  const n = normalize(vector),
    plane = dot(n, corners(pos, idx, tri)[0])
  const flat = new Map<number, Triangle>(),
    edges = new Map<string, number[]>()
  const keys = (cs: Triangle): string[] =>
    cs.map((p) => p.map((v) => rounded(v, 4)).join(','))
  const edgeKeys = (cs: Triangle): string[] => {
    const k = keys(cs)
    return [
      [k[0], k[1]],
      [k[1], k[2]],
      [k[2], k[0]],
    ].map((e) => e.sort().join('|'))
  }
  for (let k = 0; k < Math.floor(idx.length / 3); k++) {
    const cs = corners(pos, idx, k)
    if (cs.some((c) => Math.abs(dot(n, c) - plane) > dist)) continue
    let nk: Point3
    try {
      nk = normal(cs)
    } catch {
      continue
    }
    if (dot(nk, n) < cosTol) continue
    flat.set(k, cs)
    for (const edge of edgeKeys(cs))
      edges.set(edge, [...(edges.get(edge) ?? []), k])
  }
  if (!flat.has(tri)) return null
  const face = new Set([tri]),
    todo = [tri]
  while (todo.length) {
    const current = todo.pop()
    if (current === undefined) break
    const cs = flat.get(current)
    if (!cs) continue
    for (const edge of edgeKeys(cs))
      for (const k of edges.get(edge) ?? [])
        if (!face.has(k)) {
          face.add(k)
          todo.push(k)
        }
  }
  let total = 0,
    x = 0,
    y = 0,
    z = 0
  for (const k of face) {
    const cs = flat.get(k)
    if (!cs) continue
    const [a, b, c] = cs,
      area = Math.hypot(...cross(sub(b, a), sub(c, a))) / 2
    total += area
    x += (area * (a[0] + b[0] + c[0])) / 3
    y += (area * (a[1] + b[1] + c[1])) / 3
    z += (area * (a[2] + b[2] + c[2])) / 3
  }
  const centre: Point3 = [x / total, y / total, z / total]
  for (const k of face) {
    const cs = flat.get(k)
    if (
      cs &&
      (
        [
          [cs[0], cs[1]],
          [cs[1], cs[2]],
          [cs[2], cs[0]],
        ] as const
      ).every(([p, q]) => dot(n, cross(sub(q, p), sub(centre, p))) >= -1e-6)
    )
      return centre
  }
  return null
}
