// SPDX-License-Identifier: AGPL-3.0-or-later
// Original implementation of the bbox-quarter-v1 placement stage described in
// docs/roadmap/organizer-application-design.md. Orchestration and the fit rule
// reuse the shared organizer ports; no upstream code is copied here.

import { usableBedSpacing } from '../orca-organizer/organizer-bed.ts'
import {
  organizerNest,
  organizerPatternFits,
  type OrganizerBBox,
  type OrganizerGrid,
  type OrganizerLayout,
  type OrganizerNestItem,
  type OrganizerPlacement,
  type OrganizerPrepared,
  type OrganizerShape,
} from '../orca-organizer/organizer-nest.ts'
import { plateOrigin } from '../orca-organizer/organizer-plate-origin.ts'
import {
  PLATE_MODEL_PROFILE,
  type Matrix4,
  type PlateItemKey,
  type PlateModel,
  type RectMm,
} from './3mf-plate-model.ts'

/**
 * Pure placement plan for one validated plate: same build items, quarter turns
 * only, no copies, no fill, no centring, no partial success. The result is an
 * untrusted proposal; a writer must recompute it from verified source bytes.
 */
export const PLATE_ARRANGEMENT_ALGORITHM = 'bbox-quarter-v1'

/** Largest requested spacing accepted, in millimetres. */
export const MAX_ARRANGEMENT_SPACING_MM = 20
/** Default and maximum number of candidate spots evaluated per plan. */
export const DEFAULT_ARRANGEMENT_SEARCH_STEPS = 16_777_216
/** Items accepted on one plate, matching the reader's default budget. */
export const MAX_ARRANGEMENT_ITEMS = 64

const CHECK_INTERVAL = 65_536
const GRID_CELLS_PER_SIDE = 512
const MAX_PLATES = 256

export type PlateArrangementRefusalCode =
  | 'invalid-model'
  | 'invalid-choices'
  | 'invalid-options'
  | 'unsupported-item'
  | 'unknown-clearance'
  | 'spacing-too-large'
  | 'does-not-fit'
  | 'no-change'
  | 'search-exhausted'
  | 'cancelled'

const REASONS: Readonly<Record<PlateArrangementRefusalCode, string>> = {
  'invalid-model': 'Os dados da placa são inválidos.',
  'invalid-choices': 'As opções de organização são inválidas.',
  'invalid-options': 'As opções internas de organização são inválidas.',
  'unsupported-item':
    'A placa tem um objeto marcado como não imprimível e não pode ser organizada.',
  'unknown-clearance': 'A folga do extrusor é desconhecida.',
  'spacing-too-large':
    'O espaçamento escolhido é grande demais para o tamanho da mesa.',
  'does-not-fit': 'Nem todos os objetos cabem na placa com essas opções.',
  'no-change': 'A organização não mudaria a posição de nenhum objeto.',
  'search-exhausted': 'A busca por posições excedeu o limite de tentativas.',
  cancelled: 'A organização foi cancelada.',
}

export interface PlateArrangementChoices {
  /** Must equal the model's plate. */
  readonly plate: number
  /** Requested gap in millimetres, finite, in [0, 20]. */
  readonly spacingMm: number
  readonly quarterTurns: boolean
}

export interface PlateArrangementOptions {
  readonly signal?: AbortSignal
  /** Positive integer, at most DEFAULT_ARRANGEMENT_SEARCH_STEPS. */
  readonly maxSearchSteps?: number
}

export interface PlateArrangementItem {
  readonly key: PlateItemKey
  readonly quarterTurns: 0 | 1 | 2 | 3
  /** Kernel minimum cell [column, row] in the plate grid. */
  readonly spotCell: readonly [number, number]
  readonly beforeWorldMm: RectMm
  readonly afterWorldMm: RectMm
  /** Proposed build-item transform, row-major, column vectors. */
  readonly transform: Matrix4
}

