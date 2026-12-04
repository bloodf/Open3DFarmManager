// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/session.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/session.py

/**
 * What an apply keeps: the heights that still carry someone else's custom G-code, and the pauses of the
 * Embedder pockets the plan does not remove. Upstream reads both off the loaded job (`Session._user_layers`
 * and `Session._kept_pauses`); this port takes the same facts as explicit snapshots and returns the retained
 * records only. It reads no archive, writes nothing, calls no host and runs no G-code.
 *
 * Heights, coordinates and layer sizes are millimetres in the plate frame.
 */
import { snapUp, type Grid, type Matrix4 } from './embedder-plan'

/** mm a height read back from a float32 mesh may sit above the layer top it was built on (READ_SLACK). */
const READ_SLACK = 1e-4
/** PAUSE_PREFIX: an `extra` value that starts with it is an Embedder insertion pause. */
const PAUSE_PREFIX = 'Embedder:'
/**
 * threemf.PART_NAME_RE, `^Embedder (.+) \((embedded|open)\)$`. The optional final newline is Python's `$`,
 * which also matches just before one trailing newline.
 */
const PART_NAME_RE = /^Embedder (.+) \((embedded|open)\)\n?$/

/** Bounds on one selection, so a corrupt snapshot cannot make the pass unbounded. */
export const MAX_LAYERS = 100_000
export const MAX_ENTRIES = 10_000
export const MAX_PARTS_PER_ENTRY = 1_000
export const MAX_PARTS = 100_000
export const MAX_POSITIONS_PER_PART = 3_000_000
export const MAX_SCANNED_POSITIONS = 6_000_000
export const MAX_REMOVED_PART_IDS = 100_000

/** A project setting as the snapshot carries it: text, number, or absent. */
export type SettingValue = string | number | null

/** The two project settings the layer grid is built from. */
export interface LayerSettingsSnapshot {
  /** project_settings `layer_height`. */
  readonly layerHeight: SettingValue
  /** project_settings `initial_layer_print_height`. */
  readonly firstLayerHeight: SettingValue
}

/** One entry of custom_gcode_per_layer.xml, as the caller read it. */
export interface LayerSnapshot {
  readonly plate: number
  readonly topZ: number
  /** The layer's `extra` attribute; null when the snapshot does not carry it. */
  readonly extra: string | null
}

/** One part of a build item, as the caller read it. */
export interface PartSnapshot {
  readonly id: string
  readonly name: string
  readonly subtype: string
  /** Plate-frame vertices as x y z triples, already the float32 values the project stores. */
  readonly positions: readonly number[]
}

/** One build item (instance) on the plate. */
export interface EntrySnapshot {
  readonly objectId: string
  /** n-th instance of the object on the plate; 0 is the first. */
  readonly instance: number
  /** model_settings `layer_height` of the object, when it carries one. */
  readonly layerHeight: SettingValue
  readonly parts: readonly PartSnapshot[]
}

/**
 * The explicit plan this selection answers. Only the removal list changes the retained pauses: the pockets
 * an apply inserts get their own pauses and take no part in this selection.
 */
export interface KeptPausePlan {
  /** The plate the job was loaded for. */
  readonly plate: number
  readonly settings: LayerSettingsSnapshot
  readonly layers: readonly LayerSnapshot[]
  readonly entries: readonly EntrySnapshot[]
  /** Ids of the Embedder parts this apply removes. */
  readonly removedPartIds: readonly string[]
}

/**
 * Why a height is kept: `foreign` is someone else's custom G-code, `unknown` is a layer whose `extra`
 * attribute the snapshot does not carry. Both stay: an Embedder pause is never added over a height that may
 * already carry G-code.
 */
export type LayerOwnership = 'foreign' | 'unknown'

export interface RetainedLayer {
  readonly topZ: number
  readonly ownership: LayerOwnership
}

/** The insert a retained pocket is labelled with: upstream `Preset("kept", <label>, "magnet", "disc", 0, 0, 0, False)`. */
export interface KeptInsert {
  readonly id: 'kept'
  readonly label: string
  readonly kind: 'magnet'
  readonly shape: 'disc'
  readonly l: number
  readonly w: number
  readonly t: number
  readonly builtin: false
}

/**
 * The pocket a retained Embedder part contributes, as upstream builds it: an embedded pocket with no face,
 * no shape, no size and the identity transform. Only `insert.label`, `polarity` and `pauseZ` are read by the
 * pause planning that consumes it; the rest is kept so the record matches what upstream constructed.
 */
export interface KeptPocket {
  readonly insert: KeptInsert
  readonly mode: 'embedded'
  readonly face: string
  readonly shape: string
  readonly size: readonly [number, number, number]
  readonly transform: Matrix4
  readonly floor: null
  readonly top: null
  readonly pauseZ: number
  readonly cover: null
  readonly warnings: readonly string[]
  readonly turned: boolean
  readonly polarity: null
}

