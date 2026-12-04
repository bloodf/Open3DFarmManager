// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

export interface FitInsert {
  readonly shape: string
  readonly l: number
  readonly w: number
}

export function default_shape(insert: FitInsert): 'hexagon' | 'rectangle' {
  return insert.shape === 'disc' ? 'hexagon' : 'rectangle'
}

function hexagon_flats(l: number, w: number): [number, number] {
  return [
    Math.max(w, (Math.sqrt(3) * l + w) / 2),
    Math.max(l, (l + Math.sqrt(3) * w) / 2),
  ]
}

export function fit(
  insert: FitInsert,
  shape: string,
  cxy: number,
): [number, number] {
  const l = insert.l + 2 * cxy
  const w = insert.w + 2 * cxy
  const disc = insert.shape === 'disc'
  if (shape === 'circle') {
    const d = disc ? l : Math.hypot(l, w)
    return [d, d]
  }
  if (shape === 'hexagon') {
    const f = disc ? l : Math.min(...hexagon_flats(l, w))
    return [f, f]
  }
  if (shape === 'square') {
    const side = Math.max(l, w)
    return [side, side]
  }
  return [l, w]
}

export function hexagon_turned(insert: FitInsert, cxy: number): boolean {
  if (insert.shape === 'disc') return false
  const [onX, turned] = hexagon_flats(insert.l + 2 * cxy, insert.w + 2 * cxy)
  return turned < onX
}

export function vent_radius(sx: number, sy: number): number {
  return Math.min(0.5, 0.45 * Math.min(sx, sy))
}
