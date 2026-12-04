// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

/** Coarse rectangular raster subset. Dimensions are cells, positions are kernel top-lefts.
 * Footprints identify identical geometry; objectId identifies round-robin copy sources.
 * No callbacks, fine outlines, holes, asymmetric twins or physical commands are supported.
 */
export interface OrganizerPatternShape {
  readonly angle: number
  readonly width: number
  readonly height: number
  readonly pad: number
}
export interface OrganizerPatternItem {
  readonly index: number
  readonly objectId: string
  readonly footprint: string
  readonly currentAngle: number
  readonly center: readonly [number, number]
  readonly shapes: readonly OrganizerPatternShape[]
}
export interface OrganizerLatticeRequest {
  readonly prepared: readonly OrganizerPatternItem[]
  readonly blocked: readonly (readonly boolean[])[]
  readonly step: number
  readonly fill: boolean
  readonly copies: number
}
export interface OrganizerPatternPlacement {
  readonly index: number
  readonly angle: number
  readonly x: number
  readonly y: number
  readonly center: readonly [number, number]
}
export type OrganizerLatticeResult =
  | { readonly status: 'refused'; readonly reason: string }
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'success'
      readonly placed: readonly OrganizerPatternPlacement[]
      readonly failed: readonly number[]
      readonly copies: readonly OrganizerPatternPlacement[]
      readonly bbox: readonly [number, number, number, number] | null
    }

type Vec = readonly [number, number]
type Box = readonly [number, number, number, number]
type Spot = { shape: OrganizerPatternShape; x: number; y: number }
type Grid = boolean[][]
const mod = (n: number, d: number) => ((n % d) + d) % d
const roundEven = (n: number) => {
  const f = Math.floor(n)
  return n - f === 0.5 ? f + mod(f, 2) : Math.round(n)
}
const kw = (s: OrganizerPatternShape) => s.width + 2 * s.pad
const kh = (s: OrganizerPatternShape) => s.height + 2 * s.pad
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1]
const det = (a: Vec, b: Vec) => a[0] * b[1] - a[1] * b[0]
const grid = (h: number, w: number): Grid =>
  Array.from({ length: h }, () => Array<boolean>(w).fill(false))
class WorkLimit extends Error {}

