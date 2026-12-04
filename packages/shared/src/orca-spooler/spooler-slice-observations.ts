// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import type { SliceFilament } from './spooler-waste.ts'

export type ReportedField<T> =
  { kind: 'known'; value: T } | { kind: 'missing' } | { kind: 'invalid' }

export interface ReportedFilament {
  tool: ReportedField<number>
  grams: ReportedField<number>
  preset: ReportedField<string>
  colour: ReportedField<string>
  material: ReportedField<string>
}
export interface ReportedPlate {
  index: ReportedField<number>
  filaments: ReportedFilament[]
}
export type SliceObservationResult =
  | {
      kind: 'observed'
      plateIndex: number | null
      filaments: SliceFilament[]
      plates: ReportedPlate[]
    }
  | {
      kind: 'unknown'
      reason: 'no-filaments' | 'ambiguous-plate'
      plates: ReportedPlate[]
    }
  | { kind: 'refused'; reason: 'invalid-xml' | 'limit-exceeded' }

const MAX_LENGTH = 4 * 1024 * 1024
const MAX_ELEMENTS = 100_000
const MAX_DEPTH = 64
const MAX_FILE_LENGTH = 4096

type Plate = {
  index: number | null
  filaments: SliceFilament[]
  report: ReportedPlate
}

function field<T>(
  raw: string | undefined,
  parse: (value: string) => T | null,
): ReportedField<T> {
  if (raw === undefined || raw === '') return { kind: 'missing' }
  const value = parse(raw)
  return value === null ? { kind: 'invalid' } : { kind: 'known', value }
}

function textField(value: string | undefined): ReportedField<string> {
  return field(value, (text) => text)
}

