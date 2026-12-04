// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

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

export function normalize(v: Vector3): Vector3 {
  const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
  if (length < 1e-12) throw new Error('zero-length vector')
  return [v[0] / length, v[1] / length, v[2] / length]
}

/** Row-major 4x4 transform with translation at indices 3, 7 and 11. Spin is in degrees. */
export function frame(
  origin: Vector3,
  axis: Vector3,
  spinDeg: number,
): Matrix4 {
  const z = normalize(axis)
  const helper: Vector3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const dot = helper[0] * z[0] + helper[1] * z[1] + helper[2] * z[2]
  const x = normalize([
    helper[0] - dot * z[0],
    helper[1] - dot * z[1],
    helper[2] - dot * z[2],
  ])
  const y: Vector3 = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ]
  if (!Number.isFinite(spinDeg) && !Number.isNaN(spinDeg))
    throw new Error('math domain error')
  const radians = spinDeg * (Math.PI / 180)
  const c = Math.cos(radians)
  const s = Math.sin(radians)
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

/** Tests the 3x3 rotation only; translation and the bottom row are ignored. */
export function rigid_z(m: Matrix4, eps = 1e-6): boolean {
  const c = m[0]
  const s = m[4]
  return (
    Math.abs(c * c + s * s - 1) < eps &&
    Math.abs(m[1] + s) < eps &&
    Math.abs(m[2]) < eps &&
    Math.abs(m[5] - c) < eps &&
    Math.abs(m[6]) < eps &&
    Math.abs(m[8]) < eps &&
    Math.abs(m[9]) < eps &&
    Math.abs(m[10] - 1) < eps &&
    Math.abs(c - c) < eps &&
    Math.abs(s - s) < eps
  )
}
