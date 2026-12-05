import {
  GCODE_HEAD_BYTES,
  GCODE_TAIL_BYTES,
  type GcodeByteSource,
} from './gcode-meta.ts'
import { readLibraryGcodeMetadata, type PrintFileMetadata } from './metadata.ts'
import {
  bufferSource,
  ZipArchive,
  ZipError,
  type ZipErrorCode,
  type ZipLimits,
  type ZipSource,
} from './zip.ts'

const MODEL_ENTRY = '3D/3dmodel.model'
const SLICE_INFO = 'Metadata/slice_info.config'
const PROJECT_SETTINGS = 'Metadata/project_settings.config'
const CONFIG_MAX_BYTES = 8 * 1024 * 1024
const THUMBNAIL_MAX_BYTES = 512 * 1024
const GCODE_HEAD = GCODE_HEAD_BYTES
const GCODE_TAIL = GCODE_TAIL_BYTES
const MAX_PLATES = 256
const MAX_ATTRIBUTE_VALUE_LENGTH = 16 * 1024
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export const UNSLICED_REASON =
  'Projeto sem G-code de placa: fatie no slicer e exporte novamente para poder iniciar a impressão.'

export interface ThreeMfFilament {
  id: number
  type?: string
  colour?: string
  usedMeters?: number
  usedGrams?: number
}

export interface ThreeMfObject {
  name: string
  skipped: boolean
}

export interface ThreeMfPlate {
  /** 1-based plate number as written by the slicer. */
  index: number
  /** True only when the plate carries G-code. */
  startable: boolean
  gcodePath?: string
  thumbnail?: { mimeType: 'image/png'; data: string }
  estimatedTimeSeconds?: number
  weightGrams?: number
  nozzleDiameter?: number
  printerModelId?: string
  filaments: ThreeMfFilament[]
  objects: ThreeMfObject[]
  /** Header and footer fields parsed from the plate G-code by the E17.2 parser. */
  gcode?: PrintFileMetadata
}

export interface ThreeMfProject {
  /** True when at least one plate has G-code. */
  sliced: boolean
  startable: boolean
  /** pt-BR reason shown when the project cannot be started. */
  unstartableReason?: string
  slicer?: string
  slicerVersion?: string
  printerModel?: string
  printerProfile?: string
  nozzleDiameter?: number
  /** Project-wide filament slots from project_settings.config. */
  filaments: ThreeMfFilament[]
  plates: ThreeMfPlate[]
}

export type ThreeMfResult =
  | { ok: true; project: ThreeMfProject }
  | {
      ok: false
      code: ZipErrorCode | 'not-3mf' | 'invalid-metadata'
      reason: string
    }

/** Reads a .3mf project without inflating anything beyond the configured zip limits. */
export async function readThreeMf(
  input: Uint8Array | ZipSource,
  limits: Partial<ZipLimits> = {},
  rejectNegativeUsage = false,
): Promise<ThreeMfResult> {
  try {
    const zip = await ZipArchive.open(
      input instanceof Uint8Array ? bufferSource(input) : input,
      limits,
    )
    if (!zip.has(MODEL_ENTRY))
      return {
        ok: false,
        code: 'not-3mf',
        reason: 'O arquivo não é um projeto 3MF: falta 3D/3dmodel.model.',
      }
    return { ok: true, project: await readProject(zip, rejectNegativeUsage) }
  } catch (error) {
    if (error instanceof InvalidUsageError)
      return {
        ok: false,
        code: 'invalid-metadata',
        reason: 'Os metadados do arquivo são inválidos.',
      }
    if (error instanceof ZipError)
      return { ok: false, code: error.code, reason: error.message }
    throw error
  }
}

class InvalidUsageError extends Error {}