function validate(r: OrganizerLatticeRequest): string | null {
  if (!r || typeof r !== 'object') return 'missing request'
  if (
    Object.keys(r).some(
      (k) => !['prepared', 'blocked', 'step', 'fill', 'copies'].includes(k),
    )
  )
    return 'unsupported request field or callback'
  if (
    !Array.isArray(r.blocked) ||
    r.blocked.length < 1 ||
    r.blocked.length > 32
  )
    return 'grid height must be 1..32'
  const w = r.blocked[0]?.length
  if (
    !w ||
    w > 32 ||
    !Array.from(r.blocked).every(
      (row) =>
        Array.isArray(row) &&
        row.length === w &&
        Array.from(row).every((v) => typeof v === 'boolean'),
    )
  )
    return 'invalid rectangular boolean grid'
  if (
    !Number.isFinite(r.step) ||
    r.step < 0 ||
    (r.step > 0 && r.step < 1e-6) ||
    r.step > 360 ||
    typeof r.fill !== 'boolean' ||
    !Number.isInteger(r.copies) ||
    r.copies < 0 ||
    r.copies > 128
  )
    return 'invalid parameters or copies outside 0..128'
  if (
    !Array.isArray(r.prepared) ||
    !r.prepared.length ||
    r.prepared.length > 32
  )
    return 'prepared count must be 1..32'
  const indexes = new Set<number>()
  const footprints = new Map<string, string>()
  for (const it of r.prepared) {
    if (
      !it ||
      typeof it !== 'object' ||
      Array.isArray(it) ||
      Object.keys(it).some(
        (k) =>
          ![
            'index',
            'objectId',
            'footprint',
            'currentAngle',
            'center',
            'shapes',
          ].includes(k),
      )
    )
      return 'unsupported item geometry or callback'
    if (
      !Number.isSafeInteger(it.index) ||
      indexes.has(it.index) ||
      typeof it.objectId !== 'string' ||
      !it.objectId ||
      it.objectId.length > 256 ||
      typeof it.footprint !== 'string' ||
      !it.footprint ||
      it.footprint.length > 2048 ||
      !Number.isFinite(it.currentAngle) ||
      Math.abs(it.currentAngle) > 3600 ||
      !Array.isArray(it.center) ||
      it.center.length !== 2 ||
      !Array.from(it.center).every(
        (v) =>
          typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9,
      )
    )
      return 'invalid item identity or center'
    indexes.add(it.index)
    if (!Array.isArray(it.shapes) || !it.shapes.length || it.shapes.length > 8)
      return 'shape count must be 1..8'
    for (const s of it.shapes) {
      if (
        !s ||
        typeof s !== 'object' ||
        Array.isArray(s) ||
        Object.keys(s).some(
          (k) => !['angle', 'width', 'height', 'pad'].includes(k),
        ) ||
        !Number.isFinite(s.angle) ||
        Math.abs(s.angle) > 3600 ||
        ![s.width, s.height].every(
          (v) => Number.isInteger(v) && v >= 1 && v <= 8,
        ) ||
        !Number.isInteger(s.pad) ||
        s.pad < 0 ||
        s.pad > 2
      )
        return 'only filled rectangular coarse shapes up to 8 cells and pad 0..2 are supported'
    }
    if (
      new Set(it.shapes.map((s: OrganizerPatternShape) => mod(s.angle, 360)))
        .size !== it.shapes.length
    )
      return 'duplicate rotation variants'
    for (const a of it.shapes)
      for (const b of it.shapes) {
        if (
          Math.abs(mod(a.angle - b.angle, 360) - 180) < 1e-4 &&
          (a.width !== b.width || a.height !== b.height || a.pad !== b.pad)
        )
          return 'asymmetric half-turn twins are unsupported'
      }
    const key = JSON.stringify([
      it.objectId,
      it.currentAngle,
      it.shapes.map((s: OrganizerPatternShape) => [
        s.angle,
        s.width,
        s.height,
        s.pad,
      ]),
    ])
    if (footprints.has(it.footprint) && footprints.get(it.footprint) !== key)
      return 'identical footprint variants disagree'
    footprints.set(it.footprint, key)
  }
  return null
}

/** Returns a refusal on malformed/out-of-budget input, unavailable when the source lattice
 * declines (including large kernels), otherwise original and copy placements. Never mutates input.
 * Work is limited to 4 million scalar search visits; partial placements are never returned.
 */
export function organizerLatticeLayout(
  request: OrganizerLatticeRequest,
): OrganizerLatticeResult {
  const reason = validate(request)
  if (reason) return { status: 'refused', reason }
  let work = 0
  const tick = () => {
    if (++work > 4_000_000) throw new WorkLimit()
  }
  try {
    return layout(request, tick)
  } catch (error) {
    if (error instanceof WorkLimit)
      return { status: 'refused', reason: 'work limit exceeded' }
    throw error
  }
}

export interface OrganizerPatternSpot {
  readonly shapeIndex: number
  readonly x: number
  readonly y: number
}
export interface OrganizerPatternRequest extends OrganizerLatticeRequest {
  /** Indexes in prepared, in source group order. */
  readonly group: readonly number[]
  /** Already generated source patterns, in source order (fine before coarse). */
  readonly patterns: readonly (readonly OrganizerPatternSpot[])[]
}

/** Bounded _pattern_layout boundary; exactly one pattern must be provided. */
export function organizerPatternLayout(
  request: OrganizerPatternRequest,
): OrganizerLatticeResult {
  if (
    !request ||
    !Array.isArray(request.patterns) ||
    request.patterns.length !== 1
  )
    return { status: 'refused', reason: 'one pattern required' }
  return organizerSelectPatternLayout(request)
}

/** Source group-alone ranking: maximize placed originals, then copies, keeping the first tie.
 * This consumes generated raster patterns; it does not generate fine silhouettes or pair motifs.
 */
