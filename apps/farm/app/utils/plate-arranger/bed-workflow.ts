// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// Package.bed, Package.prime_tower and Package.clearance are reused through the source ports.
import {
  clearance,
  usableBedSpacing,
} from '../../../../../packages/shared/src/orca-organizer/organizer-bed.ts'
import {
  organizerBed,
  primeTower,
  type OrganizerPoint,
  type PrimeTowerItem,
} from '../../../../../packages/shared/src/orca-organizer/organizer-prime-tower.ts'
import { arrangePlate, parseShapes, type Cell } from './index.ts'

class WorkflowError extends Error {}

type Identity = { project: string; revision: string; plate: number }
type Geometry =
  | { kind: 'rectangle'; width: number; height: number }
  | { kind: 'project'; source: string; expected: Identity; cellMm: number }
export type BedWorkflowInput = {
  text: string
  spacing: number
  rotate: boolean
  geometry: Geometry
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new WorkflowError('Dados do projeto inválidos.')
  return value as Record<string, unknown>
}
function identity(value: unknown): Identity {
  const input = record(value)
  if (
    typeof input.project !== 'string' ||
    !input.project.trim() ||
    input.project.length > 120 ||
    typeof input.revision !== 'string' ||
    !input.revision.trim() ||
    input.revision.length > 120 ||
    typeof input.plate !== 'number' ||
    !Number.isInteger(input.plate) ||
    input.plate < 1 ||
    input.plate > 100
  )
    throw new WorkflowError('Informe projeto, versão e placa válidos.')
  return {
    project: input.project,
    revision: input.revision,
    plate: input.plate,
  }
}
function polygon(points: readonly OrganizerPoint[]): readonly OrganizerPoint[] {
  if (
    points.length < 3 ||
    points.length > 64 ||
    points.some((point) =>
      point.some((n) => !Number.isFinite(n) || Math.abs(n) > 100000),
    )
  )
    throw new WorkflowError('Polígono da placa inválido ou fora dos limites.')
  // Reject self intersections and repeated adjacent points before computing area.
  const cross = (a: OrganizerPoint, b: OrganizerPoint, c: OrganizerPoint) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const between = (a: OrganizerPoint, b: OrganizerPoint, c: OrganizerPoint) =>
    cross(a, b, c) === 0 &&
    c[0] >= Math.min(a[0], b[0]) &&
    c[0] <= Math.max(a[0], b[0]) &&
    c[1] >= Math.min(a[1], b[1]) &&
    c[1] <= Math.max(a[1], b[1])
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]!
    if (a[0] === b[0] && a[1] === b[1])
      throw new WorkflowError('Polígono da placa inválido.')
    for (let j = i + 2; j < points.length; j++) {
      if ((j + 1) % points.length === i) continue
      const c = points[j]!,
        d = points[(j + 1) % points.length]!
      if (
        (cross(a, b, c) * cross(a, b, d) < 0 &&
          cross(c, d, a) * cross(c, d, b) < 0) ||
        between(a, b, c) ||
        between(a, b, d) ||
        between(c, d, a) ||
        between(c, d, b)
      )
        throw new WorkflowError('O polígono da placa se cruza.')
    }
  }
  if (area(points) <= 1e-9)
    throw new WorkflowError('Polígono da placa sem área.')
  return points
}
function area(points: readonly OrganizerPoint[]): number {
  return (
    Math.abs(
      points.reduce((sum, a, i) => {
        const b = points[(i + 1) % points.length]!
        return sum + a[0] * b[1] - a[1] * b[0]
      }, 0),
    ) / 2
  )
}
/** Local conservative raster adaptation: clip the polygon to the complete cell square.
 * Upstream _bed_grid uses centre samples and dilation; this subset requires full-cell containment. */
function overlap(
  points: readonly OrganizerPoint[],
  x: number,
  y: number,
): number {
  let clipped = [...points]
  for (const [axis, bound, sign] of [
    [0, x, 1],
    [0, x + 1, -1],
    [1, y, 1],
    [1, y + 1, -1],
  ] as const) {
    const output: OrganizerPoint[] = []
    for (const [i, a] of clipped.entries()) {
      const b = clipped[(i + 1) % clipped.length]!
      const insideA = sign * (a[axis] - bound) >= 0,
        insideB = sign * (b[axis] - bound) >= 0
      if (insideA) output.push(a)
      if (insideA !== insideB) {
        const t = (bound - a[axis]) / (b[axis] - a[axis])
        output.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
      }
    }
    clipped = output
  }
  return area(clipped)
}
function items(value: unknown): PrimeTowerItem[] {
  if (!Array.isArray(value) || value.length > 12)
    throw new WorkflowError(
      'Informe os materiais de até 12 objetos do projeto.',
    )
  return value.map((entry: unknown) => {
    const item = record(entry)
    if (
      typeof item.printable !== 'boolean' ||
      typeof item.painted !== 'boolean' ||
      typeof item.partCount !== 'number' ||
      !Number.isInteger(item.partCount) ||
      item.partCount < 0 ||
      item.partCount > 100 ||
      !Array.isArray(item.filaments) ||
      item.filaments.length > 16 ||
      !item.filaments.every(
        (n: unknown) =>
          typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255,
      )
    )
      throw new WorkflowError('Materiais dos objetos inválidos.')
    return {
      printable: item.printable,
      painted: item.painted,
      partCount: item.partCount,
      filaments: item.filaments,
    }
  })
}