export interface PlateArrangementPlan {
  readonly algorithm: typeof PLATE_ARRANGEMENT_ALGORITHM
  readonly plate: number
  readonly plateCount: number
  /** Plate-frame printable rectangle. */
  readonly bedMm: RectMm
  readonly plateOriginMm: readonly [number, number]
  readonly blockedMm: readonly RectMm[]
  readonly gridResolutionMm: number
  readonly requestedSpacingMm: number
  readonly effectiveSpacingMm: number
  readonly spacingSource: 'requested' | 'by-object-clearance'
  readonly quarterTurns: boolean
  /** Every model item, in build order. */
  readonly items: readonly PlateArrangementItem[]
}

export type PlateArrangementResult =
  | { readonly ok: true; readonly plan: PlateArrangementPlan }
  | {
      readonly ok: false
      readonly code: PlateArrangementRefusalCode
      readonly reason: string
    }

class Stop extends Error {
  constructor(readonly code: PlateArrangementRefusalCode) {
    super(code)
  }
}

function stop(code: PlateArrangementRefusalCode): never {
  throw new Stop(code)
}

// ---------------------------------------------------------------- validation

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function rect(value: unknown, positive: boolean): RectMm {
  if (!isRecord(value)) stop('invalid-model')
  const { minX, minY, maxX, maxY } = value
  if (!finite(minX) || !finite(minY) || !finite(maxX) || !finite(maxY))
    stop('invalid-model')
  if (positive ? maxX <= minX || maxY <= minY : maxX < minX || maxY < minY)
    stop('invalid-model')
  return { minX, minY, maxX, maxY }
}

function matrix(value: unknown): Matrix4 {
  if (!Array.isArray(value) || value.length !== 16 || !value.every(finite))
    stop('invalid-model')
  const m = value as unknown as Matrix4
  if (m[12] !== 0 || m[13] !== 0 || m[14] !== 0 || m[15] !== 1)
    stop('invalid-model')
  return m
}

interface Item extends OrganizerNestItem {
  readonly key: PlateItemKey
  readonly transform: Matrix4
  readonly bounds: RectMm
}

interface Checked {
  readonly model: PlateModel
  readonly bed: RectMm
  readonly origin: readonly [number, number]
  readonly blocked: readonly RectMm[]
  readonly items: readonly Item[]
  readonly clearanceMm: number
}

function checkKey(value: unknown): PlateItemKey {
  if (!isRecord(value)) stop('invalid-model')
  const { buildIndex, objectId, occurrence, name } = value
  if (
    !Number.isSafeInteger(buildIndex) ||
    (buildIndex as number) < 0 ||
    typeof objectId !== 'string' ||
    objectId === '' ||
    !Number.isSafeInteger(occurrence) ||
    (occurrence as number) < 0 ||
    typeof name !== 'string'
  )
    stop('invalid-model')
  return Object.freeze({
    buildIndex: buildIndex as number,
    objectId,
    occurrence: occurrence as number,
    name,
  })
}

