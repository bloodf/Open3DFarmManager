// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// u1.py and filmatch.py. Read-only projections; never command qualification.
import { z } from 'zod'

const RecordValue = z.record(z.string(), z.unknown())
export function record(value: unknown): Record<string, unknown> {
  const parsed = RecordValue.safeParse(value)
  return parsed.success ? parsed.data : {}
}
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const at = (value: unknown, index: number): unknown =>
  Array.isArray(value) ? value[index] : undefined
function none(value: unknown): string {
  const s = typeof value === 'number' ? String(value) : text(value).trim()
  return ['', 'NONE', '0'].includes(s.toUpperCase()) ? '' : s
}
function colour(value: unknown): string | null {
  const match = /^#?([a-f\d]{6})(?:[a-f\d]{2})?$/i.exec(text(value).trim())
  return match ? `#${match[1]!.toUpperCase()}` : null
}
function rgb(value: unknown): string | null {
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())
        ? Number(value)
        : NaN
  return Number.isFinite(number)
    ? `#${(Math.trunc(number) & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`
    : colour(value)
}
function multi(value: unknown): string[] {
  const entry = record(value)
  const colours = Array.isArray(entry.colors)
    ? entry.colors.map(colour).filter((c): c is string => c !== null)
    : []
  return typeof entry.nums === 'number' &&
    Number.isInteger(entry.nums) &&
    entry.nums > 0
    ? colours.slice(0, entry.nums)
    : colours
}
export function describeToolhead(task: Record<string, unknown>, index: number) {
  const type = text(at(task.filament_type, index))
  const empty = ['', 'NONE'].includes(type.toUpperCase())
  const exists = at(task.filament_exist, index)
  return {
    index,
    type: empty ? '' : type,
    vendor: text(at(task.filament_vendor, index)).replaceAll('NONE', ''),
    sub_type: text(at(task.filament_sub_type, index)).replaceAll('NONE', ''),
    colour: colour(at(task.filament_color_rgba, index)),
    colours: multi(at(task.filament_color_multi, index)),
    official: Boolean(at(task.filament_official, index)),
    loaded: (exists == null || Boolean(exists)) && !empty,
    unnamed: Boolean(exists) && empty,
  }
}
export function rfidTag(detect: Record<string, unknown>, index: number) {
  const info = record(at(detect.info, index))
  const type = none(info.MAIN_TYPE)
  let uid = Array.isArray(info.CARD_UID)
    ? info.CARD_UID.filter(
        (b): b is number => typeof b === 'number' && Number.isInteger(b),
      )
        .map((b) => (b & 255).toString(16).padStart(2, '0').toUpperCase())
        .join('')
    : none(info.CARD_UID)
  if (/^0+$/.test(uid)) uid = ''
  if (!type && !uid) return null
  const count = Number(info.COLOR_NUMS || 1)
  const n = Number.isFinite(count)
    ? Math.max(1, Math.min(Math.trunc(count), 5))
    : 1
  // Drop malformed numeric metadata instead of forwarding unvalidated wire objects.
  const numeric = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value !== 0
      ? value
      : null
  return {
    vendor: none(info.VENDOR),
    manufacturer: none(info.MANUFACTURER),
    type,
    sub_type: none(info.SUB_TYPE),
    colour: rgb(info.RGB_1),
    colours: Array.from({ length: n }, (_, i) =>
      rgb(info[`RGB_${i + 1}`]),
    ).filter((c): c is string => c !== null),
    hotend_min: numeric(info.HOTEND_MIN_TEMP),
    hotend_max: numeric(info.HOTEND_MAX_TEMP),
    bed_temp: numeric(info.BED_TEMP),
    diameter: numeric(info.DIAMETER),
    weight: numeric(info.WEIGHT),
    sku: none(info.SKU),
    uid,
    official: Boolean(info.OFFICIAL),
  }
}
export function toolheadDetails(
  status: Record<string, unknown>,
  object: string,
  index: number,
) {
  const heater = record(status[object])
  const feed = {
    ...record(status['filament_feed left']),
    ...record(status['filament_feed right']),
  }
  const channel = record(feed[`extruder${index}`])
  return {
    ...(Object.hasOwn(status, 'print_task_config')
      ? { filament: describeToolhead(record(status.print_task_config), index) }
      : {}),
    ...(Object.hasOwn(status, 'filament_detect')
      ? { rfid: rfidTag(record(status.filament_detect), index) }
      : {}),
    ...(Object.hasOwn(status, 'filament_feed left') ||
    Object.hasOwn(status, 'filament_feed right')
      ? {
          feed: {
            state: text(channel.channel_state),
            detected:
              typeof channel.filament_detected === 'boolean'
                ? channel.filament_detected
                : null,
            error: text(channel.channel_error),
          },
        }
      : {}),
    ...(typeof heater.state === 'string'
      ? { picked: heater.state === 'ACTIVATE' }
      : {}),
    ...(typeof heater.nozzle_volume_type === 'string'
      ? {
          nozzle: heater.nozzle_volume_type
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .join('_'),
        }
      : {}),
    ...(typeof heater.pressure_advance === 'number' &&
    Number.isFinite(heater.pressure_advance)
      ? { pressureAdvance: Math.round(heater.pressure_advance * 10000) / 10000 }
      : {}),
  }
}
