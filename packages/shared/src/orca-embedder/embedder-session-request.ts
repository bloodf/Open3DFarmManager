// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/session.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/session.py
//
// Session._current, Session._usable_entry and Session._request against explicit snapshots: the caller supplies the
// loaded job, its plate-frame meshes and the settings values. Nothing here loads, plans, applies or calls a host.

import type { Vector3 } from './embedder-frames'
import {
  defaultLabel,
  find,
  PresetError,
  upsert,
  type PresetKind,
  type PresetShape,
} from './embedder-presets-edit'
import { face_centre } from './face-centre'
import { triangle_normal } from './surface-tilt'

/** mm a clicked point may sit off its triangle's plane. */
const POINT_TOLERANCE = 1.0

/**
 * One build item on the job's plate. The source keeps `obj.parts` and `meshes` as parallel tuples and asks the
 * package for `has_cut_connectors(obj.id)`; here one `parts` list carries each part's subtype next to its plate-frame
 * mesh, and `hasCutConnectors` is that per-object-id answer.
 */
export interface SessionEntrySnapshot {
  readonly id: string | number
  readonly name: string
  readonly plain: boolean
  readonly hasCutConnectors: boolean
  readonly parts: readonly {
    readonly subtype: string
    readonly positions: readonly number[]
    readonly indices: readonly number[]
  }[]
}

export interface SessionJobSnapshot {
  readonly id: string
  readonly applied: boolean
  readonly hasModelSettings: boolean
  readonly entries: readonly SessionEntrySnapshot[]
}

export interface SessionSettingsSnapshot {
  readonly cover_nfc: number
  readonly cover_magnet: number
  readonly user_presets?: readonly unknown[] | null
}

/** The insert a request names, as `presets.Preset`: `d` is the source's `l` alias. */
export interface SessionInsert {
  readonly id: string
  readonly label: string
  readonly kind: PresetKind
  readonly shape: PresetShape
  readonly l: number
  readonly w: number
  readonly t: number
  readonly d: number
  readonly builtin: boolean
}

export type SessionRequestResult =
  | {
      readonly ok: true
      readonly entry: SessionEntrySnapshot
      readonly part: number
      readonly request: {
        readonly insert: SessionInsert
        readonly mode: unknown
        readonly point: Vector3
        readonly normal: Vector3
        readonly spin: number
        readonly cover: number
        readonly shape: unknown
        readonly polarity: 'N' | 'S' | null
      }
    }
  | { readonly ok: false; readonly code: string; readonly detail: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(code: string, detail: string): never {
  throw new PresetError(code, detail)
}

/**
 * `_float`: the settings reader's `float()` coercion, null where the source returns None. It takes what CPython
 * takes: booleans and ints, ASCII and Unicode decimal digits, underscores between digits, and the whitespace
 * `float()` strips — Unicode whitespace above U+007F, ASCII whitespace below it. A bigint past the double range is
 * null, where the source raises OverflowError instead.
 */
export function sessionFloat(value: unknown): number | null {
  if (typeof value === 'boolean') return Number(value)
  if (typeof value === 'bigint') {
    const wide = Number(value)
    return Number.isFinite(wide) ? wide : null
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const decimal = value
    .replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
    .replace(/\p{Decimal_Number}/gu, (digit) => {
      const code = digit.codePointAt(0)!
      let start = code
      while (/\p{Decimal_Number}/u.test(String.fromCodePoint(start - 1)))
        start--
      return String((code - start) % 10)
    })
  if (
    !/^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/u.test(
      decimal,
    )
  )
    return null
  const result = Number(decimal.replaceAll('_', ''))
  return Number.isFinite(result) ? result : null
}

function number(
  value: unknown,
  key: string,
  low = -Infinity,
  high = Infinity,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < low ||
    value > high
  )
    return refuse('bad_request', `${key} must be a number`)
  return value
}

function index(value: unknown, key: string, size: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value >= size
  )
    return refuse('bad_request', `${key} is out of range`)
  return value
}

function resolveInsert(
  args: Record<string, unknown>,
  userPresets: readonly unknown[],
): SessionInsert {
  const custom = isRecord(args.custom) ? args.custom : null
  let raw: Record<string, unknown>
  if (custom) {
    raw = { ...custom, id: 'user-custom', name: 'custom' }
  } else {
    const pid = args.preset
    if (typeof pid !== 'string')
      return refuse('no_preset', 'name a preset or give custom dimensions')
    const builtin = find(pid)
    if (builtin) {
      const { id, label, kind, shape, l, w, t, d } = builtin
      return { id, label, kind, shape, l, w, t, d, builtin: true }
    }
    const saved = userPresets.find(
      (preset) => isRecord(preset) && preset.id === pid,
    )
    if (!isRecord(saved)) return refuse('unknown_preset', pid)
    raw = saved
  }
  // A fixed id for custom data keeps the preset validator on its deterministic path.
  const validated = upsert([], raw)[0]!
  const kind = validated.kind as PresetKind
  const shape = validated.shape as PresetShape
  const l = (shape === 'disc' ? validated.d : validated.l) as number
  const w = shape === 'disc' ? l : (validated.w as number)
  const t = validated.t as number
  return {
    id: custom ? 'custom' : (validated.id as string),
    label: custom
      ? defaultLabel(kind, shape, l, w, t)
      : (validated.name as string),
    kind,
    shape,
    l,
    w,
    t,
    d: l,
    builtin: false,
  }
}

