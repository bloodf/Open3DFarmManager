// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Modified 2026-12-04: bounded inputs and explicit refusal.

import type {
  HexagonMesh,
  HexagonTriangle,
  HexagonVertex,
} from './embedder-hexagon'

export type VentedBoxResult =
  { ok: true; mesh: HexagonMesh } | { ok: false; reason: string }

/**
 * Return a closed mesh centred on X/Y and extending from z=0 to sz.
 * Dimensions and radius must be finite numbers from 0.001 to 1,000,000;
 * radius must be less than half the shorter side. n defaults to 16 and must
 * be a multiple of four from 4 through 256. flush defaults to false and keeps
 * the -Y face flat when true. Invalid or missing inputs are refused.
 */
export function vented_box_mesh(
  sx: number,
  sy: number,
  sz: number,
  r: number,
  flush = false,
  n = 16,
): VentedBoxResult {
  if (
    ![sx, sy, sz, r].every(
      (v) =>
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v >= 0.001 &&
        v <= 1_000_000,
    ) ||
    r >= Math.min(sx, sy) / 2 ||
    typeof flush !== 'boolean' ||
    !Number.isInteger(n) ||
    n < 4 ||
    n > 256 ||
    n % 4 !== 0
  ) {
    return {
      ok: false,
      reason: 'Invalid dimensions, radius, flush flag, or segment count',
    }
  }

  const hx = sx / 2
  const hy = sy / 2
  const q = n / 4
  const points: [number, number][] = [[0, 0]]
  const ring: number[] = []
  const rect: number[] = []
  const caps: HexagonTriangle[] = []
  const corners: [number, number][] = [
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
    [-hx, -hy],
  ]
  corners.forEach(([cx, cy], k) => {
    const first = !(flush && k === 0)
    const last = !(flush && k === 3)
    const lo = (k - 2) * q + (first ? 0 : 2 * q)
    const hi = (k + 1) * q - (last ? 0 : 2 * q)
    const corner = points.length
    points.push([cx, cy])
    const arc: number[] = []
    for (let i = lo; i <= hi; i++) {
      arc.push(points.length)
      points.push([
        cx + r * Math.cos((2 * Math.PI * i) / n),
        cy + r * Math.sin((2 * Math.PI * i) / n),
      ])
    }
    if (!first) ring.push(corner)
    ring.push(...arc)
    if (!last) ring.push(corner)
    if (first) rect.push(corner + 1)
    rect.push(corner)
    if (last) rect.push(corner + arc.length)
    for (let i = 0; i + 1 < arc.length; i++) {
      caps.push([corner, arc[i]!, arc[i + 1]!])
    }
  })
  rect.forEach((a, i) => caps.push([0, a, rect[(i + 1) % rect.length]!]))
  const m = points.length
  const vertices: HexagonVertex[] = [
    ...points.map(([x, y]): HexagonVertex => [x, y, 0]),
    ...points.map(([x, y]): HexagonVertex => [x, y, sz]),
  ]
  const triangles: HexagonTriangle[] = [
    ...caps.map(([a, b, c]): HexagonTriangle => [a, c, b]),
    ...caps.map(([a, b, c]): HexagonTriangle => [m + a, m + b, m + c]),
  ]
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!
    triangles.push([a, b, m + b], [a, m + b, m + a])
  })
  return { ok: true, mesh: [vertices, triangles] }
}