export interface KeptPauseRecord {
  /** The object the part belongs to; a negative part cuts every instance of it. */
  readonly objectId: string
  readonly partId: string
  readonly pocket: KeptPocket
  /** How many instances of the object print on the plate (upstream `Job.copies`). */
  readonly copies: number
}

/** `bad_request` is upstream's SessionError code; `too_large` is this port's own bound. */
export type RefusalCode = 'bad_request' | 'too_large'

export interface Refusal {
  readonly ok: false
  readonly code: RefusalCode
  readonly detail: string
}

export type KeptPauseSelection =
  | {
      readonly ok: true
      /** Heights that stay someone else's, in source order. */
      readonly retainedLayers: readonly RetainedLayer[]
      /** Retained Embedder pauses, in entry then part order. */
      readonly keptPauses: readonly KeptPauseRecord[]
    }
  | Refusal

type Result<T> = { readonly ok: true; readonly value: T } | Refusal

/** A part whose positions are not read until the part is a retained candidate. */
interface ParsedPart {
  readonly id: string
  readonly name: string
  readonly subtype: string
  readonly positions: unknown
}

interface ParsedEntry {
  readonly objectId: string
  readonly instance: number
  readonly layerHeight: SettingValue
  readonly parts: readonly ParsedPart[]
}

interface ParsedPlan {
  readonly plate: number
  readonly settings: LayerSettingsSnapshot
  readonly layers: readonly LayerSnapshot[]
  readonly entries: readonly ParsedEntry[]
  readonly removedPartIds: readonly string[]
}

function refuse(code: RefusalCode, detail: string): Refusal {
  return { ok: false, code, detail }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function isSettingValue(value: unknown): value is SettingValue {
  return (
    value === null || typeof value === 'string' || typeof value === 'number'
  )
}

/**
 * `_float`: a finite number, or null when the setting is absent, unreadable or not finite. Python's `float()`
 * also accepts digit groups such as `1_000`; a snapshot that carries one is read as unreadable here.
 */
function settingFloat(value: SettingValue): number | null {
  if (value === null) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = value.trim()
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * `_grid`: the object's own layer height, else the project's; the first layer height, else the layer height.
 * Null when either is missing or the grid would not be positive and finite, which upstream answers by
 * skipping the entry's parts.
 */
function layerGrid(
  settings: LayerSettingsSnapshot,
  entryLayerHeight: SettingValue,
): Grid | null {
  const height =
    settingFloat(entryLayerHeight) || settingFloat(settings.layerHeight)
  const first = settingFloat(settings.firstLayerHeight) || height
  if (first === null || height === null) return null
  if (!(first > 0 && height > 0 && Number.isFinite(first + height))) return null
  return { first, height }
}

/**
 * Python's `round(x, 6)`: ties-to-even on the exact binary float. Kept here because `round6` is private to
 * the sibling grid port and this unit owns only its own files.
 */
function round6(value: number): number {
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) >= 1e16) {
    return value
  }
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(value))
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n)
  const shift = (exponent === 0 ? -1022 : exponent - 1023) - 52
  const scaled = significand * 1_000_000n
  let rounded: bigint
  if (shift >= 0) {
    rounded = scaled << BigInt(shift)
  } else {
    const divisor = 1n << BigInt(-shift)
    const quotient = scaled / divisor
    const remainder = scaled % divisor
    rounded =
      quotient +
      (remainder * 2n > divisor ||
      (remainder * 2n === divisor && quotient % 2n !== 0n)
        ? 1n
        : 0n)
  }
  return (value < 0 ? -1 : 1) * (Number(rounded) / 1e6)
}

/** geometry.IDENTITY, as a fresh row-major matrix so no record shares one array. */
function identity(): Matrix4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

function parseSettings(value: unknown): Result<LayerSettingsSnapshot> {
  if (!isRecord(value)) {
    return refuse(
      'bad_request',
      'As alturas de camada do projeto são inválidas.',
    )
  }
  const layerHeight = value.layerHeight
  const firstLayerHeight = value.firstLayerHeight
  if (!isSettingValue(layerHeight) || !isSettingValue(firstLayerHeight)) {
    return refuse(
      'bad_request',
      'As alturas de camada do projeto são inválidas.',
    )
  }
  return { ok: true, value: { layerHeight, firstLayerHeight } }
}

