// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee:src/u1control/u1.py
// (`fan_command`, the `fan` / `fan_generic cavity_fan` status-field
// declarations and the `aux_fan` read in `driver_states`).
// u1control is distributed under GPL-3.0-only by its author, bloodf; the
// source file carries no separate copyright line.
// Modified for Open3DFarmManager, 2026-12-04: translated from Python to
// TypeScript; accepts only an integer percent (no float or bool); reproduces
// Python's round-half-even for the M106 value with integer arithmetic; returns
// a typed failure instead of raising a translated ValueError; adds the U1
// status object names as constants and an aux-speed reader for the OpenFarm
// projection. The AGPL wrapper in commands.ts, u1-marker.ts and normalize.ts
// does admission, refusal and projection.
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, version 3. It is distributed WITHOUT ANY WARRANTY;
// see the GNU General Public License for details.

/** The two fans the U1 sets: part cooling (M106, [fan]) and auxiliary. */
export type U1Fan = 'part' | 'aux'

/**
 * Status object of each fan, from the U1 printer.cfg as declared upstream:
 * part cooling is Klipper's `[fan]`; aux is `fan_generic cavity_fan`
 * (M106 P2, the aux_cool_fan of `[fan]`).
 */
export const U1_FAN_OBJECTS: Readonly<Record<U1Fan, string>> = Object.freeze({
  part: 'fan',
  aux: 'fan_generic cavity_fan',
})

export function isU1Fan(value: unknown): value is U1Fan {
  return value === 'part' || value === 'aux'
}

/** Python 3 `round(n / 100)` for a non-negative integer n: half to even. */
function roundHalfEvenHundredths(n: number): number {
  const quotient = Math.floor(n / 100)
  const remainder = n - quotient * 100
  if (remainder > 50) return quotient + 1
  if (remainder < 50) return quotient
  return quotient % 2 === 0 ? quotient : quotient + 1
}

/**
 * The G-code line for one U1 fan at `percent` 0..100, or undefined when the
 * fan or value is not one the U1 takes. Upstream `fan_command`:
 *   part -> "M106 S%d" % round(percent * 255 / 100)
 *   aux  -> "SET_FAN_SPEED FAN=cavity_fan SPEED=%.2f" % (percent / 100)
 */
export function u1FanCommand(
  fan: unknown,
  percent: unknown,
): string | undefined {
  if (!isU1Fan(fan)) return undefined
  if (
    typeof percent !== 'number' ||
    !Number.isInteger(percent) ||
    percent < 0 ||
    percent > 100
  )
    return undefined
  if (fan === 'part') return `M106 S${roundHalfEvenHundredths(percent * 255)}`
  return `SET_FAN_SPEED FAN=cavity_fan SPEED=${(percent / 100).toFixed(2)}`
}

/**
 * Upstream `driver_states` reads `aux_fan` as the `speed` of
 * `fan_generic cavity_fan`. Returns the raw 0..1 speed, or undefined when the
 * object is absent or its speed is not a finite number.
 */
export function u1AuxFanSpeed(
  status: Readonly<Record<string, unknown>>,
): number | undefined {
  const object = status[U1_FAN_OBJECTS.aux]
  if (typeof object !== 'object' || object === null || Array.isArray(object))
    return undefined
  const speed = (object as Record<string, unknown>).speed
  return typeof speed === 'number' && Number.isFinite(speed) ? speed : undefined
}