async function readProject(
  zip: ZipArchive,
  rejectNegativeUsage: boolean,
): Promise<ThreeMfProject> {
  const sliceInfo = zip.has(SLICE_INFO)
    ? parseSliceInfo(
        decode(await zip.read(SLICE_INFO, CONFIG_MAX_BYTES)),
        rejectNegativeUsage,
      )
    : { header: new Map<string, string>(), plates: [] }
  const settings = zip.has(PROJECT_SETTINGS)
    ? parseSettings(decode(await zip.read(PROJECT_SETTINGS, CONFIG_MAX_BYTES)))
    : {}
  const gcodeByIndex = new Map<number, string>()
  for (const entry of zip.entries) {
    // Only the canonical name: a start request names `plate_<n>.gcode`, so
    // `plate_0` or a zero-padded alias must not stand for a startable plate.
    const match = /^Metadata\/plate_([1-9]\d{0,5})\.gcode$/i.exec(entry.name)
    if (match && !entry.directory)
      gcodeByIndex.set(Number(match[1]), entry.name)
  }
  const declared = new Map(
    sliceInfo.plates.map((plate) => [plate.index, plate]),
  )
  const indexes = [...new Set([...declared.keys(), ...gcodeByIndex.keys()])]
    .sort((a, b) => a - b)
    .slice(0, MAX_PLATES)
  const projectFilaments = settingsFilaments(settings)
  const plates: ThreeMfPlate[] = []
  for (const index of indexes) {
    const base = declared.get(index)
    const gcodePath = gcodeByIndex.get(index)
    const plate: ThreeMfPlate = {
      index,
      startable: gcodePath !== undefined,
      filaments: (base?.filaments ?? []).map((filament) => ({
        ...projectFilaments[filament.id - 1],
        ...filament,
      })),
      objects: base?.objects ?? [],
      ...(base?.estimatedTimeSeconds !== undefined && {
        estimatedTimeSeconds: base.estimatedTimeSeconds,
      }),
      ...(base?.weightGrams !== undefined && { weightGrams: base.weightGrams }),
      ...(base?.nozzleDiameter !== undefined && {
        nozzleDiameter: base.nozzleDiameter,
      }),
      ...(base?.printerModelId !== undefined && {
        printerModelId: base.printerModelId,
      }),
    }
    const thumbnail = await readThumbnail(zip, index)
    if (thumbnail) plate.thumbnail = thumbnail
    if (gcodePath) {
      plate.gcodePath = gcodePath
      plate.gcode = await readLibraryGcodeMetadata(
        await windowedSource(zip, gcodePath),
      )
    }
    plates.push(plate)
  }
  const sliced = plates.some((plate) => plate.startable)
  const slicer = sliceInfo.header.get('X-BBL-Client-Type')
  const version = sliceInfo.header.get('X-BBL-Client-Version')
  return {
    sliced,
    startable: sliced,
    ...(!sliced && { unstartableReason: UNSLICED_REASON }),
    ...(slicer && { slicer: slicer === 'slicer' ? 'Bambu Studio' : slicer }),
    ...(version && { slicerVersion: version }),
    ...(settings.printerModel && { printerModel: settings.printerModel }),
    ...(settings.printerProfile && { printerProfile: settings.printerProfile }),
    ...(settings.nozzleDiameter !== undefined && {
      nozzleDiameter: settings.nozzleDiameter,
    }),
    filaments: projectFilaments,
    plates,
  }
}

async function readThumbnail(
  zip: ZipArchive,
  index: number,
): Promise<ThreeMfPlate['thumbnail']> {
  const name = `Metadata/plate_${index}.png`
  const entry = zip.get(name)
  // The thumbnail is optional: omit it rather than let read() refuse the
  // project when either size (deflate can grow a PNG) is over the limit.
  if (
    !entry ||
    entry.directory ||
    entry.uncompressedSize > THUMBNAIL_MAX_BYTES ||
    entry.compressedSize > THUMBNAIL_MAX_BYTES
  )
    return undefined
  const data = await zip.read(name, THUMBNAIL_MAX_BYTES)
  if (!PNG_MAGIC.every((byte, i) => data[i] === byte)) return undefined
  return { mimeType: 'image/png', data: Buffer.from(data).toString('base64') }
}

/** Presents a bounded scan of a plate G-code entry as the random-access source the E17.2 parser expects. */
async function windowedSource(
  zip: ZipArchive,
  name: string,
): Promise<GcodeByteSource> {
  const { size, head, tail } = await zip.scan(name, GCODE_HEAD, GCODE_TAIL)
  const tailStart = size - tail.length
  // When the windows touch or overlap they hold the whole entry, and a read
  // may span both.
  const whole =
    tailStart <= head.length
      ? Buffer.concat([head, tail.subarray(head.length - tailStart)])
      : undefined
  return {
    size,
    async read(offset, length) {
      const end = Math.min(size, offset + length)
      if (whole) return whole.subarray(offset, end)
      if (end <= head.length) return head.subarray(offset, end)
      if (offset >= tailStart)
        return tail.subarray(offset - tailStart, end - tailStart)
      return new Uint8Array()
    },
  }
}