function checkModel(value: unknown): Checked {
  if (!isRecord(value) || value.profile !== PLATE_MODEL_PROFILE)
    stop('invalid-model')
  const model = value as unknown as PlateModel
  const { plate, plateCount } = model
  if (
    !Number.isSafeInteger(plateCount) ||
    plateCount < 1 ||
    plateCount > MAX_PLATES ||
    !Number.isSafeInteger(plate) ||
    plate < 1 ||
    plate > plateCount
  )
    stop('invalid-model')
  const bed = rect(model.bedMm, true)
  const [ox, oy] = plateOrigin(
    plate,
    plateCount,
    bed.maxX - bed.minX,
    bed.maxY - bed.minY,
  )
  const origin = model.plateOriginMm
  if (
    !Array.isArray(origin) ||
    origin.length !== 2 ||
    origin[0] !== ox + 0 ||
    origin[1] !== oy + 0
  )
    stop('invalid-model')
  if (!Array.isArray(model.blockedMm)) stop('invalid-model')
  const blocked = model.blockedMm.map((r) => rect(r, false))

  if (model.printSequence === 'by-object') {
    if (!finite(model.clearanceMm) || model.clearanceMm < 0)
      stop('unknown-clearance')
  } else if (model.printSequence === 'by-layer') {
    if (model.clearanceMm !== 0) stop('invalid-model')
  } else stop('unknown-clearance')

  if (
    !Array.isArray(model.items) ||
    model.items.length === 0 ||
    model.items.length > MAX_ARRANGEMENT_ITEMS
  )
    stop('invalid-model')
  const area = {
    minX: ox + bed.minX,
    minY: oy + bed.minY,
    maxX: ox + bed.maxX,
    maxY: oy + bed.maxY,
  }
  const seen = new Set<number>()
  const occurrences = new Set<string>()
  const items = model.items.map((raw, index): Item => {
    if (!isRecord(raw)) stop('invalid-model')
    const key = checkKey(raw.key)
    if (seen.has(key.buildIndex)) stop('invalid-model')
    seen.add(key.buildIndex)
    const occurrence = `${key.objectId}\u0000${key.occurrence}`
    if (occurrences.has(occurrence)) stop('invalid-model')
    occurrences.add(occurrence)
    if (raw.printable !== true) {
      if (raw.printable === false) stop('unsupported-item')
      stop('invalid-model')
    }
    const transform = matrix(raw.transform)
    const bounds = rect(raw.worldBoundsMm, false)
    if (
      bounds.minX < area.minX ||
      bounds.maxX > area.maxX ||
      bounds.minY < area.minY ||
      bounds.maxY > area.maxY
    )
      stop('invalid-model')
    return {
      index,
      objectId: key.objectId,
      name: key.name,
      key,
      transform,
      bounds,
    }
  })
  return {
    model,
    bed,
    origin: [ox + 0, oy + 0],
    blocked,
    items,
    clearanceMm: model.clearanceMm,
  }
}

function checkChoices(value: unknown, plate: number): PlateArrangementChoices {
  if (!isRecord(value)) stop('invalid-choices')
  const { plate: chosen, spacingMm, quarterTurns } = value
  if (
    chosen !== plate ||
    !finite(spacingMm) ||
    spacingMm < 0 ||
    spacingMm > MAX_ARRANGEMENT_SPACING_MM ||
    typeof quarterTurns !== 'boolean'
  )
    stop('invalid-choices')
  return { plate, spacingMm: spacingMm + 0, quarterTurns }
}

function checkOptions(value: unknown): {
  readonly signal: AbortSignal | undefined
  readonly maxSteps: number
} {
  if (!isRecord(value)) stop('invalid-options')
  const { signal, maxSearchSteps } = value
  if (signal !== undefined && !(signal instanceof AbortSignal))
    stop('invalid-options')
  if (
    maxSearchSteps !== undefined &&
    (!Number.isSafeInteger(maxSearchSteps) ||
      (maxSearchSteps as number) < 1 ||
      (maxSearchSteps as number) > DEFAULT_ARRANGEMENT_SEARCH_STEPS)
  )
    stop('invalid-options')
  return {
    signal,
    maxSteps:
      (maxSearchSteps as number | undefined) ??
      DEFAULT_ARRANGEMENT_SEARCH_STEPS,
  }
}

// ---------------------------------------------------------------- grid

interface Grid {
  readonly r: number
  readonly cols: number
  readonly rows: number
  readonly pad: number
  /** Blocked cells only; a fresh copy seeds every placement pass. */
  readonly base: readonly (readonly number[])[]
}

