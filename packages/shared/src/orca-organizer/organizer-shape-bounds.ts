// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

// Decimal zero code points from the Python 3.14 / Unicode 16.0 reference.
// Only decimal digits are converted: compatibility normalization would also accept
// superscripts and circled numbers that Python float() refuses.
const decimalZeros = [
  0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66,
  0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810,
  0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620,
  0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30,
  0x10d40, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0,
  0x11650, 0x116c0, 0x116d0, 0x116da, 0x11730, 0x118e0, 0x11950, 0x11bf0,
  0x11c50, 0x11d50, 0x11da0, 0x11f50, 0x16130, 0x16a60, 0x16ac0, 0x16b50,
  0x16d70, 0x1ccf0, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140,
  0x1e2f0, 0x1e4f0, 0x1e5f1, 0x1e950, 0x1fbf0,
]

/** Parse bounded Python numeric polygon strings, retaining component and point order. */
export function parseOrganizerPolygon(
  points: readonly string[] | null | undefined,
): number[][] | null {
  if (points && points.length > 4096) {
    throw new Error('Polygon exceeds 4096 points')
  }
  const parsed = (points ?? []).map((point) => {
    if (point.length > 4096)
      throw new Error('Polygon point exceeds 4096 characters')
    return point.split('x').map(parsePythonFloat)
  })
  return parsed.length >= 3 ? parsed : null
}

function parsePythonFloat(value: string): number {
  // Python float() accepts U+0085, but refuses FEFF and U+001C..U+001F.
  const trimmed = value
    .replace(
      /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,
      '',
    )
    .replace(/[^\x00-\x7f]/gu, (digit) => {
      const code = digit.codePointAt(0)
      const zero = decimalZeros.find(
        (start) => code !== undefined && code >= start && code < start + 10,
      )
      return code !== undefined && zero !== undefined
        ? String(code - zero)
        : digit
    })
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