export function organizerSelectPatternLayout(
  r: OrganizerPatternRequest,
): OrganizerLatticeResult {
  if (!r || typeof r !== 'object')
    return { status: 'refused', reason: 'missing request' }
  if (
    Object.keys(r).some(
      (k) =>
        ![
          'prepared',
          'blocked',
          'step',
          'fill',
          'copies',
          'group',
          'patterns',
        ].includes(k),
    )
  )
    return {
      status: 'refused',
      reason: 'unsupported request field or callback',
    }
  const reason = validate({
    prepared: r.prepared,
    blocked: r.blocked,
    step: r.step,
    fill: r.fill,
    copies: r.copies,
  })
  if (reason) return { status: 'refused', reason }
  if (
    !Array.isArray(r.group) ||
    !r.group.length ||
    new Set(r.group).size !== r.group.length
  )
    return { status: 'refused', reason: 'invalid group' }
  const group: OrganizerPatternItem[] = []
  for (const index of r.group) {
    const it = r.prepared.find((it) => it.index === index)
    if (!it || (group.length && it.footprint !== group[0]!.footprint))
      return { status: 'refused', reason: 'missing or nonidentical group item' }
    group.push(it)
  }
  if (!Array.isArray(r.patterns) || !r.patterns.length || r.patterns.length > 4)
    return { status: 'refused', reason: 'pattern count must be 1..4' }
  let validationWork = r.group.length
  const patterns: Spot[][] = []
  for (const entries of r.patterns) {
    if (!Array.isArray(entries) || entries.length > 128)
      return { status: 'refused', reason: 'pattern spot count exceeds 128' }
    const spots: Spot[] = []
    for (const e of entries) {
      validationWork++
      if (
        !e ||
        typeof e !== 'object' ||
        Array.isArray(e) ||
        Object.keys(e).some((k) => !['shapeIndex', 'x', 'y'].includes(k)) ||
        !Number.isInteger(e.shapeIndex) ||
        !Number.isInteger(e.x) ||
        !Number.isInteger(e.y)
      )
        return { status: 'refused', reason: 'invalid pattern spot' }
      const shape = group[0]!.shapes[e.shapeIndex]
      if (
        !shape ||
        e.x < 0 ||
        e.y < 0 ||
        e.x + kw(shape) > r.blocked[0]!.length ||
        e.y + kh(shape) > r.blocked.length
      )
        return {
          status: 'refused',
          reason: 'pattern spot or shape outside bounds',
        }
      for (const other of spots) {
        validationWork++
        // Pattern halos may overlap, raw footprints must retain their required spacing.
        const rawHitsKernel = (a: Spot, b: Spot) =>
          a.x + a.shape.pad < b.x + kw(b.shape) &&
          a.x + a.shape.pad + a.shape.width > b.x &&
          a.y + a.shape.pad < b.y + kh(b.shape) &&
          a.y + a.shape.pad + a.shape.height > b.y
        const candidate = { shape, x: e.x, y: e.y }
        if (rawHitsKernel(candidate, other) || rawHitsKernel(other, candidate))
          return {
            status: 'refused',
            reason: 'pattern violates collision spacing',
          }
      }
      spots.push({ shape, x: e.x, y: e.y })
    }
    patterns.push(spots)
  }
  let work = validationWork
  const tick = () => {
    if (++work > 4_000_000) throw new WorkLimit()
  }
  try {
    const solo = r.prepared.filter((it) => group.includes(it))
    let winner = 0,
      bestPlaced = -1,
      bestCopies = -1
    let selected: OrganizerLatticeResult = { status: 'unavailable' }
    for (let i = 0; i < patterns.length; i++) {
      tick()
      const trial = pattern({ ...r, prepared: solo }, group, patterns[i]!, tick)
      if (
        trial.status === 'success' &&
        (trial.placed.length > bestPlaced ||
          (trial.placed.length === bestPlaced &&
            trial.copies.length > bestCopies))
      ) {
        winner = i
        bestPlaced = trial.placed.length
        bestCopies = trial.copies.length
        selected = trial
      }
    }
    return solo.length === r.prepared.length
      ? selected
      : pattern(r, group, patterns[winner]!, tick)
  } catch (error) {
    if (error instanceof WorkLimit)
      return { status: 'refused', reason: 'work limit exceeded' }
    throw error
  }
}

