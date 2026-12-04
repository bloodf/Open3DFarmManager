// SPDX-License-Identifier: GPL-3.0-only
//
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/moonraker.py
//   `MMU_KEYS`, `mmu_present`, `mmu_units`, `_list_at` (source lines 149-150
//   and 282-316), and the precedence of `moon_report` (lines 319-337): the
//   U1's toolheads win over a Happy Hare "mmu" object.
// Spooler, a fork of Spoolio, is licensed GPL-3.0-only (its NOTICE.md and the
// SPDX line of moonraker.py); the licence text is in
// LICENSES/orca-plugins-GPL-3.0.txt. This file stays under GPL-3.0-only. It is
// combined with the AGPL-3.0-or-later Connector under section 13 of the
// licences; this is not a relicensing claim.
//
// Modified for Open3DFarmManager, 2026-12-04: Python to TypeScript. Gates
// become generic `PrinterState.materials` entries keyed `mmu:<gate>` (global,
// zero-based) instead of Bambu-shaped units of four trays. Spool lookup,
// `slot_tray`, Spoolman booking and every write are not ported: no spool
// identity, remaining level, RFID or label is inferred. Fail-closed schema
// adaptation: the source caps a gate list at `LANE_MAX` (64) and truncates;
// here a gate count above the 17-entry materials contract, or list lengths
// that disagree with each other or with `num_gates`, publish no MMU materials
// at all rather than a truncated or ambiguous list. Material text and colour
// are bounded to the wire schema; a named (non-hex) colour is omitted.
// `_live_updates._int` and `_sources._hex6` live in other source modules and
// were not ported; `gateCount` and `gateColour` are strict stand-ins.
// The active gate is not reported: the pinned source reads no current-gate
// field, so `active` stays unknown.

import type { PrinterState } from '../../../farm-protocol/src/state.ts'
import {
  REFUSAL_TEXT_PATTERN,
  isWellFormedJsonString,
} from '../../../farm-protocol/src/string-bounds.ts'

type Material = NonNullable<PrinterState['materials']>[number]

/** Most materials one `PrinterState` frame may carry. */
export const MMU_MATERIALS_MAX = 17

/** Happy Hare's per-gate fields the source reads from Klipper's "mmu" object. */
export const MMU_KEYS = [
  'num_gates',
  'gate_status',
  'gate_material',
  'gate_color',
  'gate_spool_id',
  'gate_filament_name',
] as const

/** Read-only fields subscribed on the "mmu" object: `MMU_KEYS` plus `enabled`, which `mmu_present` reads. */
export const MMU_STATUS_FIELDS: readonly string[] = Object.freeze([
  'enabled',
  ...MMU_KEYS,
])

const LIST_KEYS = MMU_KEYS.slice(1)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function listAt(value: unknown, index: number): unknown {
  return Array.isArray(value) && index < value.length ? value[index] : undefined
}

/** A whole number as Klipper reports it, or the fallback. */
function gateCount(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : fallback
}

/** `#RRGGBB`, `RRGGBB` or `RRGGBBAA` as uppercase `RRGGBBAA`; anything else is unknown. */
function gateColour(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const hex = value.trim().replace(/^#/, '')
  if (/^[0-9A-Fa-f]{6}$/.test(hex)) return `${hex.toUpperCase()}FF`
  if (/^[0-9A-Fa-f]{8}$/.test(hex)) return hex.toUpperCase()
  return undefined
}

function wireText(value: string, max: number): string | undefined {
  return value &&
    value.length <= max &&
    REFUSAL_TEXT_PATTERN.test(value) &&
    isWellFormedJsonString(value)
    ? value
    : undefined
}

/**
 * Whether Klipper's "mmu" object is a Happy Hare MMU: it reports gates, or
 * says it is enabled without saying how many. One that reports 0 gates or
 * nothing at all is no MMU.
 */
export function mmuPresent(mmu: unknown): mmu is Record<string, unknown> {
  if (!isRecord(mmu) || Object.keys(mmu).length === 0) return false
  if (Object.hasOwn(mmu, 'num_gates')) return gateCount(mmu.num_gates, 0) > 0
  return (
    mmu.enabled === true ||
    LIST_KEYS.some((key) => {
      const value = mmu[key]
      return Array.isArray(value) && value.length > 0
    })
  )
}

/**
 * Happy Hare's gates as generic material observations, read-only, in gate
 * order. A gate reported empty (status 0) or with no material type carries
 * only its slot. `undefined` when there is no MMU, no gate, or the reported
 * shape is malformed, ambiguous or beyond the materials contract.
 */
export function mmuMaterials(mmu: unknown): Material[] | undefined {
  if (!mmuPresent(mmu)) return undefined
  const lengths: number[] = []
  for (const key of LIST_KEYS) {
    const value = mmu[key]
    if (value === undefined || value === null) continue
    if (!Array.isArray(value)) return undefined
    lengths.push(value.length)
  }
  const reported = gateCount(mmu.num_gates, 0)
  const count =
    reported > 0 ? reported : lengths.length ? Math.max(...lengths) : 0
  if (count <= 0 || count > MMU_MATERIALS_MAX) return undefined
  if (lengths.some((length) => length !== count)) return undefined
  const at = (key: (typeof LIST_KEYS)[number], index: number) =>
    listAt(mmu[key], index)
  const gates: Material[] = []
  for (let index = 0; index < count; index++) {
    const slot = `mmu:${index}`
    const raw = at('gate_material', index)
    const kind = typeof raw === 'string' ? raw.trim() : ''
    const status = at('gate_status', index)
    // Python's `== 0` also matches False.
    if (status === 0 || status === false || !kind) {
      gates.push({ slot })
      continue
    }
    const materialType = wireText(kind, 64)
    const colorHex = materialType
      ? gateColour(at('gate_color', index))
      : undefined
    gates.push({
      slot,
      ...(materialType ? { materialType } : {}),
      ...(colorHex ? { colorHex } : {}),
    })
  }
  return gates
}

/**
 * The materials one frame carries: the U1's toolheads when it reported them,
 * otherwise the MMU's gates. The two are never combined into one frame.
 */
export function moonrakerFrameMaterials(
  toolheads: Material[] | undefined,
  mmu: unknown,
): Material[] | undefined {
  return toolheads ?? mmuMaterials(mmu)
}
