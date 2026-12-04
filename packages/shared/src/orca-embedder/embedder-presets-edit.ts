// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/presets.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/presets.py

export type PresetKind = 'magnet' | 'nfc' | 'nut'
export type PresetShape = 'disc' | 'block'
export interface Preset {
  readonly id: string
  readonly label: string
  readonly kind: PresetKind
  readonly shape: PresetShape
  readonly l: number
  readonly w: number
  readonly t: number
  readonly builtin: boolean
  readonly d: number
  as_dict(): PresetData
}
export type PresetData = Record<string, unknown>
export class PresetError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail = '',
  ) {
    super(detail || code)
    this.name = 'PresetError'
  }
}
function preset(
  id: string,
  label: string,
  kind: PresetKind,
  shape: PresetShape,
  l: number,
  w: number,
  t: number,
  builtin = true,
): Preset {
  return Object.freeze({
    id,
    label,
    kind,
    shape,
    l,
    w,
    t,
    builtin,
    get d() {
      return this.l
    },
    as_dict() {
      const dimensions =
        this.shape === 'disc'
          ? { d: this.l, t: this.t }
          : { l: this.l, w: this.w, t: this.t }
      return {
        id: this.id,
        name: this.label,
        kind: this.kind,
        shape: this.shape,
        ...dimensions,
        builtin: this.builtin,
      }
    },
  })
}
const builtin: Preset[] = []
for (const [d, t] of <[number, number][]>[
  [3, 1],
  [4, 2],
  [5, 1],
  [5, 2],
  [5, 3],
  [6, 2],
  [6, 3],
  [8, 2],
  [8, 3],
  [10, 2],
  [10, 3],
  [10, 5],
  [12, 3],
  [15, 3],
  [20, 3],
])
  builtin.push(
    preset(
      `magnet-disc-${d}x${t}`,
      `${d}x${t} magnet`,
      'magnet',
      'disc',
      d,
      d,
      t,
    ),
  )
for (const [l, w, t] of <[number, number, number][]>[
  [10, 5, 2],
  [10, 5, 3],
  [20, 10, 2],
  [20, 10, 5],
])
  builtin.push(
    preset(
      `magnet-block-${l}x${w}x${t}`,
      `${l}x${w}x${t} magnet`,
      'magnet',
      'block',
      l,
      w,
      t,
    ),
  )
for (const d of [10, 13, 20, 22, 25, 30, 38])
  builtin.push(
    preset(`nfc-sticker-${d}`, `${d} mm NFC sticker`, 'nfc', 'disc', d, d, 0.4),
  )
for (const [d, t] of <[number, number][]>[
  [25, 1],
  [30, 2],
])
  builtin.push(
    preset(`nfc-coin-${d}x${t}`, `${d}x${t} NFC coin`, 'nfc', 'disc', d, d, t),
  )
builtin.push(preset('nfc-card', 'NFC card', 'nfc', 'block', 85.6, 54, 0.9))
for (const [size, af, t] of <[number, number, number][]>[
  [3, 5.5, 2.4],
  [4, 7, 3.2],
  [5, 8, 4],
  [6, 10, 5],
])
  builtin.push(
    preset(`nut-hex-m${size}`, `M${size} hex nut`, 'nut', 'disc', af, af, t),
  )
for (const [size, af, t] of <[number, number, number][]>[
  [3, 5.5, 2.4],
  [4, 7, 3.2],
  [5, 8, 4],
])
  builtin.push(
    preset(
      `nut-square-m${size}`,
      `M${size} square nut`,
      'nut',
      'block',
      af,
      af,
      t,
    ),
  )