function layout(
  r: OrganizerLatticeRequest,
  tick: () => void,
): OrganizerLatticeResult {
  const groups = new Map<string, OrganizerPatternItem[]>()
  for (const it of r.prepared) {
    tick()
    const g = groups.get(it.footprint) ?? []
    g.push(it)
    groups.set(it.footprint, g)
  }
  let group = r.prepared.slice(0, 1)
  let area = -1
  for (const g of groups.values()) {
    tick()
    const s = g[0]!.shapes[0]!
    const a = g.length * s.width * s.height
    if (a > area) {
      group = g
      area = a
    }
  }
  if (group.length < 2 && !r.fill) return { status: 'unavailable' }
  const lead = group[0]!
  const step = r.step > 0 ? r.step * Math.ceil(15 / r.step) : 360
  const tried = lead.shapes.filter(
    (s, i) =>
      i === 0 ||
      (mod(roundEven((lead.currentAngle + s.angle) * 1e6) / 1e6, 360) < 180 &&
        Math.abs(
          lead.currentAngle +
            s.angle -
            roundEven((lead.currentAngle + s.angle) / step) * step,
        ) < 1e-6),
  )
  // Rectangles are half-turn symmetric: source explicitly skips their pair motifs.
  const need = group.length + (r.fill ? r.copies : 0)
  let bestCount = 0,
    bestArea = 0
  let spots: Spot[] = []
  for (const shape of tried) {
    tick()
    if (
      kh(shape) > r.blocked.length ||
      kw(shape) > r.blocked[0]!.length ||
      4 * kh(shape) * kw(shape) > r.blocked.length * r.blocked[0]!.length
    )
      continue
    const valid = validGrid(r.blocked, shape, tick)
    for (const [v1, v2, cellArea] of bases(shape, tick)) {
      const found = latticeSpots(valid, v1, v2, tick)
      const count = Math.min(found.length, need)
      if (count > bestCount || (count === bestCount && -cellArea > bestArea)) {
        bestCount = count
        bestArea = -cellArea
        spots = found.map(([y, x]) => ({ shape, x, y }))
      }
    }
  }
  if (!spots.length) return { status: 'unavailable' }
  return pattern(r, group, spots, tick)
}

function validGrid(
  occ: readonly (readonly boolean[])[],
  s: OrganizerPatternShape,
  tick: () => void,
): Grid {
  const out = grid(
    Math.max(0, occ.length - kh(s) + 1),
    Math.max(0, occ[0]!.length - kw(s) + 1),
  )
  for (let y = 0; y < out.length; y++)
    for (let x = 0; x < out[y]!.length; x++) {
      let ok = true
      for (let dy = 0; dy < kh(s); dy++)
        for (let dx = 0; dx < kw(s); dx++) {
          tick()
          if (occ[y + dy]![x + dx]) ok = false
        }
      out[y]![x] = ok
    }
  return out
}

