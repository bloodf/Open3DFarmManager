// SPDX-License-Identifier: GPL-3.0-only
//
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/rfid.py
//   `tray_tag`, `_report_num`
// Spooler, a fork of Spoolio, is licensed GPL-3.0-only (its NOTICE.md and the
// SPDX line of rfid.py); the licence text is in
// LICENSES/orca-plugins-GPL-3.0.txt. This file stays under GPL-3.0-only. It is
// combined with the AGPL-3.0-or-later Connector under section 13 of the
// licences; this is not a relicensing claim.
//
// Modified for Open3DFarmManager, 2026-12-04: Python to TypeScript; only these
// two functions; the caller supplies the tag ID check in place of
// `netprinters._tag_ids`, which yields one ID per field instead of the smallest
// of a set; no usable value returns `undefined` instead of "" or None; number
// text must be plain decimal notation.
//
// Reference-matched only: none of this has been observed on hardware by this
// project.

/**
 * The tag of one printer tray: `tray_uuid` (one per spool, which both its chips
 * share), else the chip's `tag_uid`; undefined when the tray reports no RFID
 * spool.
 */
export function bambuTrayTag(
  tray: Record<string, unknown>,
  tagId: (value: unknown) => string | undefined,
): string | undefined {
  for (const key of ['tray_uuid', 'tag_uid']) {
    const found = tagId(tray[key])
    if (found) return found
  }
  return undefined
}

/**
 * A number from a printer report (Bambu sends most as text), inside
 * (low, high]; else undefined.
 */
export function bambuReportNumber(
  value: unknown,
  low: number,
  high: number,
): number | undefined {
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' &&
          /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(value.trim())
        ? Number(value)
        : undefined
  return number !== undefined &&
    Number.isFinite(number) &&
    low < number &&
    number <= high
    ? number
    : undefined
}