export function find(pid: string): Preset | undefined {
  return builtin.find((p) => p.id === pid)
}
function g(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf'
  if (value === 0) return Object.is(value, -0) ? '-0' : '0'
  const sign = value < 0 ? '-' : ''
  const absolute = Math.abs(value)
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, absolute)
  const high = bits.getUint32(0)
  const low = bits.getUint32(4)
  const encodedExponent = (high >>> 20) & 0x7ff
  const significand =
    (BigInt(high & 0xfffff) << 32n) |
    BigInt(low) |
    (encodedExponent === 0 ? 0n : 1n << 52n)
  const binaryExponent =
    (encodedExponent === 0 ? -1022 : encodedExponent - 1023) - 52
  let numerator = significand
  let denominator = 1n
  if (binaryExponent >= 0) numerator <<= BigInt(binaryExponent)
  else denominator <<= BigInt(-binaryExponent)
  let exponent = Math.floor(Math.log10(absolute))
  const scale = 5 - exponent
  if (scale >= 0) numerator *= 10n ** BigInt(scale)
  else denominator *= 10n ** BigInt(-scale)
  let rounded = numerator / denominator
  const remainder = numerator % denominator
  if (
    remainder * 2n > denominator ||
    (remainder * 2n === denominator && rounded % 2n !== 0n)
  )
    rounded++
  if (rounded >= 1000000n) {
    rounded /= 10n
    exponent++
  }
  const digits = rounded.toString().padStart(6, '0')
  if (exponent < -4 || exponent >= 6) {
    const fraction = digits.slice(1).replace(/0+$/u, '')
    return `${sign}${digits[0]}${fraction ? `.${fraction}` : ''}e${exponent < 0 ? '-' : '+'}${Math.abs(exponent).toString().padStart(2, '0')}`
  }
  const position = exponent + 1
  const fixed =
    position <= 0
      ? `0.${'0'.repeat(-position)}${digits}`
      : position >= 6
        ? `${digits}${'0'.repeat(position - 6)}`
        : `${digits.slice(0, position)}.${digits.slice(position)}`
  return (
    sign +
    (fixed.includes('.')
      ? fixed.replace(/0+$/u, '').replace(/\.$/u, '')
      : fixed)
  )
}

export function defaultLabel(
  kind: PresetKind,
  shape: PresetShape,
  l: number,
  w: number,
  t: number,
): string {
  return `${(shape === 'disc' ? [l, t] : [l, w, t]).map(g).join('x')} ${{ magnet: 'magnet', nfc: 'NFC', nut: 'nut' }[kind]}`
}
function dim(raw: PresetData, key: string): number {
  const value = raw[key]
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new PresetError('bad_dimension', `${key} must be a number`)
  if (value <= 0 || value > 300)
    throw new PresetError(
      'bad_dimension',
      `${key} must be between 0 and 300 mm`,
    )
  return value
}
function pythonString(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return `[${value.map(pythonRepr).join(', ')}]`
  if (typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, item]) => `${pythonRepr(key)}: ${pythonRepr(item)}`)
      .join(', ')}}`
  return String(value)
}
function pythonRepr(value: unknown): string {
  return typeof value === 'string'
    ? `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
    : pythonString(value)
}
function parse(raw: unknown): PresetData {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new PresetError('bad_preset', 'a preset must be an object')
  const data: PresetData = Object.fromEntries(Object.entries(raw))
  const value = data.name
  const empty =
    !value ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  const name = (empty ? '' : pythonString(value)).trim().split(/\s+/u).join(' ')
  if (!name || [...name].length > 40)
    throw new PresetError('bad_name', 'the name must have 1 to 40 characters')
  const id =
    data.id == null
      ? `user-${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`
      : data.id
  if (typeof id !== 'string' || !id.startsWith('user-') || [...id].length > 40)
    throw new PresetError('bad_id', 'user preset ids start with user-')
  const kind = data.kind
  if (kind !== 'magnet' && kind !== 'nfc' && kind !== 'nut')
    throw new PresetError('bad_kind', 'kind must be magnet, nfc or nut')
  const shape = data.shape
  if (shape !== 'disc' && shape !== 'block')
    throw new PresetError('bad_shape', 'shape must be disc or block')
  if (shape === 'disc')
    return {
      id,
      name,
      kind,
      shape,
      d: dim(data, 'd'),
      t: dim(data, 't'),
      builtin: false,
    }
  return {
    id,
    name,
    kind,
    shape,
    l: dim(data, 'l'),
    w: dim(data, 'w'),
    t: dim(data, 't'),
    builtin: false,
  }
}
export function upsert(userPresets: PresetData[], raw: unknown): PresetData[] {
  const p = parse(raw)
  const rest = userPresets.filter((u) => u.id !== p.id)
  if (rest.length >= 200)
    throw new PresetError('too_many_presets', 'at most 200 presets')
  return rest.length !== userPresets.length
    ? userPresets.map((u) => (u.id === p.id ? { ...p } : u))
    : [...userPresets, p]
}
export function deletePreset(
  userPresets: PresetData[],
  pid: unknown,
): PresetData[] {
  const rest = userPresets.filter((u) => u.id !== pid)
  if (rest.length === userPresets.length)
    throw new PresetError('unknown_preset', pythonString(pid))
  return rest
}

export { defaultLabel as default_label, deletePreset as delete }
