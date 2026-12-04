// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { cylinder_mesh } from './embedder-cylinder'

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
  let [vertices, triangles] = cylinder_mesh(flat, height, 6)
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
