// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

type Numeric = number | string
type ConfigValue = Numeric | boolean | null | readonly Numeric[]
export type BedPoint = readonly [Numeric, Numeric]
export type CheckedBedPoint = readonly [number, number]

export interface ClearanceConfig {
  print_sequence?: ConfigValue
  extruder_clearance_radius?: ConfigValue
  extruder_clearance_max_radius?: ConfigValue
}

function number(value: Numeric | boolean | null, finite: boolean): number {
  if (value === null || (finite && typeof value === 'boolean')) {
    throw new RangeError('Expected a number')
  }
  let result: number
  if (typeof value === 'string') {
    const text = value.trim()
    const digits = String.raw`\d(?:_?\d)*`
    const decimal = new RegExp(
      String.raw`^[+-]?(?:${digits}(?:\.(?:${digits})?)?|\.${digits})(?:[eE][+-]?${digits})?$`,
    )
    if (/^[+-]?(?:inf|infinity)$/i.test(text)) {
      result = text.startsWith('-') ? -Infinity : Infinity
    } else if (/^[+-]?nan$/i.test(text)) {
      result = NaN
    } else if (decimal.test(text)) {
      result = Number(text.replaceAll('_', ''))
    } else {
      throw new RangeError('Expected a number')
    }
  } else {
    result = Number(value)
  }
  if (finite && !Number.isFinite(result))
    throw new RangeError('Expected a finite number')
  return result
}

/** Check the source polygon's coordinates and positive XY extents, in mm. */
export function checkBed(poly: readonly BedPoint[]): CheckedBedPoint[] {
  const points = poly.map(
    ([x, y]) => [number(x, true), number(y, true)] as const,
  )
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  if (
    points.length < 3 ||
    Math.max(...xs) - Math.min(...xs) <= 0 ||
    Math.max(...ys) - Math.min(...ys) <= 0
  ) {
    throw new RangeError(
      'Bed must have at least three points and positive width and depth',
    )
  }
  return points
}

function truthy(value: ConfigValue | undefined): boolean {
  if (typeof value === 'number' && Number.isNaN(value)) return true
  return Array.isArray(value) ? value.length > 0 : Boolean(value)
}

/** Select per-object extruder clearance in mm, as in Package.clearance. */
export function clearance({
  config,
  plateSequence,
}: {
  config: ClearanceConfig
  plateSequence?: ConfigValue
}): number {
  const seq = truthy(plateSequence) ? plateSequence : config.print_sequence
  if (typeof seq !== 'string' || seq.trim().toLowerCase() !== 'by object')
    return 0
  const radius = truthy(config.extruder_clearance_radius)
    ? config.extruder_clearance_radius
    : truthy(config.extruder_clearance_max_radius)
      ? config.extruder_clearance_max_radius
      : 0
  if (Array.isArray(radius)) {
    const values = radius.map((value) => number(value, false))
    return values.reduce(
      (max, value) => (value > max ? value : max),
      values[0] ?? 0,
    )
  }
  if (
    typeof radius === 'number' ||
    typeof radius === 'string' ||
    typeof radius === 'boolean'
  ) {
    return number(radius, false)
  }
  return 0
}

/** Apply the upstream spacing/clearance limit on the bed's short side. */
export function usableBedSpacing({
  bed,
  spacing,
  clearanceMm,
}: {
  bed: readonly BedPoint[]
  spacing: number
  clearanceMm: number
}):
  | { kind: 'usable'; spacing: number; limit: number }
  | { kind: 'clearance_large'; clearance: number; limit: number }
  | { kind: 'spacing_large'; spacing: number; limit: number } {
  const points = checkBed(bed)
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const limit =
    Math.min(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
    ) / 2
  if (!Number.isFinite(spacing) || spacing < 0)
    throw new RangeError('Invalid spacing')
  const fromClearance = clearanceMm > spacing
  const effective = fromClearance ? clearanceMm : spacing
  if (effective >= limit) {
    return fromClearance
      ? { kind: 'clearance_large', clearance: effective, limit }
      : { kind: 'spacing_large', spacing: effective, limit }
  }
  return { kind: 'usable', spacing: effective, limit }
}
