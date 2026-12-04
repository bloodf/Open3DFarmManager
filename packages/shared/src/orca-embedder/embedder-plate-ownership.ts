// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Source: src/embedder/threemf.py, _model_settings (plate listing), _read (instance numbering),
// _plate_of, _bed.
//
// Deviation from source: the source reads Metadata/model_settings.config and
// Metadata/project_settings.config from the 3MF archive. This port reads nothing; the caller supplies
// explicit snapshots of those values. Records the source skipped silently (missing object id,
// non-digit instance id) and assignments it settled by first-wins (an instance listed on two plates,
// a repeated plater_id) are refused here instead. An instance the source left without a plate (None)
// is refused as `unassigned`. Any refusal rejects the whole resolution, like the source's read().

import {
  plateOrigin,
  type BedBounds,
  type Matrix4,
} from './embedder-variable-layers'

/** Upper bounds on supplied records; larger snapshots are refused, never truncated. */
export const PLATE_OWNERSHIP_LIMITS = {
  plates: 36,
  modelInstances: 10_000,
  buildItems: 10_000,
  objects: 10_000,
  partsPerObject: 1_000,
  printableAreaPoints: 256,
} as const

export type PlateOwnershipLimit = keyof typeof PLATE_OWNERSHIP_LIMITS

/** One <model_instance> metadata pair, values exactly as written (absent key = undefined). */
export interface ModelInstanceSnapshot {
  readonly objectId?: string
  readonly instanceId?: string
}

/** One <plate> of model_settings.config, in document order. */
export interface PlateSettingsSnapshot {
  readonly platerId?: string
  readonly modelInstances: readonly ModelInstanceSnapshot[]
}

export type PartBounds =
  readonly [] | readonly [number, number, number, number, number, number]

/** A part's subtype, part-to-object matrix and cached mesh box (min x y z, max x y z). */
export interface PartBoundsSnapshot {
  readonly subtype: string
  readonly matrix: Matrix4
  readonly bbox: PartBounds
}

/** One <build><item>, in build order; transform maps object to project coordinates. */
export interface BuildItemSnapshot {
  readonly objectId: string
  readonly transform: Matrix4
}

export type PrintableAreaValue = string | readonly string[]

export interface PlateOwnershipInput {
  /** null when the project has no model_settings.config. */
  readonly modelSettings: {
    readonly plates: readonly PlateSettingsSnapshot[]
  } | null
  /** project_settings.config printable_area; undefined when the key is absent. */
  readonly projectPrintableArea?: PrintableAreaValue | null | undefined
  /** Preset printable_area used only when the project lacks the key. */
  readonly fallbackPrintableArea?: PrintableAreaValue | null | undefined
  readonly items: readonly BuildItemSnapshot[]
  /** Parts per top-level object id; read only for items missing from model_settings. */
  readonly objects: ReadonlyMap<string, readonly PartBoundsSnapshot[]>
}

export type PlateSource = 'model_settings' | 'single_plate' | 'bounds'

export interface ItemPlate {
  /** Position in the supplied build item list. */
  readonly index: number
  readonly objectId: string
  /** 0-based repeat count of this object id among earlier build items. */
  readonly instance: number
  readonly plate: number
  readonly source: PlateSource
}

export interface PlateOwnershipSuccess {
  readonly ok: true
  readonly plateCount: number
  readonly items: readonly ItemPlate[]
}

export type PlateOwnershipRefusalCode =
  | 'limit_exceeded'
  | 'malformed_plate'
  | 'malformed_instance'
  | 'malformed_item'
  | 'malformed_geometry'
  | 'ambiguous_plate'
  | 'ambiguous_instance'
  | 'no_bed'
  | 'unknown_object'
  | 'unassigned'

export interface PlateOwnershipRefusal {
  readonly ok: false
  readonly code: PlateOwnershipRefusalCode
  readonly message: string
  readonly limit?: PlateOwnershipLimit
  readonly plate?: number
  readonly itemIndex?: number
  readonly objectId?: string
  readonly instance?: number
}

export type PlateOwnershipResult = PlateOwnershipSuccess | PlateOwnershipRefusal

