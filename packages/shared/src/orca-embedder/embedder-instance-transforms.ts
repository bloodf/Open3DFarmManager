// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { rigid_z, type Matrix4 } from './embedder-frames.ts'

export interface InstanceState {
  readonly items: readonly {
    readonly objectId: string
    readonly transform: Matrix4
  }[]
}

export interface CutConnectorState {
  readonly objects: ReadonlyMap<string, { readonly index: number }>
  readonly cut: ReadonlySet<number>
}

function inverse(m: Matrix4): Matrix4 {
  const pairs = [
    [0, 1],
    [0, 2],
    [0, 3],
    [1, 2],
    [1, 3],
    [2, 3],
  ] as const
  const minors = (r: number, t: number) =>
    pairs.map(
      ([i, j]) => m[r * 4 + i]! * m[t * 4 + j]! - m[r * 4 + j]! * m[t * 4 + i]!,
    )
  const [s0, s1, s2, s3, s4, s5] = minors(0, 1) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const [c0, c1, c2, c3, c4, c5] = minors(2, 3) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const cof = [
    m[5] * c5 - m[6] * c4 + m[7] * c3,
    -(m[4] * c5 - m[6] * c2 + m[7] * c1),
    m[4] * c4 - m[5] * c2 + m[7] * c0,
    -(m[4] * c3 - m[5] * c1 + m[6] * c0),
    -(m[1] * c5 - m[2] * c4 + m[3] * c3),
    m[0] * c5 - m[2] * c2 + m[3] * c1,
    -(m[0] * c4 - m[1] * c2 + m[3] * c0),
    m[0] * c3 - m[1] * c1 + m[2] * c0,
    m[13] * s5 - m[14] * s4 + m[15] * s3,
    -(m[12] * s5 - m[14] * s2 + m[15] * s1),
    m[12] * s4 - m[13] * s2 + m[15] * s0,
    -(m[12] * s3 - m[13] * s1 + m[14] * s0),
    -(m[9] * s5 - m[10] * s4 + m[11] * s3),
    m[8] * s5 - m[10] * s2 + m[11] * s1,
    -(m[8] * s4 - m[9] * s2 + m[11] * s0),
    m[8] * s3 - m[9] * s1 + m[10] * s0,
  ]
  const d = m[0] * cof[0]! + m[1] * cof[1]! + m[2] * cof[2]! + m[3] * cof[3]!
  if (Math.abs(d) < 1e-12) throw new Error('singular matrix')
  return Array.from(
    { length: 16 },
    (_, i) => cof[(i % 4) * 4 + Math.floor(i / 4)]! / d,
  ) as unknown as Matrix4
}

function multiply(a: Matrix4, b: Matrix4): Matrix4 {
  return Array.from({ length: 16 }, (_, i) => {
    const r = Math.floor(i / 4),
      c = i % 4
    return (
      a[r * 4]! * b[c]! +
      a[r * 4 + 1]! * b[4 + c]! +
      a[r * 4 + 2]! * b[8 + c]! +
      a[r * 4 + 3]! * b[12 + c]!
    )
  }) as unknown as Matrix4
}

/** Compare instances in their original millimetre coordinates; no instances qualifies. */
export function instancesRigid(
  state: InstanceState,
  objectId: string,
): boolean {
  const mats = state.items
    .filter((item) => item.objectId === objectId)
    .map((item) => item.transform)
  if (mats.length === 0) return true
  const first = inverse(mats[0]!)
  return mats
    .slice(1)
    .every(
      (m) =>
        rigid_z(multiply(first, m)) && Math.abs(m[11] - mats[0]![11]) < 1e-6,
    )
}

export function hasCutConnectors(
  state: CutConnectorState,
  objectId: string,
): boolean {
  const object = state.objects.get(objectId)
  if (!object) throw new Error(`Unknown object: ${objectId}`)
  return state.cut.has(object.index)
}