function buildGrid(
  bed: RectMm,
  blocked: readonly RectMm[],
  spacing: number,
): Grid {
  const width = bed.maxX - bed.minX
  const height = bed.maxY - bed.minY
  const r = Math.max(
    1,
    Math.ceil(Math.max(width, height) / GRID_CELLS_PER_SIDE),
  )
  const cols = Math.floor(width / r)
  const rows = Math.floor(height / r)
  const base = Array.from({ length: rows }, () =>
    new Array<number>(cols).fill(0),
  )
  for (const b of blocked) {
    const i0 = Math.max(0, Math.floor((b.minX - bed.minX) / r))
    const i1 = Math.min(cols - 1, Math.floor((b.maxX - bed.minX) / r))
    const j0 = Math.max(0, Math.floor((b.minY - bed.minY) / r))
    const j1 = Math.min(rows - 1, Math.floor((b.maxY - bed.minY) / r))
    for (let j = j0; j <= j1; j++) {
      const row = base[j] as number[]
      for (let i = i0; i <= i1; i++) row[i] = 1
    }
  }
  return { r, cols, rows, pad: Math.ceil(spacing / r), base }
}

/** Rectangle of shared rows: O(w + h) memory for a full footprint. */
function filled(
  rows: number,
  cols: number,
  value: boolean,
): OrganizerGrid<boolean> {
  const row = Object.freeze(new Array<boolean>(cols).fill(value))
  return Object.freeze(new Array<readonly boolean[]>(rows).fill(row))
}

function footprint(item: Item, turn: 0 | 1, grid: Grid): OrganizerShape {
  const w = item.bounds.maxX - item.bounds.minX
  const h = item.bounds.maxY - item.bounds.minY
  const [ww, hh] = turn === 0 ? [w, h] : [h, w]
  const rawCols = Math.max(1, Math.ceil(ww / grid.r))
  const rawRows = Math.max(1, Math.ceil(hh / grid.r))
  return Object.freeze({
    angle: turn * 90,
    raw: filled(rawRows, rawCols, true),
    kernel: filled(rawRows + 2 * grid.pad, rawCols + 2 * grid.pad, true),
    pad: grid.pad,
  })
}

/** Summed-area table of occupied cells, (rows + 1) × (cols + 1). */
function prefix(occ: readonly (readonly number[])[], grid: Grid): Int32Array {
  const stride = grid.cols + 1
  const sums = new Int32Array((grid.rows + 1) * stride)
  for (let j = 0; j < grid.rows; j++) {
    const row = occ[j] as readonly number[]
    let line = 0
    for (let i = 0; i < grid.cols; i++) {
      line += (row[i] ?? 0) > 0 ? 1 : 0
      sums[(j + 1) * stride + i + 1] =
        (sums[j * stride + i + 1] as number) + line
    }
  }
  return sums
}

function regionSum(
  sums: Int32Array,
  stride: number,
  x: number,
  y: number,
  w: number,
  h: number,
): number {
  const a = sums[y * stride + x] as number
  const b = sums[y * stride + x + w] as number
  const c = sums[(y + h) * stride + x] as number
  const d = sums[(y + h) * stride + x + w] as number
  return d - b - c + a
}

type Center = readonly [number, number]

class Search {
  private steps = 0

  constructor(
    private readonly grid: Grid,
    private readonly maxSteps: number,
    private readonly signal: AbortSignal | undefined,
  ) {}

  check(): void {
    if (this.signal?.aborted === true) stop('cancelled')
  }

  private step(): void {
    if (++this.steps > this.maxSteps) stop('search-exhausted')
    if (this.steps % CHECK_INTERVAL === 0) this.check()
  }

