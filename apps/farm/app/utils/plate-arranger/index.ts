// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// shape_arrange.py: _gap_offsets, _dilate_se, _best_position, _try_place, _stamp, _place.
export type Cell = { x: number; y: number }
export type Placement = { index: number; angle: number; cells: Cell[] }
type Box = { x: number; y: number; right: number; top: number }

/** Bounded raster footprints: # is occupied, . is free, blank lines separate parts. */
export function parseShapes(text: string): string[][] {
  if (text.length > 4000) throw new Error('Use até 4.000 caracteres.')
  const shapes = text
    .trim()
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .trim()
        .split('\n')
        .map((row) => row.trim()),
    )
  if (shapes.length > 12) throw new Error('Use até 12 peças.')
  for (const rows of shapes) {
    const width = rows[0]?.length ?? 0
    if (
      !width ||
      width > 16 ||
      rows.length > 16 ||
      rows.some((row) => row.length !== width || !/^[.#]+$/.test(row)) ||
      !rows.some((row) => row.includes('#'))
    ) {
      throw new Error(
        'Cada peça deve ser uma grade retangular de até 16 × 16, com # e . e pelo menos uma célula ocupada.',
      )
    }
  }
  return shapes
}

function cellsOf(rows: string[]): Cell[] {
  return rows.flatMap((row, y) =>
    [...row].flatMap((cell, x) => (cell === '#' ? [{ x, y }] : [])),
  )
}
function normalize(cells: Cell[]): Cell[] {
  const x = Math.min(...cells.map((cell) => cell.x)),
    y = Math.min(...cells.map((cell) => cell.y))
  return cells.map((cell) => ({ x: cell.x - x, y: cell.y - y }))
}
function rotate(cells: Cell[]): Cell[] {
  return normalize(cells.map(({ x, y }) => ({ x: -y, y: x })))
}
function grow(
  box: Box | undefined,
  x: number,
  y: number,
  width: number,
  height: number,
): Box {
  return {
    x: Math.min(box?.x ?? x, x),
    y: Math.min(box?.y ?? y, y),
    right: Math.max(box?.right ?? 0, x + width),
    top: Math.max(box?.top ?? 0, y + height),
  }
}

/** Direct greedy raster core port, with integer cells, quarter turns and a fixed operation budget.
 * FFT correlations are evaluated by exact boolean overlap, avoiding numerical FFT noise.
 * No mesh import, fill/lattice search, fine-grid retry or printer/file operations.
 */
export function arrangePlate(input: {
  text: string
  width: number
  height: number
  spacing: number
  rotate: boolean
  allowed?: readonly Cell[]
  occupied?: readonly Cell[]
}) {
  const { width, height, spacing } = input
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 48) ||
    !Number.isFinite(spacing) ||
    spacing < 0 ||
    spacing > 4
  ) {
    throw new Error(
      'Placa: 1 a 48 células por lado. Espaçamento: 0 a 4 células.',
    )
  }
  const shapes = parseShapes(input.text)
  const validCell = ({ x, y }: Cell) =>
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    y >= 0 &&
    x < width &&
    y < height
  if (
    input.allowed?.some((cell) => !validCell(cell)) ||
    input.occupied?.some((cell) => !validCell(cell))
  )
    throw new Error('Geometria da placa inválida.')
  const allowed =
    input.allowed && new Set(input.allowed.map(({ x, y }) => y * width + x))
  const occupied = new Set(input.occupied?.map(({ x, y }) => y * width + x)),
    placed: Placement[] = [],
    failed: number[] = []
  let box: Box | undefined,
    work = 0
  const pad = Math.ceil(spacing)
  const offsets: Cell[] = []
  for (let y = -pad; y <= pad; y++)
    for (let x = -pad; x <= pad; x++) {
      if (
        spacing === 0 ||
        Math.max(Math.abs(x) - 1, 0) ** 2 + Math.max(Math.abs(y) - 1, 0) ** 2 <
          spacing ** 2
      )
        offsets.push({ x, y })
    }
  const prepared = shapes
    .map((rows, index) => ({ rows, index, area: cellsOf(rows).length }))
    .sort((a, b) => b.area - a.area)
  for (const { index, rows } of prepared) {
    let raw = normalize(cellsOf(rows))
    let best:
      { score: number; cells: Cell[]; box: Box; angle: number } | undefined
    for (let turn = 0; turn < (input.rotate ? 4 : 1); turn++) {
      const unique = new Map<string, Cell>()
      for (const cell of raw)
        for (const offset of offsets) {
          const x = cell.x + offset.x + pad,
            y = cell.y + offset.y + pad
          unique.set(`${x},${y}`, { x, y })
        }
      const kernel = [...unique.values()]
      const kw = Math.max(...raw.map((cell) => cell.x)) + 1 + 2 * pad
      const kh = Math.max(...raw.map((cell) => cell.y)) + 1 + 2 * pad
      let candidate: typeof best
      for (let y = 0; y <= height - kh; y++)
        for (let x = 0; x <= width - kw; x++) {
          const collision = kernel.some((cell) => {
            if (++work > 2_000_000)
              throw new Error(
                'Limite de cálculo atingido. Reduza as peças ou a placa.',
              )
            const key = (y + cell.y) * width + x + cell.x
            return (
              (allowed !== undefined && !allowed.has(key)) || occupied.has(key)
            )
          })
          if (collision) continue
          const next = grow(box, x, y, kw, kh)
          const score =
            (next.right - next.x) * (next.top - next.y) + 0.001 * (x + y)
          if (!candidate || score < candidate.score)
            candidate = {
              score,
              box: next,
              angle: turn * 90,
              cells: raw.map((cell) => ({
                x: x + pad + cell.x,
                y: y + pad + cell.y,
              })),
            }
        }
      // Source preserves current orientation unless another rotation wins by at least 1%.
      if (candidate && (!best || candidate.score < best.score * 0.99))
        best = candidate
      raw = rotate(raw)
    }
    if (!best) {
      failed.push(index)
      continue
    }
    box = best.box
    placed.push({ index, angle: best.angle, cells: best.cells })
    for (const cell of best.cells) occupied.add(cell.y * width + cell.x)
  }
  return { placed, failed }
}
