// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export type KobraFmp4InitResult =
  | { readonly kind: 'built'; readonly bytes: Uint8Array }
  | {
      readonly kind: 'refused'
      readonly reason:
        | 'invalid-box'
        | 'invalid-full-header'
        | 'invalid-dimensions'
        | 'invalid-avcc'
        | 'avcc-too-large'
    }

type Refused = Extract<KobraFmp4InitResult, { kind: 'refused' }>

// Source MAX_TAG: an AVC configuration arrives inside one FLV tag, bounded before copying.
const MAX_AVCC_BYTES = 4 * 1024 * 1024
const MAX_UINT32 = 0xffffffff
const TIMESCALE = 1000
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))

function bytesOf(...values: [width: 16 | 32, value: number][]): Uint8Array {
  const out = new Uint8Array(values.reduce((n, [w]) => n + w / 8, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const [width, value] of values) {
    if (width === 16) view.setUint16(at, value)
    else view.setUint32(at, value)
    at += width / 8
  }
  return out
}

const u32 = (...values: number[]) =>
  bytesOf(...values.map((v): [32, number] => [32, v]))
const u16 = (...values: number[]) =>
  bytesOf(...values.map((v): [16, number] => [16, v]))

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

function rawBox(kind: Uint8Array, parts: readonly Uint8Array[]): Uint8Array {
  const payload = concat(parts)
  return concat([u32(8 + payload.byteLength), kind, payload])
}

function rawFull(
  kind: Uint8Array,
  version: number,
  flags: number,
  parts: readonly Uint8Array[],
): Uint8Array {
  return rawBox(kind, [
    u32(Number((BigInt(version) << 24n) | BigInt(flags))),
    ...parts,
  ])
}

const b = (kind: string, ...parts: Uint8Array[]) => rawBox(ascii(kind), parts)
const f = (
  kind: string,
  version: number,
  flags: number,
  ...parts: Uint8Array[]
) => rawFull(ascii(kind), version, flags, parts)

const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)

function boxRefusal(
  kind: Uint8Array,
  parts: readonly Uint8Array[],
): Refused | null {
  if (
    !(kind instanceof Uint8Array) ||
    !parts.every((p) => p instanceof Uint8Array)
  ) {
    return { kind: 'refused', reason: 'invalid-box' }
  }
  const size = 8 + parts.reduce((n, p) => n + p.byteLength, 0)
  // Source struct ">I" size: Python raises struct.error past uint32.
  return size > MAX_UINT32 ? { kind: 'refused', reason: 'invalid-box' } : null
}

/**
 * Source `box`: big-endian uint32 size (8 + payload length), then the kind bytes and payload.
 * Like the source, the kind is copied as given and its length is not checked.
 */
export function box(
  kind: Uint8Array,
  ...parts: Uint8Array[]
): KobraFmp4InitResult {
  const invalid = boxRefusal(kind, parts)
  return invalid ?? { kind: 'built', bytes: rawBox(kind, parts) }
}

/**
 * Source `full`: a box whose payload starts with uint32 `version << 24 | flags`.
 * The combined header must fit an unsigned 32-bit integer, as the source struct requires;
 * flags wider than 24 bits are OR-ed with the version exactly as upstream does.
 */
export function full(
  kind: Uint8Array,
  version: number,
  flags: number,
  ...parts: Uint8Array[]
): KobraFmp4InitResult {
  if (!Number.isSafeInteger(version) || !Number.isSafeInteger(flags)) {
    return { kind: 'refused', reason: 'invalid-full-header' }
  }
  const header = (BigInt(version) << 24n) | BigInt(flags)
  if (header < 0n || header > BigInt(MAX_UINT32)) {
    return { kind: 'refused', reason: 'invalid-full-header' }
  }
  const invalid = boxRefusal(kind, [new Uint8Array(4), ...parts])
  return (
    invalid ?? { kind: 'built', bytes: rawFull(kind, version, flags, parts) }
  )
}

const uint16 = (v: number) => Number.isInteger(v) && v >= 0 && v <= 0xffff

/**
 * Source `init_segment`: ftyp + moov for one AVC video track at a 1000 Hz timescale.
 * Width and height are pixels packed as uint16, matching source struct limits. The source
 * remuxer's 16..8192 SPS check is a caller concern and is not applied here. AVC configuration
 * bytes are opaque and copied unchanged into avcC.
 * Pure file/container transform. This neither sends bytes nor authorizes a command.
 */
export function initSegment(
  avcc: Uint8Array,
  width: number,
  height: number,
): KobraFmp4InitResult {
  if (!(avcc instanceof Uint8Array))
    return { kind: 'refused', reason: 'invalid-avcc' }
  if (avcc.byteLength > MAX_AVCC_BYTES)
    return { kind: 'refused', reason: 'avcc-too-large' }
  if (!uint16(width) || !uint16(height)) {
    return { kind: 'refused', reason: 'invalid-dimensions' }
  }
  const zero = u32(0)
  const avc1 = b(
    'avc1',
    new Uint8Array(6),
    u16(1),
    new Uint8Array(16),
    u16(width, height),
    concat([u32(0x480000, 0x480000, 0), u16(1)]),
    new Uint8Array(32),
    u16(0x18, 0xffff), // ">h" -1
    b('avcC', avcc),
  )
  const stbl = b(
    'stbl',
    f('stsd', 0, 0, u32(1), avc1),
    f('stts', 0, 0, zero),
    f('stsc', 0, 0, zero),
    f('stsz', 0, 0, zero, zero),
    f('stco', 0, 0, zero),
  )
  const minf = b(
    'minf',
    f('vmhd', 0, 1, new Uint8Array(8)),
    b('dinf', f('dref', 0, 0, u32(1), f('url ', 0, 1))),
    stbl,
  )
  const mdia = b(
    'mdia',
    f('mdhd', 0, 0, concat([u32(0, 0, TIMESCALE, 0), u16(0x55c4, 0)])),
    f(
      'hdlr',
      0,
      0,
      zero,
      ascii('vide'),
      new Uint8Array(12),
      ascii('VideoHandler\0'),
    ),
    minf,
  )
  const tkhd = f(
    'tkhd',
    0,
    3,
    u32(0, 0, 1, 0, 0),
    new Uint8Array(8),
    u16(0, 0, 0, 0),
    MATRIX,
    u32(width * 0x10000, height * 0x10000),
  )
  const mvhd = f(
    'mvhd',
    0,
    0,
    concat([u32(0, 0, TIMESCALE, 0, 0x10000), u16(0x100)]),
    new Uint8Array(10),
    MATRIX,
    new Uint8Array(24),
    u32(2),
  )
  const mvex = b('mvex', f('trex', 0, 0, u32(1, 1, 0, 0, 0)))
  const ftyp = b('ftyp', ascii('isom'), u32(0x200), ascii('isomiso6avc1mp41'))
  return {
    kind: 'built',
    bytes: concat([ftyp, b('moov', mvhd, b('trak', tkhd, mdia), mvex)]),
  }
}

export { initSegment as init_segment }
