// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

export type U1TopView = {
  w: number
  h: number
  bounds: [number, number, number, number]
  runs: string
}
export type U1TopViewResult =
  | { kind: 'preview'; preview: U1TopView }
  | { kind: 'empty' }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit-exceeded' }

type Segment = {
  tool: number
  width: number
  ax: number
  ay: number
  bx: number
  by: number
}
const move = /^G[0-3](?:\s|$)/
const toolPattern = /^T(\d+)\s*(?:;.*)?$/
const layerPattern = /^\s*;\s*(?:CHANGE_LAYER|LAYER_CHANGE)\s*$/
const typePattern = /^;\s*(?:TYPE|FEATURE):\s*(.*)$/
const wordPattern = /([XYE])(-?\d*\.?\d+)/g
const maxLines = 200_000
const maxLineLength = 4096
const maxSegments = 100_000
const maxPaintWork = 10_000_000

function words(line: string): Map<string, number> {
  const result = new Map<string, number>()
  for (const match of line.split(';', 1)[0]!.matchAll(wordPattern))
    result.set(match[1]!, Number(match[2]!))
  return result
}

function roundEven(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor
  return fraction === 0.5 ? floor + (floor % 2) : Math.round(value)
}

function positionBefore(
  lines: readonly string[],
  index: number,
): [number | undefined, number | undefined, number | undefined] {
  let x: number | undefined, y: number | undefined, e: number | undefined
  for (let i = index - 1; i >= Math.max(0, index - 2000); i--) {
    const line = lines[i]!
    if (e === undefined && line.startsWith('G92')) {
      const found = /E(-?\d*\.?\d+)/.exec(line)
      if (found) e = Number(found[1])
    }
    if (!move.test(line)) continue
    const values = words(line)
    x ??= values.get('X')
    y ??= values.get('Y')
    e ??= values.get('E')
    if (x !== undefined && y !== undefined && e !== undefined) break
  }
  return [x, y, e]
}

