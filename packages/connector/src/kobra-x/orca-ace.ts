// SPDX-License-Identifier: GPL-3.0-only
//
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570:
//   src/kobracontrol/ace.py  `_num`, `_box_id`, `aggregate_ace_units` (drying
//                            source choice), `_to_drying` (status and target),
//                            `set_info_payload`, `set_dry_payload`
//   src/kobracontrol/kobra.py `Printer.feed_filament`, `Printer.set_auto_feed`,
//                            `Printer.set_dry`, `Printer.set_ams_slot_info`
// kobracontrol is licensed GPL-3.0-only (its LICENSE). The ported files carry
// no copyright line of their own. Its NOTICE.md credits the upstream projects
// these modules were ported from:
//   "[KX-Bridge](https://gitea.it-drui.de/viewit/KX-Bridge-Release), copyright
//    viewit and KX-Bridge contributors."
//   "[Kobralink](https://github.com/NatHacks/Kobralink), by NatHacks."
// This file stays under GPL-3.0-only. It is combined with the AGPL-3.0-or-later
// Connector under section 13 of the licences; this is not a relicensing claim.
//
// Modified for Open3DFarmManager, 2026-12-04: Python to TypeScript; invalid
// input returns `undefined` instead of raising ValueError, so the Connector
// can refuse locally with a reason; the payload builders return only the
// `data` object of the request, the transport adds the envelope; no I/O.

/** JSON-shaped value the builders return. */
type Json = Record<string, unknown>

const isInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value)

/**
 * ace.py `_num`: JS `Number(v ?? default)` with NaN and infinities collapsed
 * to `fallback`; numeric strings count.
 */
export function aceNumber<T>(value: unknown, fallback: T): number | T {
  if (value === null || value === undefined) return fallback
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value !== 'number' && typeof value !== 'string') return fallback
  // Python float() rejects blanks and 0x/0o/0b literals that JS Number() takes.
  if (
    typeof value === 'string' &&
    !/^\s*[+-]?(?!0[xob])(\d|\.\d|inf|nan)/i.test(value)
  )
    return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** ace.py `_box_id`: a box's reported id, -1 (the print head) when absent. */
export function aceBoxId(box: Json): number {
  return aceNumber(box.id, -1)
}

/** ACE units are boxes 0..3 (ace.py `aggregate_ace_units`, `set_dry_payload`). */
export function isAceUnitId(id: unknown): id is number {
  return isInt(id) && id >= 0 && id <= 3
}

/**
 * ace.py `aggregate_ace_units` + `_to_drying`: the box's drying object is
 * `drying_status`, else `drying_settings`; status and target are numbers by
 * `_num` with 0 as default. `undefined` when the box reports neither.
 */
export function aceDrying(
  box: Json,
): { status: number; targetTemp: number } | undefined {
  let raw = box.drying_status
  if (raw === null || raw === undefined) raw = box.drying_settings
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Json
  return {
    status: aceNumber(src.status, 0),
    targetTemp: aceNumber(src.target_temp, 0),
  }
}

/** Load (1) or unload (2): kobra.py `feed_filament` `type_`, Kobralink `direction`. */
export type AceFeedType = 1 | 2

/**
 * kobra.py `Printer.feed_filament`: `multiColorBox/feedFilament` data.
 * Published on the slicer topic.
 */
export function feedFilamentPayload(
  boxId: number,
  localSlot: number,
  type: AceFeedType,
): Json | undefined {
  if (!isInt(boxId) || !isInt(localSlot) || localSlot < 0) return undefined
  if (type !== 1 && type !== 2) return undefined
  return {
    multi_color_box: [
      { id: boxId, feed_status: { slot_index: localSlot, type } },
    ],
  }
}

/**
 * kobra.py `Printer.set_auto_feed`: `multiColorBox/setAutoFeed` data, one
 * ACE box per message.
 */
export function setAutoFeedPayload(
  aceId: number,
  on: boolean,
): Json | undefined {
  if (!isAceUnitId(aceId) || typeof on !== 'boolean') return undefined
  return { multi_color_box: [{ id: aceId, auto_feed: on ? 1 : 0 }] }
}

/** Source bounds of `set_dry_payload` (Kobralink and KX-Bridge clamps). */
export const SOURCE_DRY_MIN_CELSIUS = 30
export const SOURCE_DRY_MAX_CELSIUS = 80
export const SOURCE_DRY_MIN_MINUTES = 10
export const SOURCE_DRY_MAX_MINUTES = 1440

/**
 * ace.py `set_dry_payload`: `multiColorBox/setDry` data. Start: each box gets
 * drying_status {status 1, target_temp, duration, remain_time == duration},
 * all in minutes. Stop: omit both -> {status: 0}. Out-of-range or non-integer
 * values give `undefined` (Kobralink rejects; KX-Bridge clamps).
 */
export function setDryPayload(
  aceIds: readonly number[],
  targetTemp?: number | null,
  durationMinutes?: number | null,
): Json | undefined {
  if (
    !Array.isArray(aceIds) ||
    aceIds.length === 0 ||
    !aceIds.every(isAceUnitId)
  )
    return undefined
  let status: Json
  if (targetTemp == null && durationMinutes == null) {
    status = { status: 0 }
  } else {
    if (
      !isInt(targetTemp) ||
      targetTemp < SOURCE_DRY_MIN_CELSIUS ||
      targetTemp > SOURCE_DRY_MAX_CELSIUS
    )
      return undefined
    if (
      !isInt(durationMinutes) ||
      durationMinutes < SOURCE_DRY_MIN_MINUTES ||
      durationMinutes > SOURCE_DRY_MAX_MINUTES
    )
      return undefined
    status = {
      status: 1,
      target_temp: targetTemp,
      duration: durationMinutes,
      remain_time: durationMinutes,
    }
  }
  return {
    multi_color_box: aceIds.map((id) => ({ id, drying_status: { ...status } })),
  }
}

const isRgb = (color: unknown): color is readonly [number, number, number] =>
  Array.isArray(color) &&
  color.length === 3 &&
  color.every((c) => isInt(c) && c >= 0 && c <= 255)

/**
 * ace.py `set_info_payload` / kobra.py `set_ams_slot_info`:
 * `multiColorBox/setInfo` data to edit one slot. Type is upper-cased; color
 * must be [r, g, b] integers 0-255. The source publishes it on the `web`
 * topic: "a slicer-topic publish is ignored by the printer".
 */
export function setInfoPayload(
  boxId: number,
  localSlot: number,
  type: string,
  color: readonly number[],
): Json | undefined {
  if (!isInt(boxId) || !isInt(localSlot) || !isRgb(color)) return undefined
  return {
    multi_color_box: [
      {
        id: boxId,
        slots: [
          {
            index: localSlot,
            type: String(type).toUpperCase(),
            color: [...color],
          },
        ],
      },
    ],
  }
}