  /** One greedy pass in the given order on a fresh copy of the blocked grid. */
  place(
    prepared: readonly OrganizerPrepared<Item, Center>[],
  ): OrganizerLayout<Item, Center, readonly (readonly number[])[]> {
    this.check()
    const { grid } = this
    const stride = grid.cols + 1
    const empty = filled(grid.rows, grid.cols, false)
    let occ: number[][] = grid.base.map((row) => [...row])
    let sums = prefix(occ, grid)
    const placed = new Map<number, OrganizerPlacement<Center>>()
    const failed: Item[] = []
    let bbox: OrganizerBBox = null
    for (const entry of prepared) {
      this.check()
      const spot = this.first(entry.shapes, sums, stride)
      if (spot === null) {
        failed.push(entry.item)
        continue
      }
      const [shape, x, y] = spot
      // Defensive agreement with the shared organizer fit rule.
      if (!organizerPatternFits(occ, empty, shape, x, y).ok)
        throw new Error('plate arrangement fit check disagreement')
      const kw = shape.kernel[0]?.length ?? 0
      const kh = shape.kernel.length
      const rw = shape.raw[0]?.length ?? 0
      const rh = shape.raw.length
      occ = occ.map((row, j) =>
        j < y + shape.pad || j >= y + shape.pad + rh
          ? row
          : row.map((cell, i) =>
              i >= x + shape.pad && i < x + shape.pad + rw ? 1 : cell,
            ),
      )
      sums = prefix(occ, grid)
      bbox =
        bbox === null
          ? [x, y, x + kw, y + kh]
          : [
              Math.min(bbox[0], x),
              Math.min(bbox[1], y),
              Math.max(bbox[2], x + kw),
              Math.max(bbox[3], y + kh),
            ]
      placed.set(entry.item.index, { shape, x, y, center: entry.center })
    }
    return { placed, failed, bbox, occ }
  }

  /** Rows, then columns, then turns: the first kernel that hits nothing. */
  private first(
    shapes: readonly OrganizerShape[],
    sums: Int32Array,
    stride: number,
  ): readonly [OrganizerShape, number, number] | null {
    const { cols, rows } = this.grid
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        for (const shape of shapes) {
          const kh = shape.kernel.length
          const kw = shape.kernel[0]?.length ?? 0
          if (x + kw > cols || y + kh > rows) continue
          this.step()
          if (regionSum(sums, stride, x, y, kw, kh) === 0) return [shape, x, y]
        }
      }
    }
    return null
  }
}

// ---------------------------------------------------------------- transform

function rotated(
  m: Matrix4,
  turns: 0 | 1 | 2 | 3,
  center: Center,
  shift: readonly [number, number],
): Matrix4 {
  const cos = [1, 0, -1, 0][turns] as number
  const sin = [0, 1, 0, -1][turns] as number
  const [cx, cy] = center
  // A = T(shift)·T(c)·Rz·T(−c); M' = A·M. Only XY rows change.
  const tx = shift[0] + cx - (cos * cx - sin * cy)
  const ty = shift[1] + cy - (sin * cx + cos * cy)
  const row = (k: number) =>
    [0, 1, 2, 3].map((c) => {
      const a = m[c] as number
      const b = m[4 + c] as number
      const v = k === 0 ? cos * a - sin * b : sin * a + cos * b
      const t = c === 3 ? (k === 0 ? tx : ty) : 0
      return v + t + 0
    })
  return Object.freeze([
    ...row(0),
    ...row(1),
    m[8],
    m[9],
    m[10],
    m[11],
    m[12],
    m[13],
    m[14],
    m[15],
  ]) as unknown as Matrix4
}

function sameMatrix(a: Matrix4, b: Matrix4): boolean {
  return a.every((value, i) => value === b[i])
}

// ---------------------------------------------------------------- entry point

