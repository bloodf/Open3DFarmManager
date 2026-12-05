// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { bufferSource, ZipArchive, ZipError } from '../print-file/zip.ts'

const MAX_GCODE = 1024 ** 3
const MAX_METADATA = 8 * 1024 * 1024
const MAX_NAME = 4096

/** A printer filename, not a path or authorization to upload. */
export function remoteName(name: string): string {
  if (name.length > MAX_NAME) throw new RangeError('Name is too long')
  const base = name
    .replace(/(\.(gcode|3mf))+$/i, '')
    .replace(/[^\p{L}\p{N}_ .()+-]/gu, '_')
    .replace(/^[ .]+|[ .]+$/g, '')
  return (
    Array.from(base || 'kobracontrol')
      .slice(0, 120)
      .join('') + '.gcode'
  )
}

/** Preserve unknown task properties; only an explicit false feature disables an option. */
export function supportedTask(
  features: Readonly<Record<string, unknown>>,
  task: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result = { ...task }
  for (const [option, feature] of [
    ['auto_leveling', 'auto_leveling_support'],
    ['vibration_compensation', 'vibration_compensation_support'],
    ['flow_calibration', 'flow_calibration_support'],
    ['timelapse', 'camera_timelapse_support'],
  ]) {
    if (features[feature!] === false) result[option!] = false
  }
  return result
}

export type ConnectionObservation =
  | { kind: 'ready' }
  | { kind: 'wait'; timeoutSeconds: number }
  | { kind: 'refused'; reason: string; noCertificate: boolean }

/** Readiness observation only. A wait plan does not retry a physical command. */
export function observeReady(input: {
  connected: boolean
  printerPresent: boolean
  noCertificate: boolean
  error: string
  host: string
  waited: boolean
  timeoutSeconds?: number
}): ConnectionObservation {
  const timeout = input.timeoutSeconds ?? 10
  if (
    !Number.isFinite(timeout) ||
    timeout < 0 ||
    timeout > 600 ||
    input.host.length > MAX_NAME ||
    input.error.length > MAX_NAME
  )
    throw new RangeError('Invalid readiness input')
  if (input.connected && input.printerPresent) return { kind: 'ready' }
  if (!input.connected && !input.waited)
    return { kind: 'wait', timeoutSeconds: timeout }
  return {
    kind: 'refused',
    reason: input.error || `the printer at ${input.host} did not answer`,
    noCertificate: input.noCertificate,
  }
}

export type PlateResult =
  | {
      kind: 'plain'
      size: number
      weights: ReadonlyArray<readonly [number, number]>
    }
  | {
      kind: 'plate'
      name: string
      size: number
      weights: ReadonlyArray<readonly [number, number]>
    }
  | {
      kind: 'refused'
      reason:
        | 'too-large'
        | 'missing-plate'
        | 'invalid-archive'
        | 'unsupported-metadata'
      plate: number
    }

/** Selects an entry without extracting or sending its G-code. */
export async function plateSource(
  data: Uint8Array,
  plateIndex: string | number = 1,
): Promise<PlateResult> {
  const rawIndex = String(plateIndex)
  const candidate = /^\d+$/.test(rawIndex) ? Number(rawIndex) : 1
  const plate = Number.isSafeInteger(candidate) && candidate > 0 ? candidate : 1
  let zip: ZipArchive
  try {
    zip = await ZipArchive.open(bufferSource(data))
  } catch (error) {
    if (error instanceof ZipError && error.code === 'not-zip') {
      return data.byteLength > MAX_GCODE
        ? { kind: 'refused', reason: 'too-large', plate }
        : { kind: 'plain', size: data.byteLength, weights: [] }
    }
    return { kind: 'refused', reason: 'invalid-archive', plate }
  }
  const name = `Metadata/plate_${plate}.gcode`
  const entry = zip.entries.find(
    (item) => item.name === name && !item.directory,
  )
  if (!entry) return { kind: 'refused', reason: 'missing-plate', plate }
  if (entry.uncompressedSize > MAX_GCODE)
    return { kind: 'refused', reason: 'too-large', plate }
  let weights: ReadonlyArray<readonly [number, number]> = []
  const metadata = zip.entries.find(
    (item) => item.name === 'Metadata/slice_info.config' && !item.directory,
  )
  if (metadata && metadata.uncompressedSize <= MAX_METADATA) {
    try {
      const parsed = parseWeights(
        new TextDecoder('utf-8', { fatal: true }).decode(
          await zip.read(metadata.name, MAX_METADATA),
        ),
        plate,
      )
      if (parsed === undefined)
        return { kind: 'refused', reason: 'unsupported-metadata', plate }
      weights = parsed
    } catch (error) {
      if (error instanceof RangeError)
        return { kind: 'refused', reason: 'unsupported-metadata', plate }
      // Upstream treats corrupt or absent metadata as no weights.
    }
  }
  return { kind: 'plate', name, size: entry.uncompressedSize, weights }
}

function parseWeights(
  xml: string,
  plate: number,
): ReadonlyArray<readonly [number, number]> | undefined {
  const parsed = parseSliceInfoRecords(xml, plate, true)
  if (parsed === undefined) return undefined
  if (parsed === null) return []
  const weights = new Map<number, number>()
  for (const attrs of parsed.filaments) {
    const id = attrs.get('id')
    const used = attrs.get('used_g') || '0'
    if (
      id &&
      /^\s*[+-]?\d+\s*$/.test(id) &&
      /^\s*[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)\s*$/i.test(
        used,
      )
    ) {
      const index = Number(id) - 1
      if (Number.isSafeInteger(index)) weights.set(index, Number(used))
    }
  }
  return [...weights]
}