interface SliceInfoPlate extends Omit<
  ThreeMfPlate,
  'startable' | 'gcodePath' | 'thumbnail' | 'gcode'
> {}

function parseSliceInfo(
  xml: string,
  rejectNegativeUsage: boolean,
): {
  header: Map<string, string>
  plates: SliceInfoPlate[]
} {
  const header = new Map<string, string>()
  for (const tag of openTags(xml, 'header_item')) {
    const attrs = attributes(tag.attributes)
    const key = attrs.get('key')
    const value = attrs.get('value')
    if (key && value) header.set(key, value)
  }
  const plates: SliceInfoPlate[] = []
  for (const body of plateBodies(xml)) {
    const meta = new Map<string, string>()
    for (const tag of openTags(body, 'metadata')) {
      const attrs = attributes(tag.attributes)
      const key = attrs.get('key')
      if (key) meta.set(key, attrs.get('value') ?? '')
    }
    const index = integer(meta.get('index'))
    if (index === undefined || index < 1 || plates.length >= MAX_PLATES)
      continue
    const filaments: ThreeMfFilament[] = []
    for (const tag of openTags(body, 'filament')) {
      const attrs = attributes(tag.attributes)
      const id = integer(attrs.get('id'))
      if (id === undefined || id < 1) continue
      const filament: ThreeMfFilament = { id }
      const type = attrs.get('type')
      const colour = attrs.get('color')
      const meters = number(attrs.get('used_m'))
      const grams = number(attrs.get('used_g'))
      if (rejectNegativeUsage) {
        validateLibraryUsage(attrs.get('used_m'))
        validateLibraryUsage(attrs.get('used_g'))
      }
      if (type) filament.type = type
      if (colour) filament.colour = colour
      if (meters !== undefined && meters >= 0) filament.usedMeters = meters
      if (grams !== undefined && grams >= 0) filament.usedGrams = grams
      filaments.push(filament)
    }
    const objects: ThreeMfObject[] = []
    for (const tag of openTags(body, 'object')) {
      const attrs = attributes(tag.attributes)
      const name = attrs.get('name')
      if (name) objects.push({ name, skipped: attrs.get('skipped') === 'true' })
    }
    const plate: SliceInfoPlate = { index, filaments, objects }
    const prediction = number(meta.get('prediction'))
    if (rejectNegativeUsage) validateLibraryUsage(meta.get('weight'))
    const weight = number(meta.get('weight'))
    const nozzle = number(meta.get('nozzle_diameters')?.split(/[;,]/)[0])
    const model = meta.get('printer_model_id')
    if (prediction !== undefined && prediction >= 0)
      plate.estimatedTimeSeconds = prediction
    if (weight !== undefined && weight >= 0) plate.weightGrams = weight
    if (nozzle !== undefined && nozzle > 0) plate.nozzleDiameter = nozzle
    if (model) plate.printerModelId = model
    plates.push(plate)
  }
  return { header, plates }
}

/**
 * Each `<name ...>` tag in document order, in one pass: a regex such as
 * `<name\b[^>]*>` rescans to the end for every tag that never closes.
 */
function* openTags(
  xml: string,
  name: string,
): Generator<{ attributes: string; end: number }> {
  const open = new RegExp(`<${name}(?=[\\s/>])`, 'g')
  while (open.exec(xml)) {
    const close = xml.indexOf('>', open.lastIndex)
    if (close < 0) return
    const attributes = xml.slice(open.lastIndex, close)
    open.lastIndex = close + 1
    yield { attributes, end: close + 1 }
  }
}

