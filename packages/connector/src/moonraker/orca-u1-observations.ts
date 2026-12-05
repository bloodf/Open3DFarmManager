// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee:
//   src/u1control/u1.py: `TOOLHEADS`, `TASK_FIELDS` (material
//   subset), `STATUS_OBJECTS` (`filament_detect`, `filament_feed left|right`),
//   `_at`, `describe_toolheads`, `multi_colours`, `_none`, `rfid_tags`
//   (identity fields), `feed_states`;
//   src/u1control/filmatch.py: `norm_colour`.
// The pinned u1control files state no project copyright line. u1control is
// licensed GPL-3.0-only; this file keeps that licence (GPL-3.0 text:
// LICENSES/orca-plugins-GPL-3.0.txt). It is combined with the
// AGPL-3.0-or-later Open3DFarmManager wrapper under AGPL-3.0 section 13; that
// is not a relicensing of this file.
// Modified for Open3DFarmManager, 2026-12-04: Python to TypeScript; inputs are
// untrusted `unknown` values; a head the printer did not report is marked
// unreported instead of assumed; `feed_states` keeps a missing state, detection
// or error as null instead of "" / None mixed defaults; `rfid_tags` keeps only
// the identity fields (type, vendor, SKU, UID) and drops the rest;
// `u1CardUidLiterals` keeps each head's original CARD_UID beside that tag.
//
// Field names come from Snapmaker's U1 Klipper (klippy/extras/
// print_task_config.py, filament_detect.py, filament_feed.py) as u1control
// reads them. Every index here is a PHYSICAL toolhead (0..3). The U1 also has
// up to 32 LOGICAL filaments (`MAX_FILAMENTS`; `extruder_map_table` maps them to heads); those
// are never projected onto a physical head here.

/** PHYSICAL_EXTRUDER_NUM: physical toolheads. */
export const U1_PHYSICAL_TOOLHEADS = 4

/** `print_task_config` fields that describe the filament in each head. */
export const U1_TASK_MATERIAL_FIELDS = [
  'filament_vendor',
  'filament_type',
  'filament_sub_type',
  'filament_color_rgba',
  'filament_color_multi',
  'filament_official',
  'filament_exist',
] as const

/** RFID reader status (Snapmaker, OpenRFID, OpenSpool, external readers). */
export const U1_FILAMENT_DETECT_OBJECT = 'filament_detect'
/** Feeder objects; each is keyed `extruderN` by physical head. */
export const U1_FEED_OBJECTS = [
  'filament_feed left',
  'filament_feed right',
] as const
export const U1_FEED_CHANNELS = [
  'extruder0',
  'extruder1',
  'extruder2',
  'extruder3',
] as const

type Dict = Record<string, unknown>

function dict(value: unknown): Dict {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Dict)
    : {}
}

/** u1.py `_at`: the list item at `i`, or `fallback`. */
function at(values: unknown, i: number, fallback?: unknown): unknown {
  return Array.isArray(values) && i >= 0 && i < values.length
    ? values[i]
    : fallback
}

/** Python `str(value or "")` for the scalar shapes the firmware sends. */
function str(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value) && value !== 0)
    return String(value)
  return ''
}

/** filmatch.py `norm_colour`: '#ff0000', 'FF0000FF', 'ff0000' -> '#FF0000'. */
export function normColour(value: unknown): string | null {
  const match = /^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(str(value).trim())
  return match ? `#${match[1]!.toUpperCase()}` : null
}

/**
 * u1.py `multi_colours`: every colour of a spool from its
 * `filament_color_multi` record {nums, alpha, mode, colors}: the first `nums`
 * listed colours, never more than it lists.
 */
export function multiColours(multi: unknown): string[] {
  const record = dict(multi)
  if (!Array.isArray(record.colors)) return []
  const colours = record.colors
    .map(normColour)
    .filter((colour): colour is string => colour !== null)
  const nums = record.nums
  return typeof nums === 'number' && Number.isInteger(nums) && nums > 0
    ? colours.slice(0, nums)
    : colours
}

export type U1HeadMaterial = Readonly<{
  /** Physical toolhead, 0..3. */
  index: number
  /** The printer listed a filament type for this head. */
  reported: boolean
  type: string
  vendor: string
  subType: string
  colour: string | null
  colours: readonly string[]
  official: boolean
  /** A named filament: the only kind a preset or a mapping can match. */
  loaded: boolean
  /** Filament in the head that nobody has named (record says NONE). */
  unnamed: boolean
}>