export function parseSliceInfoRecords(
  xml: string,
  plate: number,
  firstIndex = false,
):
  | {
      metadata: ReadonlyMap<string, string>
      filaments: ReadonlyArray<ReadonlyMap<string, string>>
    }
  | null
  | undefined {
  // Resolve simple internal entities within the metadata limit; external entities are refused.
  const entities = new Map<string, string>()
  const doctype = /<!DOCTYPE\s+[\w:.-]+\s*\[([\s\S]*?)\]\s*>/.exec(xml)
  if (doctype) {
    const declarations = doctype[1] ?? ''
    const entity = /\s*<!ENTITY\s+([\w:.-]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/gy
    let offset = 0
    let entityBytes = 0
    while (offset < declarations.length) {
      entity.lastIndex = offset
      const match = entity.exec(declarations)
      if (!match) {
        if (declarations.slice(offset).trim()) return undefined
        break
      }
      const value = decodeXml(match[2] ?? match[3] ?? '', entities)
      if (value === undefined || value.length > MAX_METADATA) return undefined
      entityBytes += value.length
      if (entityBytes > MAX_METADATA) return undefined
      entities.set(match[1]!, value)
      offset = entity.lastIndex
    }
    xml =
      xml.slice(0, doctype.index) + xml.slice(doctype.index + doctype[0].length)
  }
  if (/<!DOCTYPE/i.test(xml)) return undefined
  // XML tokens are processed in one bounded pass; malformed input yields no weights.
  const stack: string[] = []
  const plates: {
    metadata: Map<string, string>
    filaments: Map<string, string>[]
  }[] = []
  let active:
    | { metadata: Map<string, string>; filaments: Map<string, string>[] }
    | undefined
  let pos = 0
  let roots = 0
  const token =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g
  for (const match of xml.matchAll(token)) {
    if (match.index !== pos) return null
    const text = match[0]
    pos += text.length
    if (text.startsWith('<!--') || text.startsWith('<?')) continue
    if (!text.startsWith('<')) {
      if (
        (!stack.length && text.trim()) ||
        decodeXml(text, entities) === undefined
      )
        return null
      continue
    }
    if (text.startsWith('<![CDATA[')) continue
    if (text.startsWith('<!')) return null
    const close = /^<\/([\w:.-]+)\s*>$/.exec(text)
    if (close) {
      if (stack.pop() !== close[1]) return null
      if (close[1] === 'plate' && active) {
        plates.push(active)
        active = undefined
      }
      continue
    }
    const open =
      /^<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*)(\/?)>$/.exec(
        text,
      )
    if (!open) return null
    const tag = open[1]!
    if (!stack.length && ++roots > 1) return null
    const attrs = new Map<string, string>()
    for (const attr of open[2]!.matchAll(
      /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      if (attrs.has(attr[1]!)) return null
      const value = decodeXml(attr[2] ?? attr[3] ?? '', entities)
      if (value === undefined) return null
      attrs.set(attr[1]!, value)
    }
    if (tag === 'plate' && !active)
      active = { metadata: new Map(), filaments: [] }
    if (active && tag === 'metadata') {
      const key = attrs.get('key')
      if (
        key !== undefined &&
        !(firstIndex && key === 'index' && active.metadata.has(key))
      )
        active.metadata.set(key, attrs.get('value') ?? '')
    }
    if (active && tag === 'filament') active.filaments.push(attrs)
    if (!open[3]) stack.push(tag)
    else if (tag === 'plate' && active) {
      plates.push(active)
      active = undefined
    }
  }
  if (pos !== xml.length || stack.length || roots !== 1) return null
  return (
    plates.find((item) => item.metadata.get('index') === String(plate)) ?? null
  )
}

function decodeXml(
  text: string,
  entities: ReadonlyMap<string, string>,
): string | undefined {
  let valid = true
  let expanded = text.length
  const decoded = text.replace(
    /&([^;]*);|&/g,
    (entity, code: string | undefined) => {
      if (code && entities.has(code)) {
        const value = entities.get(code)!
        expanded += value.length
        if (expanded > MAX_METADATA)
          throw new RangeError('XML entity expansion limit')
        return value
      }
      if (code === 'amp') return '&'
      if (code === 'lt') return '<'
      if (code === 'gt') return '>'
      if (code === 'quot') return '"'
      if (code === 'apos') return "'"
      const numeric =
        code &&
        (/^#\d+$/.test(code)
          ? Number(code.slice(1))
          : /^#x[0-9a-f]+$/i.test(code)
            ? Number.parseInt(code.slice(2), 16)
            : NaN)
      if (
        typeof numeric === 'number' &&
        (numeric === 9 ||
          numeric === 10 ||
          numeric === 13 ||
          (numeric >= 32 && numeric <= 0xd7ff) ||
          (numeric >= 0xe000 && numeric <= 0xfffd) ||
          (numeric >= 0x10000 && numeric <= 0x10ffff))
      )
        return String.fromCodePoint(numeric)
      valid = false
      return entity
    },
  )
  return valid ? decoded : undefined
}
