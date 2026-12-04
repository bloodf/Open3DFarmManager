// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

/** One video sample. Decode time, duration and composition offset use milliseconds. */
export interface KobraFmp4Sample {
  readonly sequence: number
  readonly decodeTimeMs: bigint
  readonly durationMs: number
  readonly compositionOffsetMs: number
  readonly keyframe: boolean
  /** Opaque AVC sample bytes, preserved in order without parsing or rewriting. */
  readonly data: Uint8Array
}

export type KobraFmp4Result =
  | { readonly kind: 'built'; readonly bytes: Uint8Array }
  | {
      readonly kind: 'refused'
      readonly reason:
        'invalid-sample' | 'sample-too-large' | 'invalid-data-offset'
    }

// The source bounds an incoming FLV tag to 4 MiB. Apply that ceiling before copying.
const MAX_SAMPLE_BYTES = 4 * 1024 * 1024
const MOOF_BYTES = 104
const DATA_OFFSET = MOOF_BYTES + 8

function uint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff
}

function int32(value: number): boolean {
  return Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff
}

function refusal(sample: KobraFmp4Sample): KobraFmp4Result | null {
  if (
    sample === null ||
    typeof sample !== 'object' ||
    !uint32(sample.sequence) ||
    typeof sample.decodeTimeMs !== 'bigint' ||
    sample.decodeTimeMs < 0n ||
    sample.decodeTimeMs > 0xffffffffffffffffn ||
    !uint32(sample.durationMs) ||
    !int32(sample.compositionOffsetMs) ||
    typeof sample.keyframe !== 'boolean' ||
    !(sample.data instanceof Uint8Array)
  ) {
    return { kind: 'refused', reason: 'invalid-sample' }
  }
  return sample.data.byteLength > MAX_SAMPLE_BYTES
    ? { kind: 'refused', reason: 'sample-too-large' }
    : null
}

/** Build the source's single-sample moof, including a caller-specified signed data offset. */
export function moof(
  sample: KobraFmp4Sample,
  dataOffset: number = DATA_OFFSET,
): KobraFmp4Result {
  const invalid = refusal(sample)
  if (invalid) return invalid
  if (!int32(dataOffset)) {
    return { kind: 'refused', reason: 'invalid-data-offset' }
  }
  const bytes = new Uint8Array(MOOF_BYTES)
  const view = new DataView(bytes.buffer)
  // Fixed layout from box/full in fmp4.py. No size-driven loop or intermediate payloads.
  function box(at: number, size: number, kind: number) {
    view.setUint32(at, size)
    view.setUint32(at + 4, kind)
  }
  box(0, 104, 0x6d6f6f66) // moof
  box(8, 16, 0x6d666864) // mfhd
  view.setUint32(20, sample.sequence)
  box(24, 80, 0x74726166) // traf
  box(32, 16, 0x74666864) // tfhd
  view.setUint32(40, 0x20000)
  view.setUint32(44, 1)
  box(48, 20, 0x74666474) // tfdt
  view.setUint32(56, 0x01000000)
  view.setBigUint64(60, sample.decodeTimeMs)
  box(68, 36, 0x7472756e) // trun
  view.setUint32(76, 0x01000f01)
  view.setUint32(80, 1)
  view.setInt32(84, dataOffset)
  view.setUint32(88, sample.durationMs)
  view.setUint32(92, sample.data.byteLength)
  view.setUint32(96, sample.keyframe ? 0x02000000 : 0x01010000)
  view.setInt32(100, sample.compositionOffsetMs)
  return { kind: 'built', bytes }
}

/** Pure file/container transform. This neither sends bytes nor authorizes a command. */
export function mediaSegment(sample: KobraFmp4Sample): KobraFmp4Result {
  const header = moof(sample)
  if (header.kind === 'refused') return header
  const bytes = new Uint8Array(DATA_OFFSET + sample.data.byteLength)
  bytes.set(header.bytes)
  const view = new DataView(bytes.buffer)
  view.setUint32(MOOF_BYTES, 8 + sample.data.byteLength)
  view.setUint32(MOOF_BYTES + 4, 0x6d646174) // mdat
  bytes.set(sample.data, DATA_OFFSET)
  return { kind: 'built', bytes }
}

export { mediaSegment as media_segment }