function parseLayers(value: unknown): Result<readonly LayerSnapshot[]> {
  if (!Array.isArray(value)) {
    return refuse('bad_request', 'A lista de camadas do projeto é inválida.')
  }
  if (value.length > MAX_LAYERS) {
    return refuse(
      'too_large',
      `A lista de camadas excede o limite de ${MAX_LAYERS} itens.`,
    )
  }
  const items: readonly unknown[] = value
  const layers: LayerSnapshot[] = []
  for (const [index, layer] of items.entries()) {
    if (!isRecord(layer)) {
      return refuse(
        'bad_request',
        `A camada ${index + 1} do projeto é inválida.`,
      )
    }
    const plate = layer.plate
    const topZ = layer.topZ
    const extra = layer.extra
    if (
      !isSafeInteger(plate) ||
      typeof topZ !== 'number' ||
      !Number.isFinite(topZ)
    ) {
      return refuse(
        'bad_request',
        `A camada ${index + 1} do projeto tem altura ou placa inválida.`,
      )
    }
    if (extra !== null && typeof extra !== 'string') {
      return refuse(
        'bad_request',
        `A camada ${index + 1} do projeto tem metadados de pausa inválidos.`,
      )
    }
    layers.push({ plate, topZ, extra })
  }
  return { ok: true, value: layers }
}

function parseParts(
  value: readonly unknown[],
  objectNumber: number,
): Result<readonly ParsedPart[]> {
  const parts: ParsedPart[] = []
  for (const [index, part] of value.entries()) {
    if (!isRecord(part)) {
      return refuse(
        'bad_request',
        `A peça ${index + 1} do objeto ${objectNumber} é inválida.`,
      )
    }
    const id = part.id
    const name = part.name
    const subtype = part.subtype
    if (
      typeof id !== 'string' ||
      typeof name !== 'string' ||
      typeof subtype !== 'string'
    ) {
      // Guessing here could drop a pause the print still needs, so unknown part metadata is refused.
      return refuse(
        'bad_request',
        `A peça ${index + 1} do objeto ${objectNumber} tem metadados desconhecidos.`,
      )
    }
    parts.push({ id, name, subtype, positions: part.positions })
  }
  return { ok: true, value: parts }
}

function parseEntries(value: unknown): Result<readonly ParsedEntry[]> {
  if (!Array.isArray(value)) {
    return refuse('bad_request', 'A lista de objetos do projeto é inválida.')
  }
  if (value.length > MAX_ENTRIES) {
    return refuse(
      'too_large',
      `A lista de objetos excede o limite de ${MAX_ENTRIES} itens.`,
    )
  }
  const items: readonly unknown[] = value
  const entries: ParsedEntry[] = []
  let partCount = 0
  for (const [index, entry] of items.entries()) {
    if (!isRecord(entry)) {
      return refuse(
        'bad_request',
        `O objeto ${index + 1} do projeto é inválido.`,
      )
    }
    const objectId = entry.objectId
    const instance = entry.instance
    const layerHeight = entry.layerHeight
    const parts = entry.parts
    if (typeof objectId !== 'string') {
      return refuse(
        'bad_request',
        `O objeto ${index + 1} do projeto não tem identificador válido.`,
      )
    }
    if (!isSafeInteger(instance) || instance < 0) {
      return refuse(
        'bad_request',
        `O objeto ${index + 1} do projeto tem número de instância inválido.`,
      )
    }
    if (!isSettingValue(layerHeight)) {
      return refuse(
        'bad_request',
        `O objeto ${index + 1} do projeto tem altura de camada inválida.`,
      )
    }
    if (!Array.isArray(parts)) {
      return refuse(
        'bad_request',
        `A lista de peças do objeto ${index + 1} é inválida.`,
      )
    }
    if (parts.length > MAX_PARTS_PER_ENTRY) {
      return refuse(
        'too_large',
        `O objeto ${index + 1} tem mais de ${MAX_PARTS_PER_ENTRY} peças.`,
      )
    }
    partCount += parts.length
    if (partCount > MAX_PARTS) {
      return refuse('too_large', `O projeto tem mais de ${MAX_PARTS} peças.`)
    }
    const parsedParts = parseParts(parts, index + 1)
    if (!parsedParts.ok) return parsedParts
    entries.push({
      objectId,
      instance,
      layerHeight,
      parts: parsedParts.value,
    })
  }
  return { ok: true, value: entries }
}

function parseRemoved(value: unknown): Result<readonly string[]> {
  if (!Array.isArray(value)) {
    return refuse('bad_request', 'A lista de peças removidas é inválida.')
  }
  if (value.length > MAX_REMOVED_PART_IDS) {
    return refuse(
      'too_large',
      `A lista de peças removidas excede o limite de ${MAX_REMOVED_PART_IDS} itens.`,
    )
  }
  const items: readonly unknown[] = value
  const ids: string[] = []
  for (const [index, id] of items.entries()) {
    if (typeof id !== 'string') {
      return refuse(
        'bad_request',
        `O item ${index + 1} da lista de peças removidas não é um identificador.`,
      )
    }
    ids.push(id)
  }
  return { ok: true, value: ids }
}

