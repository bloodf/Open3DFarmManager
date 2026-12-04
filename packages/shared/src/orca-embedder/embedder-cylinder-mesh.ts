// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import type {
  HexagonMesh,
  HexagonTriangle,
  HexagonVertex,
} from './embedder-hexagon'

export type CylinderMeshResult =
  | { ok: true; mesh: HexagonMesh }
  | {
      ok: false
      reason: 'invalid-diameter' | 'invalid-height' | 'invalid-segments'
    }

/**
 * Generate a closed prism with its base at z=0. Diameter is the inscribed
 * circle's diameter, so every side clears that circle. Dimensions must be
 * finite and between 0.000001 and 1,000,000 inclusive, in the caller's units.
 * Segments defaults to the source's 64 and must be an integer from 3 to 4096.
 * Invalid or missing arguments return a refusal without allocating a mesh.
 */
export function cylinder_mesh(
  diameter: unknown,
  height: unknown,
  segments: unknown = 64,
): CylinderMeshResult {
  if (
    typeof diameter !== 'number' ||
    !Number.isFinite(diameter) ||
    diameter < 0.000001 ||
    diameter > 1_000_000
  ) {
    return { ok: false, reason: 'invalid-diameter' }
  }
  if (
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height < 0.000001 ||
    height > 1_000_000
  ) {
    return { ok: false, reason: 'invalid-height' }
  }
  if (
    typeof segments !== 'number' ||
    !Number.isInteger(segments) ||
    segments < 3 ||
    segments > 4096
  ) {
    return { ok: false, reason: 'invalid-segments' }
  }
  const radius = diameter / 2 / Math.cos(Math.PI / segments)
  const ring: [number, number][] = Array.from({ length: segments }, (_, i) => [
    radius * Math.cos((2 * Math.PI * i) / segments),
    radius * Math.sin((2 * Math.PI * i) / segments),
  ])
  const vertices: HexagonVertex[] = [
    ...ring.map(([x, y]): HexagonVertex => [x, y, 0]),
    ...ring.map(([x, y]): HexagonVertex => [x, y, height]),
    [0, 0, 0],
    [0, 0, height],
  ]
  const triangles: HexagonTriangle[] = []
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments
    triangles.push(
      [i, j, segments + j],
      [i, segments + j, segments + i],
      [2 * segments, j, i],
      [2 * segments + 1, segments + i, segments + j],
    )
  }
  return { ok: true, mesh: [vertices, triangles] }
}
