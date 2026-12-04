// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export type HexagonVertex = [number, number, number]
export type HexagonTriangle = [number, number, number]
export type HexagonMesh = [HexagonVertex[], HexagonTriangle[]]

/** Corner-to-corner width for a hexagon with the given flat-to-flat width. */
export function hexagon_corners(flat: number): number {
  return flat / Math.cos(Math.PI / 6)
}

/** Closed hexagonal prism, with its base at z=0 and dimensions in the input units. */
export function hexagon_mesh(
  flat: number,
  height: number,
  turned = false,
): HexagonMesh {
  const radius = flat / 2 / Math.cos(Math.PI / 6)
  const ring: [number, number][] = Array.from({ length: 6 }, (_, i) => [
    radius * Math.cos((2 * Math.PI * i) / 6),
    radius * Math.sin((2 * Math.PI * i) / 6),
  ])
  let vertices: HexagonVertex[] = [
    ...ring.map(([x, y]): HexagonVertex => [x, y, 0]),
    ...ring.map(([x, y]): HexagonVertex => [x, y, height]),
    [0, 0, 0],
    [0, 0, height],
  ]
  const triangles: HexagonTriangle[] = []
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6
    triangles.push(
      [i, j, 6 + j],
      [i, 6 + j, 6 + i],
      [12, j, i],
      [13, 6 + i, 6 + j],
    )
  }
  if (turned) {
    const c = Math.cos((30 * Math.PI) / 180)
    const s = Math.sin((30 * Math.PI) / 180)
    vertices = vertices.map(([x, y, z]) => [
      c * x - s * y + 0 * z + 0,
      s * x + c * y + 0 * z + 0,
      0 * x + 0 * y + z + 0,
    ])
  }
  return [vertices, triangles]
}
