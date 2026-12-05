// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { ZipArchive, ZipError } from '../print-file/zip.ts'

export interface SliceFilament {
  n: number
  grams: number
  preset: string
  colour: string
  material: string
  ws?: number
  wp?: number
}

export interface SliceXmlElement {
  readonly tagName: string
  getAttribute(name: string): string | null
}

export interface SliceXmlPlate {
  readonly children: Iterable<SliceXmlElement>
}

export interface SliceXmlDocument {
  querySelector(selector: string): unknown
  getElementsByTagName(name: string): Iterable<SliceXmlPlate>
}

/** The caller supplies an XML parser, so the same API works in browsers and Node. */
export function parseSlice(
  data: string,
  file: string,
  parseXml: (data: string) => SliceXmlDocument,
): SliceFilament[] | null {
  if (data.length > 4 * 1024 * 1024)
    throw new RangeError('Slice metadata is too large')
  const doc = parseXml(data)
  if (doc.querySelector('parsererror'))
    throw new Error('Invalid slice metadata XML')
  const plates: { index: number; rows: SliceFilament[] }[] = []
  for (const plate of doc.getElementsByTagName('plate')) {
    let index = 0
    const rows: SliceFilament[] = []
    for (const child of plate.children) {
      if (child.tagName === 'metadata' && child.getAttribute('key') === 'index')
        index = integer(child.getAttribute('value'))
      if (child.tagName !== 'filament') continue
      const n = integer(child.getAttribute('id'))
      const value = child.getAttribute('used_g') || '0'
      const grams = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(
        value,
      )
        ? Number(value)
        : 0
      if (n <= 0 || !Number.isFinite(grams) || grams <= 0) continue
      const color = (child.getAttribute('color') || '').replace(/^#+/, '')
      rows.push({
        n,
        grams: round(grams, 2),
        preset: child.getAttribute('tray_info_idx') || '',
        colour: /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)
          ? color.slice(0, 6).toUpperCase()
          : '',
        material: child.getAttribute('type') || '',
      })
    }
    if (rows.length) plates.push({ index, rows })
  }
  const hint = /plate_(\d+)/.exec(file)
  if (hint) {
    const match = plates.find((plate) => plate.index === Number(hint[1]))
    if (match) return match.rows
  }
  return plates.length === 1 ? plates[0]!.rows : null
}

function integer(value: string | null): number {
  if (value === null || !/^\s*[+-]?\d+\s*$/.test(value)) return 0
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : 0
}

// Python's round uses ties-to-even, including the underlying binary float.
function round(value: number, digits: number): number {
  const fixed = value.toFixed(20)
  const point = fixed.indexOf('.')
  const fraction = fixed.slice(point + 1)
  if (
    point >= 0 &&
    fraction[digits] === '5' &&
    /^0*$/.test(fraction.slice(digits + 1))
  ) {
    const lower = Math.floor(value * 10 ** digits)
    return (lower % 2 === 0 ? lower : lower + 1) / 10 ** digits
  }
  return Number(value.toFixed(digits))
}

export type WasteShares = ReadonlyMap<
  number,
  readonly [support: number, purge: number]
>

export function parseWaste(lines: Iterable<string | Uint8Array>): WasteShares {
  let tool = 0,
    kind = 0,
    flush = false,
    relative = false,
    last = 0,
    config = false
  const sums = new Map<number, [number, number, number]>()
  const decoder = new TextDecoder()
  for (const raw of lines) {
    const line = typeof raw === 'string' ? raw : decoder.decode(raw)
    if (line.startsWith(';')) {
      const low = line.toLowerCase(),
        marker = low.slice(1).trim()
      if (marker === 'config_block_start') config = true
      else if (marker === 'config_block_end') config = false
      else if (
        !config &&
        (low.startsWith(';type:') || low.startsWith('; feature:'))
      ) {
        const name = low.slice(low.indexOf(':') + 1).trim()
        kind = name.includes('support')
          ? 1
          : ['prime tower', 'wipe tower', 'flush', 'purge'].some((word) =>
                name.includes(word),
              )
            ? 2
            : 0
      } else if (!config && marker === 'flush_start') flush = true
      else if (!config && marker === 'flush_end') flush = false
      continue
    }
    if (config) continue
    const cmd = (line.split(';', 1)[0] ?? '').trim()
    if (!cmd) continue
    const head = (cmd.split(/\s+/, 1)[0] ?? '').toUpperCase()
    if (head === 'M83') relative = true
    else if (head === 'M82') relative = false
    else if (/^T\d+$/.test(head) && Number(head.slice(1)) < 255)
      tool = Number(head.slice(1))
    else if (['G1', 'G0', 'G2', 'G3', 'G92'].includes(head)) {
      const match = /\bE(-?\d*\.?\d+)/i.exec(cmd)
      if (!match) continue
      const e = Number(match[1])
      if (head === 'G92') {
        last = e
        continue
      }
      const delta = relative ? e : e - last
      if (!relative) last = e
      if (delta > 0) {
        const acc = sums.get(tool + 1) ?? [0, 0, 0]
        const i = flush ? 2 : kind
        acc[i] = (acc[i] ?? 0) + delta
        sums.set(tool + 1, acc)
      }
    }
  }
  const out = new Map<number, readonly [number, number]>()
  for (const [n, [model, support, purge]] of sums) {
    const total = model + support + purge
    if (total > 0)
      out.set(n, [round(support / total, 4), round(purge / total, 4)])
  }
  return out
}

/** Adds shares only when exactly one plate can be selected; leaves other rows intact. */
export async function addWaste(
  items: SliceFilament[],
  archive: ZipArchive,
  file: string,
): Promise<void> {
  const names = archive.entries
    .map((entry) => entry.name)
    .filter((name) => /^Metadata\/plate_\d+\.gcode$/.test(name))
  const hint = /plate_(\d+)/.exec(file)
  const hinted = hint ? `Metadata/plate_${hint[1]}.gcode` : ''
  const name = names.includes(hinted)
    ? hinted
    : names.length === 1
      ? names[0]
      : undefined
  if (!name) return
  let data: Uint8Array
  try {
    data = await archive.read(name)
  } catch (error) {
    if (error instanceof ZipError) return
    throw error
  }
  const waste = parseWaste(new TextDecoder().decode(data).split(/(?<=\n)/))
  for (const item of items) {
    const shares = waste.get(item.n)
    if (shares) [item.ws, item.wp] = shares
  }
}

export type WriteFailure =
  | { kind: 'not-sent' }
  | { kind: 'http'; status: number }
  | { kind: 'url'; reason: 'connection-refused' | 'name-resolution' | 'other' }
  | { kind: 'other' }

/** True means the write is uncertain and must not be retried automatically. */
export function maybeApplied(failure: WriteFailure): boolean {
  switch (failure.kind) {
    case 'not-sent':
      return false
    case 'http':
      return failure.status >= 500
    case 'url':
      return failure.reason === 'other'
    case 'other':
      return true
  }
}
