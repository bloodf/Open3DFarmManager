// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export { triangle_normal } from './surface-tilt'
export type CylinderVertex = [number, number, number]
export type CylinderTriangle = [number, number, number]
export type CylinderMesh = [CylinderVertex[], CylinderTriangle[]]

/** Closed prism, circumscribed around the given diameter, in the input units. */
export function cylinder_mesh(
  diameter: number,
  height: number,
  n = 64,
): CylinderMesh {
  if (!Number.isInteger(n))
    throw new TypeError('segment count must be an integer')
  if (n === 0) throw new RangeError('division by zero')
  const r = diameter / 2 / Math.cos(Math.PI / n)
  const ring: [number, number][] = Array.from(
    { length: Math.max(0, n) },
    (_, i) => [
      r * Math.cos((2 * Math.PI * i) / n),
      r * Math.sin((2 * Math.PI * i) / n),
    ],
  )
  const vertices: CylinderVertex[] = [
    ...ring.map(([x, y]): CylinderVertex => [x, y, 0]),
    ...ring.map(([x, y]): CylinderVertex => [x, y, height]),
    [0, 0, 0],
    [0, 0, height],
  ]
  const triangles: CylinderTriangle[] = []
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    triangles.push(
      [i, j, n + j],
      [i, n + j, n + i],
      [2 * n, j, i],
      [2 * n + 1, n + i, n + j],
    )
  }
  return [vertices, triangles]
}