/** Contents of each `<plate>…</plate>` block. */
function* plateBodies(xml: string): Generator<string> {
  let from = 0
  for (
    let close = xml.indexOf('</plate>');
    close >= 0;
    close = xml.indexOf('</plate>', from)
  ) {
    const block = xml.slice(from, close)
    from = close + '</plate>'.length
    // The innermost opening tag wins, so an unterminated or self-closing
    // block before it contributes nothing to this plate.
    let start: number | undefined
    for (const tag of openTags(block, 'plate')) start = tag.end
    if (start !== undefined) yield block.slice(start)
  }
}

interface ProjectSettings {
  printerModel?: string
  printerProfile?: string
  nozzleDiameter?: number
  filamentTypes?: string[]
  filamentColours?: string[]
}

function parseSettings(text: string): ProjectSettings {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const first = (value: unknown) => (Array.isArray(value) ? value[0] : value)
  const text1 = (value: unknown) =>
    typeof first(value) === 'string' && first(value) !== ''
      ? (first(value) as string)
      : undefined
  const list = (value: unknown) =>
    Array.isArray(value)
      ? value.slice(0, 64).map((item) => (typeof item === 'string' ? item : ''))
      : undefined
  const settings: ProjectSettings = {}
  const model = text1(record['printer_model'])
  const profile = text1(record['printer_settings_id'])
  const nozzle = number(text1(record['nozzle_diameter']))
  const types = list(record['filament_type'])
  const colours = list(record['filament_colour'])
  if (model) settings.printerModel = model
  if (profile) settings.printerProfile = profile
  if (nozzle !== undefined && nozzle > 0) settings.nozzleDiameter = nozzle
  if (types) settings.filamentTypes = types
  if (colours) settings.filamentColours = colours
  return settings
}

function settingsFilaments(settings: ProjectSettings): ThreeMfFilament[] {
  const count = Math.max(
    settings.filamentTypes?.length ?? 0,
    settings.filamentColours?.length ?? 0,
  )
  return Array.from({ length: count }, (_, i): ThreeMfFilament => {
    const type = settings.filamentTypes?.[i]
    const colour = settings.filamentColours?.[i]
    return { id: i + 1, ...(type && { type }), ...(colour && { colour }) }
  })
}

function attributes(source: string): Map<string, string> {
  const map = new Map<string, string>()
  let i = 0
  while (i < source.length) {
    if (!/[A-Za-z_]/.test(source[i]!)) {
      i++
      continue
    }
    const start = i++
    while (i < source.length && /[\w:.-]/.test(source[i]!)) i++
    const name = source.slice(start, i)
    while (i < source.length && /\s/.test(source[i]!)) i++
    if (source[i] !== '=') continue
    i++
    while (i < source.length && /\s/.test(source[i]!)) i++
    const quote = source[i]
    if (quote !== '"' && quote !== "'") continue
    const valueStart = ++i
    while (i < source.length && source[i] !== quote) i++
    if (i === source.length) break
    if (i - valueStart <= MAX_ATTRIBUTE_VALUE_LENGTH)
      map.set(name, unescapeXml(source.slice(valueStart, i)))
    i++
  }
  return map
}

function unescapeXml(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (_, entity: string) => {
      const lower = entity.toLowerCase()
      if (lower === 'amp') return '&'
      if (lower === 'lt') return '<'
      if (lower === 'gt') return '>'
      if (lower === 'quot') return '"'
      if (lower === 'apos') return "'"
      const code = lower.startsWith('#x')
        ? Number.parseInt(lower.slice(2), 16)
        : Number.parseInt(lower.slice(1), 10)
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    },
  )
}

function decode(data: Uint8Array): string {
  return new TextDecoder().decode(data)
}

/** Strict refusal only; extraction retains the source decimal grammar below. */
function validateLibraryUsage(value: string | undefined): void {
  if (value === undefined) return
  const match = /^\s*([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/.exec(
    value,
  )
  if (!match) return
  // Inspect the mantissa before conversion: negative nonzero values can underflow to -0.
  if (
    (match[1] === '-' && /[1-9]/.test(match[2]!)) ||
    !Number.isFinite(Number(value))
  )
    throw new InvalidUsageError()
}

function number(value: string | undefined): number | undefined {
  if (value === undefined || !/^\s*-?\d+(?:\.\d+)?\s*$/.test(value))
    return undefined
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : undefined
}

function integer(value: string | undefined): number | undefined {
  const n = number(value)
  return n !== undefined && Number.isInteger(n) ? n : undefined
}