/** Derives a bounded, read-only preview from sliced G-code lines. */
export function u1TopView(
  lines: readonly string[],
  cells = 200,
): U1TopViewResult {
  if (
    !Array.isArray(lines) ||
    !Number.isInteger(cells) ||
    cells < 1 ||
    cells > 200
  )
    return { kind: 'refused', reason: 'invalid-input' }
  if (lines.length > maxLines)
    return { kind: 'refused', reason: 'limit-exceeded' }
  const starts: number[] = [],
    toolAt: [number, number][] = [],
    relAt: [number, boolean][] = []
  for (let i = 0; i < lines.length; i++) {
    const line: unknown = lines[i]
    if (typeof line !== 'string')
      return { kind: 'refused', reason: 'invalid-input' }
    if (line.length > maxLineLength)
      return { kind: 'refused', reason: 'limit-exceeded' }
    if (line.startsWith('T')) {
      const match = toolPattern.exec(line)
      if (match) {
        const tool = Number(match[1])
        if (!Number.isSafeInteger(tool) || tool > 255)
          return { kind: 'refused', reason: 'invalid-input' }
        toolAt.push([i, tool])
      }
    } else if (line.startsWith('M')) {
      if (line.startsWith('M82') || line.startsWith('M83'))
        relAt.push([i, line.startsWith('M83')])
    } else if (!line.startsWith('G') && layerPattern.test(line)) starts.push(i)
  }
  if (!starts.length) return { kind: 'empty' }
  const count = starts.length
  const chosen =
    count <= 150
      ? Array.from({ length: count }, (_, i) => i)
      : [
          ...Array.from({ length: 110 }, (_, i) =>
            Math.floor((i * (count - 40)) / 110),
          ),
          ...Array.from({ length: 40 }, (_, i) => count - 40 + i),
        ]
  const layers: { index: number; segments: Segment[] }[] = []
  let total = 0
  for (const index of chosen) {
    const start = starts[index]!,
      end = starts[index + 1] ?? lines.length
    let tool = 0,
      relative = false
    for (const [at, value] of toolAt) {
      if (at >= start) break
      tool = value
    }
    for (const [at, value] of relAt) {
      if (at >= start) break
      relative = value
    }
    let [x, y, e] = positionBefore(lines, start)
    if (
      [x, y, e].some(
        (v) =>
          v !== undefined && (!Number.isFinite(v) || Math.abs(v) > 1_000_000),
      )
    )
      return { kind: 'refused', reason: 'invalid-input' }
    let width = 0.45,
      drawn = true
    const segments: Segment[] = []
    for (let i = start + 1; i < end; i++) {
      const line = lines[i]!
      if (line.startsWith('T')) {
        const match = toolPattern.exec(line)
        if (match) tool = Number(match[1])
        continue
      }
      if (line.startsWith(';')) {
        const match = typePattern.exec(line)
        if (match)
          drawn = ![
            'prime tower',
            'wipe tower',
            'skirt',
            'brim',
            'custom',
          ].some((prefix) => match[1]!.trim().toLowerCase().startsWith(prefix))
        else if (line.startsWith(';WIDTH:')) {
          const value = Number(line.slice(7).trim())
          if (Number.isFinite(value) && value !== 0) width = value
        }
        continue
      }
      if (line.startsWith('M83')) {
        relative = true
        continue
      }
      if (line.startsWith('M82')) {
        relative = false
        continue
      }
      if (line.startsWith('G92')) {
        const match = /E(-?\d*\.?\d+)/.exec(line)
        if (match) e = Number(match[1])
        continue
      }
      if (!move.test(line)) continue
      const values = words(line),
        nx = values.get('X') ?? x,
        ny = values.get('Y') ?? y,
        value = values.get('E')
      const extruding =
        value !== undefined &&
        (relative ? value > 0 : e !== undefined && value > e)
      if (value !== undefined)
        e = relative && e !== undefined ? e + value : value
      if (
        [nx, ny, e].some(
          (v) =>
            v !== undefined && (!Number.isFinite(v) || Math.abs(v) > 1_000_000),
        )
      )
        return { kind: 'refused', reason: 'invalid-input' }
      if (
        extruding &&
        drawn &&
        x !== undefined &&
        y !== undefined &&
        nx !== undefined &&
        ny !== undefined &&
        (nx !== x || ny !== y)
      ) {
        segments.push({ tool, width, ax: x, ay: y, bx: nx, by: ny })
        if (++total > maxSegments)
          return { kind: 'refused', reason: 'limit-exceeded' }
      }
      x = nx
      y = ny
    }
    if (segments.length) layers.push({ index, segments })
  }
  if (!layers.length) return { kind: 'empty' }
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity
  for (const { segments } of layers)
    for (const s of segments) {
      x0 = Math.min(x0, s.ax, s.bx)
      y0 = Math.min(y0, s.ay, s.by)
      x1 = Math.max(x1, s.ax, s.bx)
      y1 = Math.max(y1, s.ay, s.by)
    }
  x0--
  y0--
  x1++
  y1++
  const cell = Math.max(x1 - x0, y1 - y0) / cells
  const w = Math.max(1, Math.ceil((x1 - x0) / cell)),
    h = Math.max(1, Math.ceil((y1 - y0) / cell))
  const toolOf = new Uint8Array(w * h).fill(255),
    heights = new Uint8Array(w * h),
    tools = new Uint8Array(w * h)
  const top = layers[layers.length - 1]!.index
  let work = 0
  for (const { index, segments } of layers)
    for (const s of segments) {
      const level = top ? 1 + roundEven((254 * index) / top) : 255
      const ax = (s.ax - x0) / cell,
        ay = (s.ay - y0) / cell,
        bx = (s.bx - x0) / cell,
        by = (s.by - y0) / cell
      const radius = Math.max(0.5, s.width / 2 / cell),
        reach = Math.ceil(radius),
        near = radius * radius + 0.25
      const steps = Math.max(1, Math.floor(Math.hypot(bx - ax, by - ay) * 2))
      work +=
        (steps + 1) * Math.min(w, 2 * reach + 1) * Math.min(h, 2 * reach + 1)
      if (!Number.isFinite(work) || work > maxPaintWork)
        return { kind: 'refused', reason: 'limit-exceeded' }
      for (let n = 0; n <= steps; n++) {
        const px = ax + ((bx - ax) * n) / steps,
          py = ay + ((by - ay) * n) / steps,
          cx = Math.trunc(px),
          cy = Math.trunc(py)
        for (
          let yy = Math.max(0, cy - reach);
          yy < Math.min(h, cy + reach + 1);
          yy++
        )
          for (
            let xx = Math.max(0, cx - reach);
            xx < Math.min(w, cx + reach + 1);
            xx++
          ) {
            if ((xx + 0.5 - px) ** 2 + (yy + 0.5 - py) ** 2 > near) continue
            const i = yy * w + xx
            tools[i] = tools[i]! | (1 << Math.min(s.tool, 7))
            if (level >= heights[i]!) {
              heights[i] = level
              toolOf[i] = s.tool
            }
          }
      }
    }
  let encoded = ''
  for (let i = 0; i < toolOf.length;) {
    let j = i + 1
    while (
      j < toolOf.length &&
      j - i < 255 &&
      toolOf[j]! === toolOf[i]! &&
      heights[j]! === heights[i]! &&
      tools[j]! === tools[i]!
    )
      j++
    encoded += String.fromCharCode(j - i, toolOf[i]!, heights[i]!, tools[i]!)
    i = j
  }
  return {
    kind: 'preview',
    preview: {
      w,
      h,
      bounds: [
        roundEven(x0 * 100) / 100,
        roundEven(y0 * 100) / 100,
        roundEven(x1 * 100) / 100,
        roundEven(y1 * 100) / 100,
      ],
      runs: btoa(encoded),
    },
  }
}