function bases(
  s: OrganizerPatternShape,
  tick: () => void,
): [Vec, Vec, number][] {
  const cy = kh(s),
    cx = kw(s),
    fh = 2 * cy + 1,
    fw = 2 * cx + 1
  // Filled raw rectangle correlated against its padded filled kernel.
  const forbidden = (y: number, x: number) =>
    Math.abs(y) < s.height + s.pad && Math.abs(x) < s.width + s.pad
  const bins = new Map<number, Vec>()
  for (let y = -cy; y <= cy; y++)
    for (let x = -cx; x <= cx; x++) {
      if (
        y < 0 ||
        (y === 0 && x <= 0) ||
        forbidden(y, x) ||
        ![
          [y - 1, x],
          [y + 1, x],
          [y, x - 1],
          [y, x + 1],
        ].some(([a, b]) => forbidden(a!, b!))
      )
        continue
      const bin = Math.min(Math.trunc((Math.atan2(y, x) / Math.PI) * 36), 35)
      const prev = bins.get(bin)
      if (!prev || y * y + x * x < dot(prev, prev)) bins.set(bin, [y, x])
    }
  const out = new Map<string, [Vec, Vec, number]>()
  for (const [, u] of [...bins].sort((a, b) => a[0] - b[0])) {
    const kmax = Math.min(
      u[0] ? Math.floor((2 * fh) / Math.abs(u[0])) : 1e9,
      u[1] ? Math.floor((2 * fw) / Math.abs(u[1])) : 1e9,
    )
    const candidates: { v: Vec; area: number }[] = []
    for (let y = -(fh - 1); y < fh; y++)
      for (let x = -(fw - 1); x < fw; x++) {
        tick()
        const area = Math.abs(det(u, [y, x]))
        if (!area) continue
        let hit = false
        for (let k = -kmax; k <= kmax; k++) {
          tick()
          if (forbidden(y - k * u[0], x - k * u[1])) {
            hit = true
            break
          }
        }
        if (!hit) candidates.push({ v: [y, x], area })
      }
    candidates.sort((a, b) => a.area - b.area)
    for (const c of candidates.slice(0, 3)) {
      let a = u,
        b = c.v
      for (;;) {
        tick()
        if (dot(a, a) > dot(b, b)) [a, b] = [b, a]
        const m = roundEven(dot(a, b) / dot(a, a))
        if (!m) break
        b = [b[0] - m * a[0], b[1] - m * a[1]]
      }
      const area = Math.abs(det(a, b)),
        reach = Math.hypot(fh, fw)
      const ni = Math.trunc((Math.hypot(...b) * reach) / area) + 1,
        nj = Math.trunc((Math.hypot(...a) * reach) / area) + 1
      let clear = true
      for (let i = -ni; i <= ni; i++)
        for (let j = -nj; j <= nj; j++) {
          tick()
          const y = i * a[0] + j * b[0],
            x = i * a[1] + j * b[1]
          if (
            (y || x) &&
            Math.abs(y) <= cy &&
            Math.abs(x) <= cx &&
            forbidden(y, x)
          )
            clear = false
        }
      if (clear) {
        const key = JSON.stringify([a, b])
        if (!out.has(key)) out.set(key, [a, b, c.area])
        break
      }
    }
  }
  return [...out.values()].sort((a, b) => a[2] - b[2]).slice(0, 6)
}

function latticeSpots(valid: Grid, a: Vec, b: Vec, tick: () => void): Vec[] {
  const ph = Math.abs(a[0]) + Math.abs(b[0]),
    pw = Math.abs(a[1]) + Math.abs(b[1])
  const h = valid.length,
    w = valid[0]?.length ?? 0,
    determinant = det(a, b)
  const corners: Vec[] = [
    [-ph, -pw],
    [-ph, w],
    [h, -pw],
    [h, w],
  ]
  const ii = corners.map(([y, x]) => (b[1] * y - b[0] * x) / determinant)
  const jj = corners.map(([y, x]) => (-a[1] * y + a[0] * x) / determinant)
  const count = Array.from({ length: ph }, () => Array<number>(pw).fill(0))
  const offsets: Vec[] = []
  for (
    let i = Math.floor(Math.min(...ii));
    i <= Math.ceil(Math.max(...ii));
    i++
  )
    for (
      let j = Math.floor(Math.min(...jj));
      j <= Math.ceil(Math.max(...jj));
      j++
    ) {
      const oy = i * a[0] + j * b[0],
        ox = i * a[1] + j * b[1]
      if (oy >= h || ox >= w || oy + ph <= 0 || ox + pw <= 0) continue
      offsets.push([oy, ox])
      for (let y = 0; y < ph; y++)
        for (let x = 0; x < pw; x++) {
          tick()
          if (valid[oy + y]?.[ox + x]) count[y]![x]!++
        }
    }
  let py = 0,
    px = 0,
    best = -1
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++)
      if (count[y]![x]! > best) {
        best = count[y]![x]!
        py = y
        px = x
      }
  return offsets
    .map(([y, x]): Vec => [y + py, x + px])
    .filter(([y, x]) => Boolean(valid[y]?.[x]))
    .sort((a, b) => a[0] + a[1] - b[0] - b[1] || a[0] - b[0])
}

