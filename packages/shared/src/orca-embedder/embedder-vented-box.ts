// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export type VentedBoxVertex = [number, number, number]
export type VentedBoxTriangle = [number, number, number]
export type VentedBoxMesh = [VentedBoxVertex[], VentedBoxTriangle[]]

/** Closed corner-vented box, centered on X/Y, with z from zero to sz. */
export function vented_box_mesh(
  sx: number,
  sy: number,
  sz: number,
  r: number,
  flush = false,
  n = 16,
): VentedBoxMesh {
  if (!Number.isInteger(n)) throw new TypeError('n must be an integer')
  const hx = sx / 2,
    hy = sy / 2,
    q = Math.floor(n / 4)
  const points: [number, number][] = [[0, 0]]
  const ring: number[] = [],
    rect: number[] = [],
    caps: VentedBoxTriangle[] = []
  const corners: [number, number][] = [
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
    [-hx, -hy],
  ]
  corners.forEach(([cx, cy], k) => {
    const first = !(flush && k === 0),
      last = !(flush && k === 3)
    const lo = (k - 2) * q + (first ? 0 : 2 * q)
    const hi = (k + 1) * q - (last ? 0 : 2 * q)
    const corner = points.length
    const arc: number[] = []
    points.push([cx, cy])
    for (let i = lo; i <= hi; i++) {
      if (n === 0) throw new RangeError('division by zero')
      arc.push(points.length)
      points.push([
        cx + r * Math.cos((2 * Math.PI * i) / n),
        cy + r * Math.sin((2 * Math.PI * i) / n),
      ])
    }
    if (arc.length === 0) throw new RangeError('empty arc')
    if (!first) ring.push(corner)
    ring.push(...arc)
    if (!last) ring.push(corner)
    if (first) rect.push(arc[0]!)
    rect.push(corner)
    if (last) rect.push(arc[arc.length - 1]!)
    for (let i = 0; i + 1 < arc.length; i++)
      caps.push([corner, arc[i]!, arc[i + 1]!])
  })
  for (let i = 0; i < rect.length; i++)
    caps.push([0, rect[i]!, rect[(i + 1) % rect.length]!])
  const m = points.length
  const vertices: VentedBoxVertex[] = [
    ...points.map(([x, y]): VentedBoxVertex => [x, y, 0]),
    ...points.map(([x, y]): VentedBoxVertex => [x, y, sz]),
  ]
  const triangles: VentedBoxTriangle[] = [
    ...caps.map(([a, b, c]): VentedBoxTriangle => [a, c, b]),
    ...caps.map(([a, b, c]): VentedBoxTriangle => [m + a, m + b, m + c]),
  ]
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!
    triangles.push([a, b, m + b], [a, m + b, m + a])
  }
  return [vertices, triangles]
}