function plan(
  modelInput: unknown,
  choicesInput: unknown,
  optionsInput: unknown,
): PlateArrangementPlan {
  const checked = checkModel(modelInput)
  const { model, bed, origin, items } = checked
  const choices = checkChoices(choicesInput, model.plate)
  const { signal, maxSteps } = checkOptions(optionsInput)
  if (signal?.aborted === true) stop('cancelled')

  const usable = usableBedSpacing({
    bed: [
      [bed.minX, bed.minY],
      [bed.maxX, bed.minY],
      [bed.maxX, bed.maxY],
      [bed.minX, bed.maxY],
    ],
    spacing: choices.spacingMm,
    clearanceMm: checked.clearanceMm,
  })
  if (usable.kind !== 'usable') stop('spacing-too-large')
  const spacing = usable.spacing
  const grid = buildGrid(bed, checked.blocked, spacing)
  const search = new Search(grid, maxSteps, signal)
  const turns: readonly (0 | 1)[] = choices.quarterTurns ? [0, 1] : [0]

  const result = organizerNest<Item, Center, readonly (readonly number[])[]>(
    items,
    { center: false, fill: false, copies: 0 },
    {
      footprintKey: (item) =>
        `${item.bounds.maxX - item.bounds.minX}x${item.bounds.maxY - item.bounds.minY}`,
      // Turns 2 and 3 repeat the footprints of 0 and 1, so they can never be
      // the first fit where 0 or 1 failed at the same spot.
      shapes: (item) => turns.map((turn) => footprint(item, turn, grid)),
      center: (item) => [
        (item.bounds.minX + item.bounds.maxX) / 2,
        (item.bounds.minY + item.bounds.maxY) / 2,
      ],
      place: (prepared) => search.place(prepared),
      latticeLayout: () => null,
      fill: () => [],
      centerLayout: (placed, _bbox, copies) => ({ placed, copies }),
    },
  )
  if (result.failed.length > 0 || result.copies.length > 0) stop('does-not-fit')

  let moved = false
  const out = items.map((item): PlateArrangementItem => {
    const placement = result.placed.get(item.index)
    if (placement === undefined) stop('does-not-fit')
    const turnsK = (placement.shape.angle / 90) as 0 | 1
    const w = item.bounds.maxX - item.bounds.minX
    const h = item.bounds.maxY - item.bounds.minY
    const [ww, hh] = turnsK === 0 ? [w, h] : [h, w]
    const minX = origin[0] + bed.minX + (placement.x + grid.pad) * grid.r
    const minY = origin[1] + bed.minY + (placement.y + grid.pad) * grid.r
    const [cx, cy] = placement.center
    const shift = [minX - (cx - ww / 2), minY - (cy - hh / 2)] as const
    const transform = rotated(item.transform, turnsK, placement.center, shift)
    if (!sameMatrix(transform, item.transform)) moved = true
    return Object.freeze({
      key: item.key,
      quarterTurns: turnsK,
      spotCell: Object.freeze([placement.x, placement.y] as const),
      beforeWorldMm: Object.freeze({ ...item.bounds }),
      afterWorldMm: Object.freeze({
        minX: minX + 0,
        minY: minY + 0,
        maxX: minX + ww + 0,
        maxY: minY + hh + 0,
      }),
      transform,
    })
  })
  if (!moved) stop('no-change')

  return Object.freeze({
    algorithm: PLATE_ARRANGEMENT_ALGORITHM,
    plate: model.plate,
    plateCount: model.plateCount,
    bedMm: Object.freeze({ ...bed }),
    plateOriginMm: Object.freeze([origin[0], origin[1]] as const),
    blockedMm: Object.freeze(
      checked.blocked.map((b) => Object.freeze({ ...b })),
    ),
    gridResolutionMm: grid.r,
    requestedSpacingMm: choices.spacingMm,
    effectiveSpacingMm: spacing,
    spacingSource:
      checked.clearanceMm > choices.spacingMm
        ? 'by-object-clearance'
        : 'requested',
    quarterTurns: choices.quarterTurns,
    items: Object.freeze(out),
  })
}

/**
 * Plans quarter-turn placement for every item of one validated plate. Never
 * mutates its inputs, never drops an item and never returns a partial plan:
 * any item that cannot be placed refuses the whole plan with a pt-BR reason.
 */
export function planPlateArrangement(
  model: PlateModel,
  choices: PlateArrangementChoices,
  options: PlateArrangementOptions = {},
): PlateArrangementResult {
  try {
    return { ok: true, plan: plan(model, choices, options) }
  } catch (error) {
    if (error instanceof Stop)
      return { ok: false, code: error.code, reason: REASONS[error.code] }
    throw error
  }
}