function pattern(
  r: OrganizerLatticeRequest,
  group: readonly OrganizerPatternItem[],
  spots: readonly Spot[],
  tick: () => void,
): OrganizerLatticeResult {
  const occ = r.blocked.map((row) => [...row]),
    mine = grid(occ.length, occ[0]!.length)
  let bbox: Box | null = null
  const placed: OrganizerPatternPlacement[] = [],
    failed: number[] = [],
    copies: OrganizerPatternPlacement[] = []
  const placement = (
    it: OrganizerPatternItem,
    s: Spot,
  ): OrganizerPatternPlacement => ({
    index: it.index,
    angle: s.shape.angle,
    x: s.x,
    y: s.y,
    center: [...it.center],
  })
  const stamp = ({ shape: s, x, y }: Spot) => {
    for (let dy = 0; dy < s.height; dy++)
      for (let dx = 0; dx < s.width; dx++) {
        tick()
        occ[y + s.pad + dy]![x + s.pad + dx] = true
      }
    bbox = bbox
      ? [
          Math.min(bbox[0], x),
          Math.min(bbox[1], y),
          Math.max(bbox[2], x + kw(s)),
          Math.max(bbox[3], y + kh(s)),
        ]
      : [x, y, x + kw(s), y + kh(s)]
  }
  const fits = ({ shape: s, x, y }: Spot) => {
    for (let dy = 0; dy < kh(s); dy++)
      for (let dx = 0; dx < kw(s); dx++) {
        tick()
        if (occ[y + dy]![x + dx] && !mine[y + dy]![x + dx]) return false
      }
    for (let dy = 0; dy < s.height; dy++)
      for (let dx = 0; dx < s.width; dx++) {
        tick()
        mine[y + s.pad + dy]![x + s.pad + dx] = true
      }
    return true
  }
  const greedy = (it: OrganizerPatternItem): Spot | null => {
    let best: Spot | null = null,
      score = Infinity
    for (const s of it.shapes) {
      tick()
      const valid = validGrid(occ, s, tick)
      let local: Spot | null = null,
        localScore = Infinity
      for (let y = 0; y < valid.length; y++)
        for (let x = 0; x < valid[y]!.length; x++)
          if (valid[y]![x]) {
            const area = bbox
              ? (Math.max(bbox[2], x + kw(s)) - Math.min(bbox[0], x)) *
                (Math.max(bbox[3], y + kh(s)) - Math.min(bbox[1], y))
              : kw(s) * kh(s)
            const value = area + 0.001 * (x + y)
            if (value < localScore) {
              localScore = value
              local = { shape: s, x, y }
            }
          }
      if (local && (!best || localScore < score * 0.99)) {
        best = local
        score = localScore
      }
    }
    return best
  }
  const rest = [...group]
  for (const spot of spots.slice(0, group.length))
    if (fits(spot)) {
      const it = rest.shift()!
      placed.push(placement(it, spot))
      stamp(spot)
    }
  for (const it of [
    ...rest,
    ...r.prepared.filter((it) => !group.includes(it)),
  ]) {
    const spot = greedy(it)
    if (spot) {
      placed.push(placement(it, spot))
      stamp(spot)
    } else failed.push(it.index)
  }
  const originalBox = bbox
  if (r.fill && !failed.length) {
    const seen = new Set<string>()
    let active = r.prepared.filter((it) => {
      if (seen.has(it.objectId)) return false
      seen.add(it.objectId)
      return true
    })
    let cursor = group.length
    while (active.length && copies.length < r.copies) {
      const still: OrganizerPatternItem[] = []
      for (const it of active) {
        tick()
        if (copies.length >= r.copies) break
        let spot: Spot | null = null,
          source = it
        if (it.objectId === group[0]!.objectId)
          while (cursor < spots.length) {
            const candidate = spots[cursor++]!
            if (fits(candidate)) {
              spot = candidate
              source = group[0]!
              break
            }
          }
        spot ??= greedy(it)
        if (spot) {
          stamp(spot)
          copies.push(placement(source, spot))
          still.push(it)
        }
      }
      active = still
    }
  }
  // Upstream _fill grows its local bbox only: the returned bbox covers originals.
  return { status: 'success', placed, failed, copies, bbox: originalBox }
}
