// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// src/kobracontrol/printsetup.py
import { bufferSource, ZipArchive } from '../print-file/zip.ts'
import { parseSliceInfoRecords } from './kobra-job-readiness.ts'
import { hex6 } from './kobra-material-auto-match.ts'
import { materialFamily, normalizeMaterial } from './kobra-rfid-material.ts'

const THUMB_MAX = 512 * 1024
const INFO_MAX = 8 * 1024 * 1024
const HEAD = 1024 * 1024
const TAIL = 256 * 1024
const SETUP_TAIL = 64 * 1024
const MARK = '; kobracontrol_setup = '

export interface SummaryFilament {
  type: string
  colour: string
  grams: number
}
export interface KobraSummary {
  thumbnail: string
  seconds: number
  grams: number
  metres: number
  filaments: Record<number, SummaryFilament>
}
const empty = (): KobraSummary => ({
  thumbnail: '',
  seconds: 0,
  grams: 0,
  metres: 0,
  filaments: {},
})
const decoder = new TextDecoder()
function num(value: string | undefined): number {
  if (!value?.trim()) return 0
  if (
    !/^\s*[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)\s*$/i.test(
      value,
    )
  )
    return 0
  const n = Number(value.replace(/inf(?:inity)?/i, 'Infinity'))
  return Number.isNaN(n) ? 0 : n
}
function rounded(n: number): number {
  if (!Number.isFinite(n) || n === 0) return n
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, Math.abs(n))
  const raw = bits.getBigUint64(0)
  const exponent = Number((raw >> 52n) & 0x7ffn)
  const significand = (raw & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n)
  const shift = (exponent || 1) - 1023 - 52
  const numerator = significand * 100n
  if (shift >= 0) return n
  const divisor = 1n << BigInt(-shift)
  let result = numerator / divisor
  const remainder = numerator % divisor
  if (
    remainder * 2n > divisor ||
    (remainder * 2n === divisor && result % 2n !== 0n)
  )
    result++
  return ((n < 0 ? -1 : 1) * Number(result)) / 100
}

/** Summarize a sliced archive without extracting or sending G-code. */
export async function plateSummary(
  data: Uint8Array,
  plateIndex: string | number = 1,
): Promise<KobraSummary> {
  const out = empty()
  const raw = String(plateIndex)
  const plate = /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : 1
  try {
    const zip = await ZipArchive.open(bufferSource(data))
    const image = zip.entries.find(
      (e) => e.name === `Metadata/plate_${plate}.png`,
    )
    if (image && image.uncompressedSize <= THUMB_MAX)
      out.thumbnail = Buffer.from(
        await zip.read(image.name, THUMB_MAX),
      ).toString('base64')
    const info = zip.entries.find(
      (e) => e.name === 'Metadata/slice_info.config',
    )
    if (!info || info.uncompressedSize > INFO_MAX) return out
    const parsed = parseSliceInfoRecords(
      decoder.decode(await zip.read(info.name, INFO_MAX)),
      plate,
    )
    if (!parsed) return out
    const seconds = num(parsed.metadata.get('prediction'))
    out.seconds = Number.isFinite(seconds)
      ? Math.max(0, Math.trunc(seconds))
      : 0
    out.grams = Math.max(0, num(parsed.metadata.get('weight')))
    for (const attrs of parsed.filaments) {
      const index = Math.trunc(num(attrs.get('id'))) - 1
      if (Number.isFinite(index) && index >= 0) {
        out.filaments[index] = {
          type: attrs.get('type') || '',
          colour: attrs.get('color') || '',
          grams: Math.max(0, num(attrs.get('used_g'))),
        }
        out.metres += Math.max(0, num(attrs.get('used_m')))
      }
    }
  } catch {
    /* Unreadable archives leave the values gathered so far. */
  }
  return out
}

