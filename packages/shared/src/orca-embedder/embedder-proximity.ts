// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** All positions, sizes, and heights are in millimetres in the plate frame. */
export type Point3 = readonly [number, number, number]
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
export type PocketShape = 'circle' | 'hexagon' | 'square' | 'rectangle' | 'slot'
export type Pocket = {
  readonly insert: { readonly kind: string }
  readonly shape: PocketShape
  readonly size: Point3
  readonly transform: Matrix4
  readonly turned: boolean
} & (
  | {
      readonly mode: 'open'
      readonly face: 'top' | 'bottom' | 'side' | 'tilted'
    }
  | {
      readonly mode: 'embedded'
      readonly face: 'top' | 'bottom' | 'side' | 'tilted'
      readonly floor: number
      readonly top: number
    }
)
export type ProximityWarning = readonly ['nfc_near_magnet', number, number]
export type Triangle = readonly [number, number, number]
export type Mesh = {
  readonly vertices: readonly Point3[]
  readonly triangles: readonly Triangle[]
}

const INSET = 0.05
function apply(m: Matrix4, x: number, y: number): Point3 {
  return [
    m[0] * x + m[1] * y + m[3],
    m[4] * x + m[5] * y + m[7],
    m[8] * x + m[9] * y + m[11],
  ]
}
function ventRadius(p: Pocket): number {
  return Math.min(0.5, 0.45 * Math.min(p.size[0], p.size[1]))
}
function validate(p: Pocket): void {
  if (
    !p.size.every((n) => Number.isFinite(n) && n > 0) ||
    !p.transform.every(Number.isFinite) ||
    (p.mode === 'embedded' &&
      (!Number.isFinite(p.floor) ||
        !Number.isFinite(p.top) ||
        p.top <= p.floor))
  )
    throw new RangeError('Invalid pocket geometry')
}
function outer(p: Pocket): readonly [number, number] {
  const [sx, sy] = p.size
  if (p.shape === 'hexagon') {
    const corners = sx / Math.cos(Math.PI / 6)
    return p.turned ? [sx, corners] : [corners, sx]
  }
  const r = ventRadius(p)
  return [sx + 2 * r, sy + (p.shape === 'slot' ? r : 2 * r)]
}
export function proximityWarnings(
  pockets: readonly Pocket[],
): readonly ProximityWarning[] {
  pockets.forEach(validate)
  const warnings: ProximityWarning[] = []
  for (let i = 0; i < pockets.length; i++) {
    const a = pockets[i]
    if (!a) continue
    for (let j = i + 1; j < pockets.length; j++) {
      const b = pockets[j]
      if (!b) continue
      if (!(
        (a.insert.kind === 'magnet' && b.insert.kind === 'nfc') ||
        (a.insert.kind === 'nfc' && b.insert.kind === 'magnet')
      ))
        continue
      const ca = apply(a.transform, 0, 0),
        cb = apply(b.transform, 0, 0)
      const ra =
        a.shape === 'circle' ? a.size[0] / 2 : Math.hypot(...outer(a)) / 2
      const rb =
        b.shape === 'circle' ? b.size[0] / 2 : Math.hypot(...outer(b)) / 2
      if (
        Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]) - ra - rb <
        10
      )
        warnings.push(['nfc_near_magnet', i, j])
    }
  }
  return warnings
}
function rim(p: Pocket): readonly (readonly [number, number])[] {
  const [sx, sy] = p.size
  if (p.shape === 'circle')
    return Array.from({ length: 12 }, (_, k) => [
      (sx / 2 - INSET) * Math.cos((k * Math.PI) / 6),
      (sx / 2 - INSET) * Math.sin((k * Math.PI) / 6),
    ])
  if (p.shape === 'hexagon')
    return Array.from({ length: 12 }, (_, k) => {
      const radii = [sx / Math.cos(Math.PI / 6) / 2 - INSET, sx / 2 - INSET]
      const r = radii[(k + (p.turned ? 1 : 0)) % 2] ?? 0
      return [r * Math.cos((k * Math.PI) / 6), r * Math.sin((k * Math.PI) / 6)]
    })
  const hx = sx / 2,
    hy = sy / 2,
    r = ventRadius(p) - INSET
  const out: [number, number][] = [
    [hx - INSET, 0],
    [INSET - hx, 0],
    [0, hy - INSET],
    [0, INSET - hy],
  ]
  for (const [gx, gy] of [
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ] as const) {
    const reach =
      p.shape === 'slot' && gy < 0
        ? [[gx * r, INSET]]
        : [
            [gx * r, 0],
            [0, gy * r],
            [gx * r * Math.sqrt(0.5), gy * r * Math.sqrt(0.5)],
          ]
    for (const [dx = 0, dy = 0] of reach) out.push([gx * hx + dx, gy * hy + dy])
  }
  return out
}
export function breaksSurface(p: Pocket, mesh: Mesh): boolean {
  validate(p)
  if (p.mode === 'open') return false
  if (
    !mesh.vertices.every((v) => v.length === 3 && v.every(Number.isFinite)) ||
    !mesh.triangles.every(
      (t) =>
        t.length === 3 &&
        t.every(
          (i) => Number.isInteger(i) && i >= 0 && i < mesh.vertices.length,
        ),
    )
  )
    throw new RangeError('Invalid mesh')
  const corners = [-p.size[0], p.size[0]].flatMap((x) =>
    [-p.size[1], p.size[1]].map((y) => apply(p.transform, x, y)),
  )
  const x0 = Math.min(...corners.map((c) => c[0])),
    x1 = Math.max(...corners.map((c) => c[0]))
  const y0 = Math.min(...corners.map((c) => c[1])),
    y1 = Math.max(...corners.map((c) => c[1]))
  const tris = mesh.triangles.flatMap(([ia, ib, ic]) => {
    const a = mesh.vertices[ia],
      b = mesh.vertices[ib],
      c = mesh.vertices[ic]
    if (!a || !b || !c) return []
    const minx = Math.min(a[0], b[0], c[0]),
      maxx = Math.max(a[0], b[0], c[0])
    const miny = Math.min(a[1], b[1], c[1]),
      maxy = Math.max(a[1], b[1], c[1])
    const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    return maxx < x0 ||
      minx > x1 ||
      maxy < y0 ||
      miny > y1 ||
      Math.abs(d) < 1e-12
      ? []
      : [{ a, b, c, minx, maxx, miny, maxy, d }]
  })
  const heights =
    p.face === 'side'
      ? [p.floor + INSET, p.top - INSET]
      : [(p.floor + p.top) / 2, p.top + INSET, p.floor - INSET]
  for (const [px, py] of [[0, 0] as const, ...rim(p)]) {
    const point = apply(p.transform, px, py),
      x = point[0] + 1.7e-4,
      y = point[1] + 1.7e-4
    const crossings: number[] = []
    for (const { a, b, c, minx, maxx, miny, maxy, d } of tris) {
      if (x < minx || x > maxx || y < miny || y > maxy) continue
      const u = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / d
      const v = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / d
      if (u >= 0 && v >= 0 && 1 - u - v >= 0)
        crossings.push(u * a[2] + v * b[2] + (1 - u - v) * c[2])
    }
    if (!heights.every((z) => crossings.filter((c) => c > z).length % 2 === 1))
      return true
  }
  return false
}