/** u1.py `describe_toolheads`, from `print_task_config`. */
export function describeU1Toolheads(task: unknown): U1HeadMaterial[] {
  const t = dict(task)
  const heads: U1HeadMaterial[] = []
  for (let i = 0; i < U1_PHYSICAL_TOOLHEADS; i++) {
    const raw = at(t.filament_type, i)
    const ftype = str(raw)
    const none = ['', 'NONE'].includes(ftype.toUpperCase())
    const exist = at(t.filament_exist, i)
    heads.push({
      index: i,
      reported: raw !== undefined,
      type: none ? '' : ftype,
      vendor: str(at(t.filament_vendor, i)).replaceAll('NONE', ''),
      subType: str(at(t.filament_sub_type, i)).replaceAll('NONE', ''),
      colour: normColour(at(t.filament_color_rgba, i)),
      colours: multiColours(at(t.filament_color_multi, i)),
      official: Boolean(at(t.filament_official, i, false)),
      loaded:
        raw !== undefined &&
        (exist !== undefined && exist !== null ? Boolean(exist) : true) &&
        !none,
      unnamed: Boolean(exist) && none,
    })
  }
  return heads
}

/** u1.py `_none`: '' for empty, NONE or 0. */
function noneText(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value.trim()
      : typeof value === 'number' && Number.isFinite(value)
        ? String(value)
        : ''
  return ['', 'NONE', '0'].includes(text.toUpperCase()) ? '' : text
}

export type U1RfidTag = Readonly<{
  type: string
  vendor: string
  sku: string
  /** Hex card UID; '' when the reader gave none. */
  uid: string
}>

/**
 * u1.py `rfid_tags` (identity fields): parsed tag per physical head from
 * `filament_detect.info`; null when no tag was read for that head.
 */
export function u1RfidTags(detect: unknown): (U1RfidTag | null)[] {
  const infos = dict(detect).info
  const tags: (U1RfidTag | null)[] = []
  for (let i = 0; i < U1_PHYSICAL_TOOLHEADS; i++) {
    const info = dict(at(infos, i))
    const type = noneText(info.MAIN_TYPE)
    const rawUid = info.CARD_UID
    let uid = Array.isArray(rawUid)
      ? rawUid
          .filter(
            (b): b is number => typeof b === 'number' && Number.isInteger(b),
          )
          .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
          .join('')
      : noneText(rawUid)
    if (uid && !uid.replace(/^0+|0+$/g, '')) uid = '' // all zero: empty slot
    if (!type && !uid) {
      tags.push(null)
      continue
    }
    tags.push({
      type,
      vendor: noneText(info.VENDOR),
      sku: noneText(info.SKU),
      uid,
    })
  }
  return tags
}

/** Longest card UID kept: 32 bytes, or 64 characters of text. */
export const U1_CARD_UID_MAX_BYTES = 32
export const U1_CARD_UID_MAX_TEXT = 64

export type U1CardUidLiteral =
  | Readonly<{ kind: 'literal'; literal: string | number[] }>
  | Readonly<{ kind: 'unavailable'; reason: 'malformed' | 'oversized' }>
  | null

/**
 * Original `filament_detect.info[head].CARD_UID` per physical head, never
 * rebuilt from the hex tag: the byte array as reported, or the text as
 * reported. null when no UID was read (absent, empty, NONE, 0 or all zero);
 * unavailable when it cannot be kept whole within the bounds.
 */
export function u1CardUidLiterals(detect: unknown): U1CardUidLiteral[] {
  const infos = dict(detect).info
  const found: U1CardUidLiteral[] = []
  for (let i = 0; i < U1_PHYSICAL_TOOLHEADS; i++) {
    const raw = dict(at(infos, i)).CARD_UID
    found.push(cardUidLiteral(raw))
  }
  return found
}

function cardUidLiteral(raw: unknown): U1CardUidLiteral {
  if (raw === undefined || raw === null) return null
  if (Array.isArray(raw)) {
    if (!raw.length) return null
    if (raw.length > U1_CARD_UID_MAX_BYTES)
      return { kind: 'unavailable', reason: 'oversized' }
    if (
      !raw.every(
        (b) =>
          typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255,
      )
    )
      return { kind: 'unavailable', reason: 'malformed' }
    return raw.some((b) => b !== 0)
      ? { kind: 'literal', literal: [...(raw as number[])] }
      : null
  }
  if (typeof raw === 'string') {
    const text = noneText(raw)
    if (!text || !text.replace(/^0+|0+$/g, '')) return null
    if (raw.length > U1_CARD_UID_MAX_TEXT)
      return { kind: 'unavailable', reason: 'oversized' }
    return { kind: 'literal', literal: raw }
  }
  if (raw === 0) return null
  return { kind: 'unavailable', reason: 'malformed' }
}

export type U1FeedState = Readonly<{
  /** `channel_state`, e.g. 'load_finish', 'wait_insert'; null if absent. */
  state: string | null
  detected: boolean | null
  error: string | null
}>

/** u1.py `feed_states`: per physical head feeder state. */
export function u1FeedStates(status: unknown): U1FeedState[] {
  const s = dict(status)
  const merged: Dict = {}
  for (const name of U1_FEED_OBJECTS) Object.assign(merged, dict(s[name]))
  return U1_FEED_CHANNELS.map((channel) => {
    const ch = dict(merged[channel])
    return {
      state: typeof ch.channel_state === 'string' ? ch.channel_state : null,
      detected:
        typeof ch.filament_detected === 'boolean' ? ch.filament_detected : null,
      error: typeof ch.channel_error === 'string' ? ch.channel_error : null,
    }
  })
}