/** Summarize the source's bounded head and tail of a plain G-code upload. */
export function gcodeSummary(data: Uint8Array): KobraSummary {
  const out = empty()
  const head = data.subarray(0, HEAD)
  const tail = data.subarray(
    data.length > HEAD + TAIL
      ? data.length - TAIL
      : Math.min(HEAD, data.length),
  )
  const text = decoder.decode(head) + '\n' + decoder.decode(tail)
  const values = new Map<string, string>()
  for (const match of text.matchAll(
    /^;[ \t]*([^=\n]+?)[ \t]*=[ \t]*(.*?)[ \t]*$/gm,
  )) {
    const key = match[1]!.trim()
    if (!values.has(key)) values.set(key, match[2]!)
  }
  let picture = ''
  for (const match of decoder
    .decode(head)
    .matchAll(
      /^;[ \t]*thumbnail begin \d+x\d+ \d+[ \t]*\n([\s\S]*?)^;[ \t]*thumbnail end/gm,
    )) {
    const candidate = match[1]!
      .split(/\r?\n/)
      .map((line) => line.replace(/^[; ]+/, '').trim())
      .join('')
    if (candidate.length > picture.length) picture = candidate
  }
  if (picture && Math.floor((picture.length * 3) / 4) <= THUMB_MAX)
    out.thumbnail = picture
  for (const m of (
    values.get('estimated printing time (normal mode)') || ''
  ).matchAll(/(\d+)\s*([dhms])/g))
    out.seconds +=
      Number(m[1]) *
      { d: 86400, h: 3600, m: 60, s: 1 }[m[2] as 'd' | 'h' | 'm' | 's']
  const list = (key: string) =>
    (values.get(key) || '')
      .split(',')
      .filter((v) => v.trim())
      .map((v) => Math.max(0, num(v)))
  const grams = list('filament used [g]')
  out.grams = rounded(grams.reduce((a, b) => a + b, 0))
  out.metres = list('filament used [mm]').reduce((a, b) => a + b / 1000, 0)
  const types = (values.get('filament_type') || '')
    .split(';')
    .map((v) => v.trim())
  const colours = (values.get('filament_colour') || '')
    .split(';')
    .map((v) => v.trim())
  if (types.some(Boolean))
    types.forEach((type, i) => {
      const used = grams[i] ?? 0
      if (used > 0 || !grams.length)
        out.filaments[i] = { type, colour: colours[i] ?? '', grams: used }
    })
  return out
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key]!)]),
    )
  return value
}
export function setupLine(choice: { [key: string]: Json }): string {
  return (
    MARK +
    JSON.stringify(sorted(choice)).replace(
      /[\u007f-\uffff]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    ) +
    '\n'
  )
}
export function readSetup(data: Uint8Array): Record<string, unknown> | null {
  const tail = decoder.decode(
    data.subarray(Math.max(0, data.length - SETUP_TAIL)),
  )
  const at = tail.lastIndexOf(MARK)
  if (at < 0) return null
  try {
    const choice: unknown = JSON.parse(
      tail.slice(at + MARK.length).split('\n', 1)[0]!,
    )
    return choice !== null &&
      typeof choice === 'object' &&
      !Array.isArray(choice)
      ? (choice as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
export function jobFilaments(
  trays: readonly number[],
  described: readonly { colour?: string; type?: string }[],
  plate: KobraSummary,
): {
  index: number
  colour: string
  type: string
  family: string
  material: string
  grams: number
}[] {
  const chosen = trays.flatMap((tray, i) => (tray >= 0 ? [i] : []))
  const wanted = chosen.length
    ? chosen
    : Object.keys(plate.filaments)
        .map(Number)
        .sort((a, b) => a - b)
  return wanted.map((index) => {
    const sliced = plate.filaments[index]
    const told = described[index]
    const type = told?.type || sliced?.type || ''
    const family = materialFamily(type)
    const material = normalizeMaterial(type)
    if (family.kind !== 'ok' || material.kind !== 'ok')
      throw new RangeError('Material name is too long')
    return {
      index,
      colour: hex6(told?.colour) || hex6(sliced?.colour) || '#FFFFFF',
      type,
      family: family.value,
      material: material.value,
      grams: rounded(sliced?.grams ?? 0),
    }
  })
}
