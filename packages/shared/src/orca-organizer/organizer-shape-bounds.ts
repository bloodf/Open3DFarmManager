// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

/** Parse ASCII project-settings polygon strings, retaining component and point order. */
export function parseOrganizerPolygon(
  points: readonly string[] | null | undefined,
): number[][] | null {
  const parsed = (points ?? []).map((point) =>
    point.split('x').map(parsePythonFloat),
  )
  return parsed.length >= 3 ? parsed : null
}

function parsePythonFloat(value: string): number {
  const trimmed = value.trim()
  if (/^[+-]?(?:inf(?:inity)?|nan)$/i.test(trimmed)) {
    if (/nan/i.test(trimmed)) return NaN
    return trimmed.startsWith('-') ? -Infinity : Infinity
  }
  if (
    !/^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?$/i.test(
      trimmed,
    )
  ) {
    throw new Error(`Invalid polygon coordinate: ${value}`)
  }
  return Number(trimmed.replaceAll('_', ''))
}

export type OrganizerVertex = readonly [number, number, number, ...number[]]
export type OrganizerPart = readonly OrganizerVertex[]
export type OrganizerXY = readonly [number, number]

/** Return the XY extrema of all vertices in all parts, in the input's units. */
export function organizerXYBox(parts: readonly OrganizerPart[]): {
  min: OrganizerXY
  max: OrganizerXY
} {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let count = 0
  for (const part of parts) {
    for (const [x, y] of part) {
      minX = minX === 0 && x === 0 ? x : Math.min(minX, x)
      minY = minY === 0 && y === 0 ? y : Math.min(minY, y)
      maxX = maxX === 0 && x === 0 ? x : Math.max(maxX, x)
      maxY = maxY === 0 && y === 0 ? y : Math.max(maxY, y)
      count++
    }
  }
  if (count === 0) throw new Error('Cannot compute bounds of an empty mesh')
  return { min: [minX, minY], max: [maxX, maxY] }
}