/** Public operator workflow: explicit bounded raster geometry, never a 3MF reader/writer. */
export function arrangeBedWorkflow(input: BedWorkflowInput) {
  try {
    return arrange(input)
  } catch (cause) {
    if (cause instanceof WorkflowError) throw cause
    throw new WorkflowError(
      'Não foi possível organizar: confira a geometria, a configuração e os materiais informados.',
    )
  }
}
function configValue(
  value: unknown,
): Exclude<Parameters<typeof clearance>[0]['plateSequence'], undefined> {
  if (value === undefined) return null
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  )
    return value
  if (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        typeof entry === 'string' || typeof entry === 'number',
    )
  )
    return value
  throw new WorkflowError('Configuração da folga inválida.')
}
function arrange(input: BedWorkflowInput) {
  if (input.geometry.kind === 'rectangle') {
    const { width, height } = input.geometry
    return {
      ...arrangePlate({ ...input, width, height }),
      width,
      height,
      allowed: undefined,
      blocked: [] as Cell[],
      cellMm: undefined,
      origin: [0, 0] as const,
      identity: undefined,
    }
  }
  const { source, cellMm } = input.geometry
  if (source.length > 20000)
    throw new WorkflowError('Use até 20.000 caracteres nos dados do projeto.')
  if (!Number.isFinite(cellMm) || cellMm <= 0 || cellMm > 1000)
    throw new WorkflowError('Informe uma escala válida em mm por célula.')
  const data = record(JSON.parse(source)),
    selected = identity(data.identity),
    expected = identity(input.geometry.expected)
  if (
    selected.project !== expected.project ||
    selected.revision !== expected.revision ||
    selected.plate !== expected.plate
  )
    throw new WorkflowError(
      'Os dados não correspondem ao projeto, à versão e à placa selecionados. Atualize a origem.',
    )
  const config = record(data.config),
    bed = organizerBed(config)
  if (!bed.printable)
    throw new WorkflowError(
      'Área de impressão não informada. Escolha a placa retangular ou forneça a geometria.',
    )
  const printable = polygon(bed.printable),
    excluded = bed.excludes.map(polygon)
  const sourceItems = items(data.items)
  if (sourceItems.length !== parseShapes(input.text).length)
    throw new WorkflowError(
      'Informe os materiais de cada peça, na mesma ordem das formas.',
    )
  const tower = primeTower({
    plate: selected.plate,
    config,
    items: sourceItems,
  })
  const requiresTower =
    new Set(
      sourceItems
        .filter((item) => item.printable && item.partCount > 0)
        .flatMap((item) => item.filaments),
    ).size >= 2 ||
    sourceItems.some(
      (item) => item.printable && item.partCount > 0 && item.painted,
    )
  const enabled = Array.isArray(config.enable_prime_tower)
    ? config.enable_prime_tower[0]
    : config.enable_prime_tower
  if (
    requiresTower &&
    !tower &&
    (enabled === true ||
      enabled === 1 ||
      (typeof enabled === 'string' &&
        ['1', 'true'].includes(enabled.trim().toLowerCase())))
  )
    throw new WorkflowError('Posição da torre de purga não informada.')
  const reserved = [...excluded, ...(tower ?? []).map(polygon)]
  const minX = Math.min(...printable.map(([x]) => x)),
    minY = Math.min(...printable.map(([, y]) => y))
  const width = Math.ceil(
      (Math.max(...printable.map(([x]) => x)) - minX) / cellMm,
    ),
    height = Math.ceil(
      (Math.max(...printable.map(([, y]) => y)) - minY) / cellMm,
    )
  if (width < 1 || height < 1 || width > 48 || height > 48)
    throw new WorkflowError(
      'A geometria deve caber em até 48 × 48 células. Ajuste a escala.',
    )
  const clearanceMm = clearance({
    config: {
      print_sequence: configValue(config.print_sequence),
      extruder_clearance_radius: configValue(config.extruder_clearance_radius),
      extruder_clearance_max_radius: configValue(
        config.extruder_clearance_max_radius,
      ),
    },
    plateSequence: configValue(data.plateSequence),
  })
  if (!Number.isFinite(clearanceMm) || clearanceMm < 0)
    throw new WorkflowError('Folga de impressão inválida.')
  const spacing = usableBedSpacing({
    bed: printable,
    spacing: input.spacing * cellMm,
    clearanceMm,
  })
  if (
    spacing.kind !== 'usable' ||
    !Number.isFinite(spacing.spacing) ||
    spacing.spacing / cellMm > 4
  )
    throw new WorkflowError(
      'Espaçamento ou folga de impressão incompatível com a placa e a escala.',
    )
  const scaled = (points: readonly OrganizerPoint[]) =>
    points.map(([x, y]): OrganizerPoint => [
      (x - minX) / cellMm,
      (y - minY) / cellMm,
    ])
  const boundary = scaled(printable),
    obstacles = reserved.map(scaled),
    allowed: Cell[] = [],
    blocked: Cell[] = []
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (overlap(boundary, x, y) >= 1 - 1e-9) allowed.push({ x, y })
      if (obstacles.some((points) => overlap(points, x, y) > 1e-9))
        blocked.push({ x, y })
    }
  return {
    ...arrangePlate({
      ...input,
      width,
      height,
      spacing: spacing.spacing / cellMm,
      allowed,
      occupied: blocked,
    }),
    width,
    height,
    allowed,
    blocked,
    cellMm,
    origin: [minX, minY] as const,
    identity: selected,
  }
}