const MESSAGES: Readonly<Record<PlateOwnershipRefusalCode, string>> = {
  limit_exceeded: 'O projeto excede o limite de registros suportado.',
  malformed_plate: 'Uma placa tem identificador inválido.',
  malformed_instance:
    'Uma instância listada na placa está incompleta ou inválida.',
  malformed_item: 'Um item de montagem está incompleto ou inválido.',
  malformed_geometry: 'A geometria de uma peça está inválida.',
  ambiguous_plate: 'Duas placas usam o mesmo identificador.',
  ambiguous_instance: 'A mesma instância está atribuída a mais de uma placa.',
  no_bed:
    'A área de impressão é desconhecida; não é possível distinguir as placas.',
  unknown_object:
    'Um item de montagem aponta para um objeto sem geometria informada.',
  unassigned: 'Não foi possível determinar a placa de uma instância.',
}

type RefusalDetail = Omit<PlateOwnershipRefusal, 'ok' | 'code' | 'message'>

function refuse(
  code: PlateOwnershipRefusalCode,
  detail: RefusalDetail = {},
): PlateOwnershipRefusal {
  return { ok: false, code, message: MESSAGES[code], ...detail }
}

const DIGITS = /^[0-9]+$/
const NUMBER = /^\s*[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\s*$/

function finiteMatrix(m: unknown): m is Matrix4 {
  return (
    Array.isArray(m) &&
    m.length === 16 &&
    m.every((v) => typeof v === 'number' && Number.isFinite(v))
  )
}

function validBounds(b: unknown): b is PartBounds {
  return (
    Array.isArray(b) &&
    (b.length === 0 ||
      (b.length === 6 &&
        b.every((v) => typeof v === 'number' && Number.isFinite(v))))
  )
}

function exceeds(count: number, limit: PlateOwnershipLimit): boolean {
  return count > PLATE_OWNERSHIP_LIMITS[limit]
}

/** Source _bed: printable area points "XxY" -> ((min x, min y), (max x, max y)), else null. */
export function printableAreaBounds(
  value: PrintableAreaValue | null | undefined,
): BedBounds | null {
  if (value === null || value === undefined) return null
  const points = typeof value === 'string' ? value.split(',') : value
  if (points.length > PLATE_OWNERSHIP_LIMITS.printableAreaPoints) return null
  const xs: number[] = []
  const ys: number[] = []
  for (const point of points) {
    const coords = String(point).split('x')
    if (coords.length < 2 || !coords.every((c) => NUMBER.test(c))) return null
    xs.push(Number(coords[0]))
    ys.push(Number(coords[1]))
  }
  if (xs.length < 3) return null
  return [
    [Math.min(...xs), Math.min(...ys)],
    [Math.max(...xs), Math.max(...ys)],
  ]
}

type Listing =
  | {
      readonly ok: true
      readonly plateCount: number
      readonly listed: ReadonlyMap<string, number>
    }
  | PlateOwnershipRefusal

const listingKey = (objectId: string, instance: number): string =>
  JSON.stringify([objectId, instance])

function readListing(settings: PlateOwnershipInput['modelSettings']): Listing {
  const plates = settings?.plates ?? []
  if (exceeds(plates.length, 'plates'))
    return refuse('limit_exceeded', { limit: 'plates' })
  const total = plates.reduce((n, p) => n + p.modelInstances.length, 0)
  if (exceeds(total, 'modelInstances'))
    return refuse('limit_exceeded', { limit: 'modelInstances' })
  const seenPlates = new Set<number>()
  const listed = new Map<string, number>()
  for (const [i, plate] of plates.entries()) {
    const raw = plate.platerId
    if (raw !== undefined && raw !== '' && !DIGITS.test(raw))
      return refuse('malformed_plate', { plate: i + 1 })
    const pid = raw ? Number(raw) : i + 1
    if (pid < 1) return refuse('malformed_plate', { plate: i + 1 })
    if (seenPlates.has(pid)) return refuse('ambiguous_plate', { plate: pid })
    seenPlates.add(pid)
    for (const mi of plate.modelInstances) {
      const instanceId = mi.instanceId || '0'
      if (!mi.objectId || !DIGITS.test(instanceId))
        return refuse('malformed_instance', { plate: pid })
      const instance = Number(instanceId)
      const key = listingKey(mi.objectId, instance)
      const prior = listed.get(key)
      if (prior !== undefined && prior !== pid)
        return refuse('ambiguous_instance', {
          plate: pid,
          objectId: mi.objectId,
          instance,
        })
      listed.set(key, pid)
    }
  }
  return { ok: true, plateCount: Math.max(1, plates.length), listed }
}

function applyXY(
  m: Matrix4,
  x: number,
  y: number,
  z: number,
): [number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
  ]
}

