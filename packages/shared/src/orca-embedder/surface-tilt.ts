// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { normalize, type Vector3 } from './embedder-frames'

export type SurfaceTilt = 'flat' | 'side' | 'tilted'

/** Unit normal of a triangle, using the right-hand winding rule. */
export function triangle_normal(a: Vector3, b: Vector3, c: Vector3): Vector3 {
  const e1: Vector3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const e2: Vector3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  return normalize([
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ])
}

/** Classifies a normal within five degrees of vertical or horizontal. */
export function tilt(normal: Vector3): SurfaceTilt {
  const nz = Math.abs(normalize(normal)[2])
  const limit = 5 * (Math.PI / 180)
  if (nz >= Math.cos(limit)) return 'flat'
  if (nz <= Math.sin(limit)) return 'side'
  return 'tilted'
}