/**
 * The validated request for one pocket, or the source's refusal.
 *
 * The order is `_plan_at`'s: a pocket that is not an object, then `_current`'s job identity, then `_usable_entry`
 * and `_request`. `mode` and `pocket_shape` pass through unvalidated, as in `Session._request`; `plan()` in
 * embedder-plan.ts refuses them as `bad_mode` and `bad_shape`.
 *
 * A snapshot that is not a loaded job (a missing entry, part or mesh) is the caller's contract rather than a refusal
 * here: the source raises on the same malformed state.
 */
export function resolveSessionRequest(
  job: SessionJobSnapshot | null | undefined,
  settings: SessionSettingsSnapshot,
  args: unknown,
): SessionRequestResult {
  try {
    if (!isRecord(args)) return refuse('bad_request', 'a pocket is an object')
    if (
      !job ||
      typeof args.job !== 'string' ||
      args.job !== job.id ||
      job.applied
    )
      return refuse(
        'stale_job',
        'the project was loaded again or already applied; load it once more',
      )
    const entry = job.entries[index(args.object, 'object', job.entries.length)]!
    if (entry.hasCutConnectors) return refuse('cut_object', entry.name)
    if (!job.hasModelSettings)
      return refuse(
        'no_model_settings',
        'the project has no model_settings.config',
      )
    if (entry.plain) return refuse('unsupported_object', entry.name)
    const part = index(args.part, 'part', entry.parts.length)
    const { subtype, positions, indices } = entry.parts[part]!
    if (subtype !== 'normal_part')
      return refuse('bad_part', 'pockets go on model parts only')
    const tri = index(args.tri, 'tri', Math.floor(indices.length / 3))
    const corner = (offset: number): Vector3 => {
      const start = 3 * indices[3 * tri + offset]!
      return [positions[start]!, positions[start + 1]!, positions[start + 2]!]
    }
    const corners: readonly [Vector3, Vector3, Vector3] = [
      corner(0),
      corner(1),
      corner(2),
    ]
    let normal: Vector3
    try {
      normal = triangle_normal(corners[0], corners[1], corners[2])
    } catch {
      return refuse('bad_triangle', 'the face has no area')
    }
    // An index past `positions` reads as NaN here and raises in the source; either way the face has no usable normal.
    if (!normal.every(Number.isFinite))
      return refuse('bad_triangle', 'the face has no area')
    const click = args.point
    if (!Array.isArray(click) || click.length !== 3)
      return refuse('bad_request', 'point is [x, y, z]')
    let point: Vector3 = [
      number(click[0], 'v'),
      number(click[1], 'v'),
      number(click[2], 'v'),
    ]
    const origin = corners[0]
    if (
      Math.abs(
        (point[0] - origin[0]) * normal[0] +
          (point[1] - origin[1]) * normal[1] +
          (point[2] - origin[2]) * normal[2],
      ) > POINT_TOLERANCE
    )
      return refuse('bad_point', 'the point is not on the face')
    const center = Object.hasOwn(args, 'center') ? args.center : false
    if (typeof center !== 'boolean')
      return refuse('bad_request', 'center is true or false')
    if (center) point = face_centre(positions, indices, tri, normal) ?? point
    const insert = resolveInsert(
      args,
      // `presets.resolve` iterates `user_presets or []`; anything that is not a list names no preset here.
      Array.isArray(settings.user_presets) ? settings.user_presets : [],
    )
    const cover =
      args.cover == null
        ? insert.kind === 'nfc'
          ? settings.cover_nfc
          : settings.cover_magnet
        : number(args.cover, 'cover', 0, 10)
    const spin = number(Object.hasOwn(args, 'spin') ? args.spin : 0, 'spin')
    const polarity = args.polarity ?? null
    if (
      polarity !== null &&
      ((polarity !== 'N' && polarity !== 'S') || insert.kind !== 'magnet')
    )
      return refuse('bad_request', 'polarity is N or S for magnets')
    return {
      ok: true,
      entry,
      part,
      request: {
        insert,
        mode: args.mode ?? null,
        point,
        normal,
        spin,
        cover,
        shape: args.pocket_shape ?? null,
        polarity,
      },
    }
  } catch (error) {
    if (!(error instanceof PresetError)) throw error
    return { ok: false, code: error.code, detail: error.detail }
  }
}