function mul(a: Matrix4, b: Matrix4): Matrix4 {
  const out: number[] = []
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[r * 4 + k]! * b[k * 4 + c]!
      out.push(sum)
    }
  return out as unknown as Matrix4
}

/** Source _plate_of: first plate whose area the item's normal-part boxes touch, else null. */
function plateByBounds(
  transform: Matrix4,
  parts: readonly PartBoundsSnapshot[],
  plateCount: number,
  bed: BedBounds,
): number | null {
  const xs: number[] = []
  const ys: number[] = []
  for (const part of parts) {
    const box = part.bbox
    if (part.subtype !== 'normal_part' || box.length === 0) continue
    const m = mul(transform, part.matrix)
    for (const x of [box[0], box[3]])
      for (const y of [box[1], box[4]])
        for (const z of [box[2], box[5]]) {
          const [px, py] = applyXY(m, x, y, z)
          xs.push(px)
          ys.push(py)
        }
  }
  if (xs.length === 0) return null
  const [[bx0, by0], [bx1, by1]] = bed
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)]
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)]
  for (let plate = 1; plate <= plateCount; plate++) {
    const [ox, oy] = plateOrigin(plate, plateCount, bed)
    if (
      minX <= ox + bx1 &&
      maxX >= ox + bx0 &&
      minY <= oy + by1 &&
      maxY >= oy + by0
    )
      return plate
  }
  return null
}

function checkObjects(
  objects: PlateOwnershipInput['objects'],
): PlateOwnershipRefusal | null {
  if (exceeds(objects.size, 'objects'))
    return refuse('limit_exceeded', { limit: 'objects' })
  for (const [objectId, parts] of objects) {
    if (exceeds(parts.length, 'partsPerObject'))
      return refuse('limit_exceeded', { limit: 'partsPerObject', objectId })
    if (!parts.every((p) => finiteMatrix(p.matrix) && validBounds(p.bbox)))
      return refuse('malformed_geometry', { objectId })
  }
  return null
}

/**
 * Plate of every build item: the model_settings listing for (object id, instance number) first, then
 * the source's bounding-box fallback. Identifiers are compared exactly; display names are never used.
 */
export function resolvePlateOwnership(
  input: PlateOwnershipInput,
): PlateOwnershipResult {
  if (exceeds(input.items.length, 'buildItems'))
    return refuse('limit_exceeded', { limit: 'buildItems' })
  const listing = readListing(input.modelSettings)
  if (!listing.ok) return listing
  const objectProblem = checkObjects(input.objects)
  if (objectProblem) return objectProblem
  const bed = printableAreaBounds(
    input.projectPrintableArea !== undefined
      ? input.projectPrintableArea
      : input.fallbackPrintableArea,
  )
  const seen = new Map<string, number>()
  const out: ItemPlate[] = []
  for (const [index, item] of input.items.entries()) {
    if (!item.objectId || !finiteMatrix(item.transform))
      return refuse('malformed_item', { itemIndex: index })
    const { objectId } = item
    const instance = seen.get(objectId) ?? 0
    seen.set(objectId, instance + 1)
    const where = { itemIndex: index, objectId, instance }
    const listed = listing.listed.get(listingKey(objectId, instance))
    if (listed !== undefined) {
      out.push({
        index,
        objectId,
        instance,
        plate: listed,
        source: 'model_settings',
      })
      continue
    }
    if (listing.plateCount === 1) {
      out.push({ index, objectId, instance, plate: 1, source: 'single_plate' })
      continue
    }
    if (bed === null) return refuse('no_bed', where)
    const parts = input.objects.get(objectId)
    if (parts === undefined) return refuse('unknown_object', where)
    const plate = plateByBounds(item.transform, parts, listing.plateCount, bed)
    if (plate === null) return refuse('unassigned', where)
    out.push({ index, objectId, instance, plate, source: 'bounds' })
  }
  return { ok: true, plateCount: listing.plateCount, items: out }
}