function parsePlan(input: unknown): Result<ParsedPlan> {
  if (!isRecord(input)) {
    return refuse(
      'bad_request',
      'O plano de pausas retidas precisa ser um objeto.',
    )
  }
  const plate = input.plate
  if (!isSafeInteger(plate)) {
    return refuse('bad_request', 'O número da placa é inválido.')
  }
  const settings = parseSettings(input.settings)
  if (!settings.ok) return settings
  const layers = parseLayers(input.layers)
  if (!layers.ok) return layers
  const entries = parseEntries(input.entries)
  if (!entries.ok) return entries
  const removedPartIds = parseRemoved(input.removedPartIds)
  if (!removedPartIds.ok) return removedPartIds
  return {
    ok: true,
    value: {
      plate,
      settings: settings.value,
      layers: layers.value,
      entries: entries.value,
      removedPartIds: removedPartIds.value,
    },
  }
}

/**
 * Selects the user layers and the retained Embedder pauses of one apply, from explicit snapshots.
 *
 * A refusal means the snapshot is malformed or beyond a bound; nothing is mutated either way, and the
 * caller's arrays and objects are left as they were.
 */
export function selectKeptPauses(plan: KeptPausePlan): KeptPauseSelection {
  const parsed = parsePlan(plan)
  if (!parsed.ok) return parsed
  const { plate, settings, layers, entries, removedPartIds } = parsed.value

  const retainedLayers: RetainedLayer[] = []
  for (const layer of layers) {
    if (layer.plate !== plate) continue
    if (layer.extra !== null && layer.extra.startsWith(PAUSE_PREFIX)) continue
    retainedLayers.push({
      topZ: layer.topZ,
      ownership: layer.extra === null ? 'unknown' : 'foreign',
    })
  }

  const copies = new Map<string, number>()
  for (const entry of entries) {
    copies.set(entry.objectId, (copies.get(entry.objectId) ?? 0) + 1)
  }
  const removed = new Set(removedPartIds)

  const keptPauses: KeptPauseRecord[] = []
  let scanned = 0
  for (const [entryIndex, entry] of entries.entries()) {
    if (entry.instance !== 0) continue
    const grid = layerGrid(settings, entry.layerHeight)
    if (grid === null) continue
    for (const [partIndex, part] of entry.parts.entries()) {
      if (part.subtype !== 'negative_part') continue
      const matched = PART_NAME_RE.exec(part.name)
      if (matched === null) continue
      const label = matched[1]
      if (label === undefined || matched[2] !== 'embedded') continue
      if (removed.has(part.id)) continue
      const where = `A peça ${partIndex + 1} do objeto ${entryIndex + 1}`
      if (!Array.isArray(part.positions)) {
        return refuse('bad_request', `${where} tem posições inválidas.`)
      }
      const positions: readonly unknown[] = part.positions
      if (positions.length === 0) continue
      if (positions.length % 3 !== 0) {
        return refuse(
          'bad_request',
          `${where} tem posições que não formam triplas completas.`,
        )
      }
      if (positions.length > MAX_POSITIONS_PER_PART) {
        return refuse(
          'too_large',
          `${where} tem mais de ${MAX_POSITIONS_PER_PART} coordenadas.`,
        )
      }
      scanned += positions.length
      if (scanned > MAX_SCANNED_POSITIONS) {
        return refuse(
          'too_large',
          `O total de coordenadas lidas excede o limite de ${MAX_SCANNED_POSITIONS}.`,
        )
      }
      let maxZ = -Infinity
      for (let i = 2; i < positions.length; i += 3) {
        const z = positions[i]
        if (typeof z !== 'number' || !Number.isFinite(z)) {
          return refuse('bad_request', `${where} tem coordenada inválida.`)
        }
        if (z > maxZ) maxZ = z
      }
      const top = snapUp(grid, maxZ - READ_SLACK)
      keptPauses.push({
        objectId: entry.objectId,
        partId: part.id,
        copies: copies.get(entry.objectId) ?? 0,
        pocket: {
          insert: {
            id: 'kept',
            label,
            kind: 'magnet',
            shape: 'disc',
            l: 0,
            w: 0,
            t: 0,
            builtin: false,
          },
          mode: 'embedded',
          face: '',
          shape: '',
          size: [0, 0, 0],
          transform: identity(),
          floor: null,
          top: null,
          pauseZ: round6(top + grid.height),
          cover: null,
          warnings: [],
          turned: false,
          polarity: null,
        },
      })
    }
  }

  return { ok: true, retainedLayers, keptPauses }
}
