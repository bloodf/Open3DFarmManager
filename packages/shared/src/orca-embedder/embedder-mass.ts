// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** Flattened XYZ coordinates in millimeters and zero-based triangle indices. */
export interface MassMeshPart {
  readonly positions: readonly number[]
  readonly indices: readonly number[]
}

/** Volume in cubic millimeters, followed by centroid height above the lowest vertex in millimeters. */
export type MeshMassProperties = readonly [
  volumeMm3: number,
  centroidHeightMm: number,
]

const MAX_COORDINATES = 3_000_000
const MAX_INDICES = 3_000_000

/** Port of mesh_mass_props. Rejects malformed or oversized meshes at the API boundary. */
export function meshMassProps(
  parts: readonly MassMeshPart[],
): MeshMassProperties {
  if (parts.length === 0) return [0, 0]

  let coordinateCount = 0
  let indexCount = 0
  let minZ = Infinity
  for (const { positions, indices } of parts) {
    coordinateCount += positions.length
    indexCount += indices.length
    if (coordinateCount > MAX_COORDINATES || indexCount > MAX_INDICES) {
      throw new RangeError('Mesh exceeds mass properties limits')
    }
    if (
      positions.length === 0 ||
      positions.length % 3 !== 0 ||
      indices.length % 3 !== 0
    ) {
      throw new RangeError(
        'Mesh positions and indices must contain complete triples',
      )
    }
    for (let i = 0; i < positions.length; i++) {
      const value = positions[i]!
      if (!Number.isFinite(value))
        throw new RangeError('Mesh coordinates must be finite')
      if (i % 3 === 2) minZ = Math.min(minZ, value)
    }
    for (const index of indices) {
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= positions.length / 3
      ) {
        throw new RangeError('Mesh index is out of range')
      }
    }
  }

  let totalVolume = 0
  let accumulatedZ = 0
  for (const { positions, indices } of parts) {
    let partVolume = 0
    let partZ = 0
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t]! * 3
      const b = indices[t + 1]! * 3
      const c = indices[t + 2]! * 3
      const ax = positions[a]!,
        ay = positions[a + 1]!,
        az = positions[a + 2]! - minZ
      const bx = positions[b]!,
        by = positions[b + 1]!,
        bz = positions[b + 2]! - minZ
      const cx = positions[c]!,
        cy = positions[c + 1]!,
        cz = positions[c + 2]! - minZ
      const v6 =
        ax * (by * cz - bz * cy) -
        ay * (bx * cz - bz * cx) +
        az * (bx * cy - by * cx)
      partVolume += v6
      partZ += (v6 * (az + bz + cz)) / 4
    }
    if (partVolume < 0) {
      partVolume = -partVolume
      partZ = -partZ
    }
    totalVolume += partVolume / 6
    accumulatedZ += partZ / 6
  }
  if (totalVolume <= 1e-9) return [0, 0]
  return [totalVolume, Math.max(0, accumulatedZ / totalVolume)]
}
