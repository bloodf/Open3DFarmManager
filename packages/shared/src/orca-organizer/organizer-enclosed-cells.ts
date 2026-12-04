// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac, shape_arrange.py _enclosed

export type EnclosedCellsResult =
  | { kind: 'success'; cells: boolean[][] }
  | { kind: 'refused'; reason: 'invalid-mask' | 'mask-too-large' }

/** Find empty cells that cannot reach an edge through four-connected empty cells. */
export function organizerEnclosedCells(mask: unknown): EnclosedCellsResult {
  if (!Array.isArray(mask) || mask.length === 0)
    return { kind: 'refused', reason: 'invalid-mask' }
  if (!Array.isArray(mask[0]) || mask[0].length === 0)
    return { kind: 'refused', reason: 'invalid-mask' }
  const height = mask.length
  const width = mask[0].length
  if (height > 1_000_000 || width > Math.floor(1_000_000 / height)) {
    return { kind: 'refused', reason: 'mask-too-large' }
  }
  const validated: boolean[][] = []
  for (const row of mask) {
    if (!Array.isArray(row) || row.length !== width)
      return { kind: 'refused', reason: 'invalid-mask' }
    const values: boolean[] = []
    for (const cell of row) {
      if (typeof cell !== 'boolean')
        return { kind: 'refused', reason: 'invalid-mask' }
      values.push(cell)
    }
    validated.push(values)
  }
  const reachable = new Uint8Array(height * width)
  const queue: number[] = []
  function visit(y: number, x: number) {
    const index = y * width + x
    if (!validated[y]![x] && !reachable[index]) {
      reachable[index] = 1
      queue.push(index)
    }
  }
  for (let x = 0; x < width; x++) {
    visit(0, x)
    visit(height - 1, x)
  }
  for (let y = 0; y < height; y++) {
    visit(y, 0)
    visit(y, width - 1)
  }
  for (let i = 0; i < queue.length; i++) {
    const index = queue[i]!
    const y = Math.floor(index / width)
    const x = index % width
    if (y > 0) visit(y - 1, x)
    if (y + 1 < height) visit(y + 1, x)
    if (x > 0) visit(y, x - 1)
    if (x + 1 < width) visit(y, x + 1)
  }
  return {
    kind: 'success',
    cells: validated.map((row, y) =>
      row.map((cell: boolean, x: number) => !cell && !reachable[y * width + x]),
    ),
  }
}