function integer(value: string | undefined): number | null {
  if (!value || !/^\s*[+-]?\d+\s*$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

function decode(value: string): string | null {
  let invalid = false
  const decoded = value.replace(
    /&([^;\s<&]+);|&/g,
    (whole, entity: string | undefined) => {
      const known: Record<string, string> = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
      }
      if (entity && Object.hasOwn(known, entity)) return known[entity]!
      if (entity && /^#(?:\d+|x[\da-fA-F]+)$/.test(entity)) {
        const n =
          entity[1] === 'x'
            ? parseInt(entity.slice(2), 16)
            : Number(entity.slice(1))
        if (
          n === 9 ||
          n === 10 ||
          n === 13 ||
          (n >= 32 &&
            n <= 0x10ffff &&
            !(n >= 0xd800 && n <= 0xdfff) &&
            n !== 0xfffe &&
            n !== 0xffff)
        )
          return String.fromCodePoint(n)
      }
      invalid = true
      return whole
    },
  )
  return invalid ? null : decoded
}

function attributes(source: string): Map<string, string> | null {
  const attrs = new Map<string, string>()
  const pattern = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*("[^"<]*"|'[^'<]*')/gy
  let pos = 0
  while (pos < source.length) {
    if (/^\s*$/.test(source.slice(pos))) break
    pattern.lastIndex = pos
    const match = pattern.exec(source)
    if (!match || attrs.has(match[1]!)) return null
    const value = decode(match[2]!.slice(1, -1))
    if (value === null) return null
    attrs.set(match[1]!, value)
    pos = pattern.lastIndex
  }
  return attrs
}

function rounded(value: number): number {
  const fixed = value.toFixed(20)
  const point = fixed.indexOf('.')
  const fraction = fixed.slice(point + 1)
  if (point >= 0 && fraction[2] === '5' && /^0*$/.test(fraction.slice(3))) {
    const lower = Math.floor(value * 100)
    return (lower % 2 === 0 ? lower : lower + 1) / 100
  }
  return Number(value.toFixed(2))
}

/** Parse caller-supplied slice_info.config XML without accessing a printer or archive. */
export function parseSliceObservations(
  data: string,
  file = '',
): SliceObservationResult {
  if (data.length > MAX_LENGTH || file.length > MAX_FILE_LENGTH)
    return { kind: 'refused', reason: 'limit-exceeded' }
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(
      data,
    )
  )
    return { kind: 'refused', reason: 'invalid-xml' }
  const stack: string[] = []
  const plates: Plate[] = []
  let plate: Plate | undefined
  let plateDepth = 0
  let rootSeen = false
  let rootClosed = false
  let elements = 0
  let pos = 0
  const tagPattern = /<(\/?)([A-Za-z_:][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y
  while (pos < data.length) {
    if (data[pos] !== '<') {
      const next = data.indexOf('<', pos)
      const text = data.slice(pos, next < 0 ? data.length : next)
      if (
        (!stack.length && text.trim()) ||
        decode(text) === null ||
        text.includes(']]>')
      )
        return { kind: 'refused', reason: 'invalid-xml' }
      pos = next < 0 ? data.length : next
      continue
    }
    if (data.startsWith('<!--', pos)) {
      const end = data.indexOf('-->', pos + 4)
      if (end < 0 || data.slice(pos + 4, end).includes('--'))
        return { kind: 'refused', reason: 'invalid-xml' }
      pos = end + 3
      continue
    }
    if (data.startsWith('<?', pos)) {
      const end = data.indexOf('?>', pos + 2)
      if (
        end < 0 ||
        !/^<\?[A-Za-z_:][\w:.-]*(?:\s[\s\S]*?)?\?>$/.test(
          data.slice(pos, end + 2),
        )
      )
        return { kind: 'refused', reason: 'invalid-xml' }
      pos = end + 2
      continue
    }
    tagPattern.lastIndex = pos
    const match = tagPattern.exec(data)
    if (!match) return { kind: 'refused', reason: 'invalid-xml' }
    const closing = match[1] === '/'
    const name = match[2]!
    let rest = match[3]!
    const selfClosing = !closing && /\/\s*$/.test(rest)
    if (selfClosing) rest = rest.replace(/\/\s*$/, '')
    if (closing) {
      if (rest.trim() || stack.pop() !== name)
        return { kind: 'refused', reason: 'invalid-xml' }
      if (name === 'plate' && plate && stack.length === plateDepth) {
        plates.push(plate)
        plate = undefined
      }
      if (!stack.length) rootClosed = true
    } else {
      if (rootClosed || (!stack.length && rootSeen))
        return { kind: 'refused', reason: 'invalid-xml' }
      const attrs = attributes(rest)
      if (!attrs) return { kind: 'refused', reason: 'invalid-xml' }
      if (++elements > MAX_ELEMENTS || stack.length + 1 > MAX_DEPTH)
        return { kind: 'refused', reason: 'limit-exceeded' }
      rootSeen = true
      if (name === 'plate' && plate)
        return { kind: 'refused', reason: 'invalid-xml' }
      if (name === 'plate' && !plate) {
        plate = {
          index: null,
          filaments: [],
          report: { index: { kind: 'missing' }, filaments: [] },
        }
        plateDepth = stack.length
      } else if (plate && stack.length === plateDepth + 1) {
        if (name === 'metadata' && attrs.get('key') === 'index') {
          plate.index = integer(attrs.get('value'))
          plate.report.index = field(attrs.get('value'), integer)
        }
        if (name === 'filament') {
          const n = integer(attrs.get('id'))
          const raw = attrs.get('used_g') ?? ''
          const grams =
            /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(raw)
              ? Number(raw)
              : 0
          const color = (attrs.get('color') ?? '').replace(/^#+/, '')
          plate.report.filaments.push({
            tool: field(attrs.get('id'), (value) => {
              const parsed = integer(value)
              return parsed !== null && parsed > 0 ? parsed : null
            }),
            grams: field(attrs.get('used_g'), (value) =>
              /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(
                value,
              ) && Number.isFinite(Number(value))
                ? Number(value)
                : null,
            ),
            preset: textField(attrs.get('tray_info_idx')),
            colour: field(attrs.get('color'), () =>
              /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)
                ? color.slice(0, 6).toUpperCase()
                : null,
            ),
            material: textField(attrs.get('type')),
          })
          if (n !== null && n > 0 && Number.isFinite(grams) && grams > 0) {
            plate.filaments.push({
              n,
              grams: rounded(grams),
              preset: attrs.get('tray_info_idx') ?? '',
              colour: /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)
                ? color.slice(0, 6).toUpperCase()
                : '',
              material: attrs.get('type') ?? '',
            })
          }
        }
      }
      if (!selfClosing) stack.push(name)
      else {
        if (name === 'plate' && plate && stack.length === plateDepth) {
          plates.push(plate)
          plate = undefined
        }
        if (!stack.length) rootClosed = true
      }
    }
    pos += match[0].length
  }
  if (!rootSeen || stack.length)
    return { kind: 'refused', reason: 'invalid-xml' }
  const populated = plates.filter((p) => p.filaments.length > 0)
  if (!populated.length)
    return {
      kind: 'unknown',
      reason: 'no-filaments',
      plates: plates.map((p) => p.report),
    }
  const hint = /plate_(\d+)/.exec(file)
  const selected =
    (hint && populated.find((p) => p.index === Number(hint[1]))) ||
    (populated.length === 1 ? populated[0] : undefined)
  if (!selected)
    return {
      kind: 'unknown',
      reason: 'ambiguous-plate',
      plates: plates.map((p) => p.report),
    }
  return {
    kind: 'observed',
    plateIndex: selected.index,
    filaments: selected.filaments,
    plates: plates.map((p) => p.report),
  }
}
