// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// Copyright (C) 2026 Heitor Ramon

export type OrganizerPoint = readonly [number, number]
export type OrganizerTriangle = readonly [
  OrganizerPoint,
  OrganizerPoint,
  OrganizerPoint,
]
export type OrganizerConfig = Readonly<Record<string, unknown>>
export interface PrimeTowerItem {
  readonly printable: boolean
  /** Number of geometry parts, including empty parts, as in upstream Item.parts. */
  readonly partCount: number
  readonly filaments: readonly number[]
  readonly painted: boolean
}

// Python truthiness is significant for numeric zero, empty lists and string "0".
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  return (
    value !== null &&
    value !== undefined &&
    value !== false &&
    value !== 0 &&
    value !== ''
  )
}
function fallback(value: unknown, other: unknown): unknown {
  return truthy(value) ? value : other
}
function float(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return NaN
  const text = value.trim().replace(/(?<=\d)_(?=\d)/g, '')
  if (/^[+-]?(inf(inity)?|nan)$/i.test(text)) {
    if (/nan/i.test(text)) return NaN
    return text.startsWith('-') ? -Infinity : Infinity
  }
  if (!/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i.test(text))
    return NaN
  return Number(text)
}
function number(
  value: unknown,
  name: string,
  minimum = 0,
  strict = false,
): number {
  const parsed = float(value)
  if (
    !Number.isFinite(parsed) ||
    parsed < minimum ||
    (strict && parsed === minimum)
  ) {
    throw new RangeError(
      `${name} must be a finite number ${strict ? '>' : '>='} ${minimum}`,
    )
  }
  return parsed
}
function flag(input: unknown): boolean {
  const value: unknown =
    Array.isArray(input) && input.length === 1 ? input[0] : input
  if (value === undefined || value === null) return false
  if (typeof value === 'boolean') return value
  if (value === 0 || value === 1) return Boolean(value)
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['1', 'true', '0', 'false', ''].includes(normalized))
      return normalized === '1' || normalized === 'true'
  }
  throw new TypeError('enable_prime_tower: expected 0/1 or true/false')
}

/** Plate-local millimetre triangles. Null means upstream reserves no tower, not a known sliced size. */
export function primeTower(args: {
  readonly plate: number
  readonly config: OrganizerConfig
  readonly items: readonly PrimeTowerItem[]
}): readonly [OrganizerTriangle, OrganizerTriangle] | null {
  const { plate, config: cfg, items } = args
  if (!Number.isInteger(plate) || plate < 1)
    throw new RangeError('plate must be a whole number >= 1')
  if (!flag(cfg.enable_prime_tower)) return null
  const printing = items.filter((item) => item.printable && item.partCount > 0)
  const slots = new Set(printing.flatMap((item) => [...item.filaments]))
  if (slots.size < 2 && !printing.some((item) => item.painted)) return null
  function perPlate(key: string): number | null {
    const raw = cfg[key]
    const values: unknown[] = (Array.isArray(raw) ? raw : [raw]).filter(
      (value) => value !== null && value !== undefined && value !== '',
    )
    if (!values.length) return null
    return number(
      values.length >= plate ? values[plate - 1] : values[0],
      key,
      -Infinity,
    )
  }
  const x = perPlate('wipe_tower_x'),
    y = perPlate('wipe_tower_y')
  if (x === null || y === null) return null
  const width = number(
    fallback(cfg.prime_tower_width, 35),
    'prime_tower_width',
    0,
    true,
  )
  const brim = number(
    fallback(cfg.prime_tower_brim_width, 3),
    'prime_tower_brim_width',
  )
  const rawVolume = fallback(
    cfg.filament_prime_volume,
    fallback(cfg.prime_volume, 45),
  )
  const volume = Array.isArray(rawVolume)
    ? Math.max(...rawVolume.map((value) => number(value, 'prime volume')))
    : number(rawVolume, 'prime volume')
  const layer = number(fallback(cfg.layer_height, 0.2), 'layer_height', 0, true)
  const depth = Math.max(
    width,
    (Math.max(1, slots.size - 1) * volume) / (layer * width),
  )
  const angle =
    (number(
      fallback(cfg.wipe_tower_rotation_angle, 0),
      'wipe_tower_rotation_angle',
      -Infinity,
    ) *
      Math.PI) /
    180
  const originX = x,
    originY = y
  function rotate(px: number, py: number): OrganizerPoint {
    return [
      px * Math.cos(angle) - py * Math.sin(angle) + originX,
      px * Math.sin(angle) + py * Math.cos(angle) + originY,
    ]
  }
  const a = rotate(-brim, -brim),
    b = rotate(width + brim, -brim),
    c = rotate(width + brim, depth + brim),
    d = rotate(-brim, depth + brim)
  return [
    [a, b, c],
    [a, c, d],
  ]
}

function bedCoordinate(value: unknown, key: string): number {
  const parsed = float(value)
  if (
    Number.isNaN(parsed) &&
    !(typeof value === 'string' && /^[+-]?nan$/i.test(value.trim()))
  )
    throw new TypeError(`${key} has an invalid coordinate`)
  return parsed
}

/** Project bed polygons in plate-local mm; missing or short polygons remain unknown. */
export function organizerBed(config: OrganizerConfig): {
  printable: readonly OrganizerPoint[] | null
  excludes: readonly (readonly OrganizerPoint[])[]
} {
  function polygon(key: string): OrganizerPoint[] | null {
    const raw = config[key]
    if (!truthy(raw)) return null
    if (!Array.isArray(raw)) throw new TypeError(`${key} must be a list`)
    const points: OrganizerPoint[] = raw.map((value: unknown) => {
      if (typeof value !== 'string')
        throw new TypeError(`${key} point must be a string`)
      const components = value.split('x')
      if (components.length !== 2)
        throw new TypeError(`${key} point must have two coordinates`)
      return [
        bedCoordinate(components[0], key),
        bedCoordinate(components[1], key),
      ]
    })
    return points.length >= 3 ? points : null
  }
  const excluded = polygon('bed_exclude_area')
  return {
    printable: polygon('printable_area'),
    excludes: excluded ? [excluded] : [],
  }
}
