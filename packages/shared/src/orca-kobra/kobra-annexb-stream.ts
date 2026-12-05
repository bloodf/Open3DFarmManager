// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570,
// src/kobracontrol/fmp4.py: `FlvReader` and `Remuxer`.
// `init_segment`, `media_segment` and `sps_size` are reused from the sibling
// ports in this directory and are not duplicated here.
import { initSegment, type KobraFmp4InitResult } from './kobra-fmp4-init'
import { mediaSegment, type KobraFmp4Result } from './kobra-fmp4-media'
import { SpsError, spsSize } from './kobra-fmp4-sps'

/** Source `MAX_TAG`: the ceiling on one FLV tag body, checked before any copy. */
export const MAX_TAG = 4 * 1024 * 1024
/** Source `DEFAULT_DURATION`: milliseconds for a frame gap that is not believable. */
export const DEFAULT_DURATION = 100

// Source literals kept inline in `fmp4.py`.
const MIN_HEADER_OFFSET = 9
const MAX_HEADER_OFFSET = 1024
const MAX_GAP_MS = 5000
const MIN_DIMENSION = 16
const MAX_DIMENSION = 8192

const VIDEO_TAG = 9
const AVC_CODEC = 7
const AVC_SEQUENCE_HEADER = 0
const AVC_NALU = 1
const FRAME_TYPE_KEY = 1
const FRAME_TYPE_VIDEO_INFO = 5

/** One FLV tag, as the source splits it: `(tag_type, timestamp_ms, body)`. */
export interface KobraFlvTag {
  /** `tag[0] & 0x1F`. The source masks the filter and reserved bits off. */
  readonly type: number
  /** Milliseconds: the 24-bit timestamp with the extended byte in the top byte. */
  readonly timestampMs: number
  /** A copy of the tag body. The caller owns it and it never aliases the reader. */
  readonly body: Uint8Array
}

export type KobraFlvRefusalReason =
  /** Source `Unsupported("not an FLV stream")`. */
  | 'not-flv-stream'
  /** Source `FlvError("bad FLV header")`: the data offset is outside 9..1024. */
  | 'bad-flv-header'
  /** Source `FlvError("FLV tag too large")`: the declared body exceeds MAX_TAG. */
  | 'flv-tag-too-large'
  /** Port only: the chunk is not a byte array, where the source raises TypeError. */
  | 'invalid-chunk'

export interface KobraFlvRefusal {
  readonly kind: 'refused'
  readonly reason: KobraFlvRefusalReason
}

export type KobraFlvFeed =
  | { readonly kind: 'tags'; readonly tags: readonly KobraFlvTag[] }
  | KobraFlvRefusal

function uint32At(bytes: Uint8Array, at: number): number {
  return (
    bytes[at]! * 0x1000000 +
    ((bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!)
  )
}

function int24At(bytes: Uint8Array, at: number): number {
  const value = (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!
  return value & 0x800000 ? value - 0x1000000 : value
}

// `kobra-client-cert.ts` keeps an equivalent comparison module-private, so this
// port carries its own rather than exporting that one.
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

const hex2 = (value: number) => value.toString(16).padStart(2, '0')

/**
 * Source `FlvReader`: splits an FLV byte stream into tags however the bytes are
 * chunked. Bytes that do not yet complete a tag are retained for the next call.
 * Pure observation of the caller's bytes: no I/O, no transport, no command authority.
 */
export class FlvReader {
  private buf: Uint8Array = new Uint8Array(0)
  private header = false

  feed(chunk: Uint8Array): KobraFlvFeed {
    if (!(chunk instanceof Uint8Array)) {
      return { kind: 'refused', reason: 'invalid-chunk' }
    }
    const merged = new Uint8Array(this.buf.length + chunk.length)
    merged.set(this.buf)
    merged.set(chunk, this.buf.length)
    this.buf = merged

    const tags: KobraFlvTag[] = []
    if (!this.header) {
      if (this.buf.length < 9) return { kind: 'tags', tags }
      if (
        this.buf[0] !== 0x46 ||
        this.buf[1] !== 0x4c ||
        this.buf[2] !== 0x56
      ) {
        return { kind: 'refused', reason: 'not-flv-stream' }
      }
      const offset = uint32At(this.buf, 5)
      if (offset < MIN_HEADER_OFFSET || offset > MAX_HEADER_OFFSET) {
        return { kind: 'refused', reason: 'bad-flv-header' }
      }
      // Source `skip = offset + 4`: the header, then PreviousTagSize0.
      const skip = offset + 4
      if (this.buf.length < skip) return { kind: 'tags', tags }
      this.buf = this.buf.subarray(skip)
      this.header = true
    }

    while (this.buf.length >= 11) {
      const size = (this.buf[1]! << 16) | (this.buf[2]! << 8) | this.buf[3]!
      // The source checks the declared size before it has the whole tag.
      if (size > MAX_TAG) {
        return { kind: 'refused', reason: 'flv-tag-too-large' }
      }
      const total = 11 + size + 4
      if (this.buf.length < total) break
      tags.push({
        type: this.buf[0]! & 0x1f,
        timestampMs:
          ((this.buf[4]! << 16) | (this.buf[5]! << 8) | this.buf[6]!) +
          this.buf[7]! * 0x1000000,
        body: this.buf.slice(11, 11 + size),
      })
      this.buf = this.buf.subarray(total)
    }
    return { kind: 'tags', tags }
  }
}

type InitRefusalReason = Extract<
  KobraFmp4InitResult,
  { kind: 'refused' }
>['reason']
type MediaRefusalReason = Extract<
  KobraFmp4Result,
  { kind: 'refused' }
>['reason']

export type KobraAnnexbRefusalReason =
  | KobraFlvRefusalReason
  /** Source `Unsupported("the camera stream is not H.264")`. */
  | 'not-h264'
  /** Source `FlvError("bad AVC configuration")`. */
  | 'bad-avc-configuration'
  /** Source `FlvError("bad SPS")`, raised inside `sps_size`. */
  | 'bad-sps'
  /** Source `FlvError("bad SPS size %dx%d")`: a dimension outside 16..8192. */
  | 'bad-sps-size'
  /**
   * The reused `init_segment` port refused. Unreachable for a configuration the
   * source accepts: the bytes are below MAX_TAG and both dimensions are uint16.
   */
  | `init-segment:${InitRefusalReason}`
  /**
   * The reused `media_segment` port refused. Unreachable for a frame the source
   * accepts, short of 2**32 emitted frames or a decode time past uint64.
   */
  | `media-segment:${MediaRefusalReason}`

export interface KobraAnnexbRefusal {
  readonly kind: 'refused'
  readonly reason: KobraAnnexbRefusalReason
}

export type KobraAnnexbEvent =
  /** Source `("init", codec, bytes)`, once per stream and again if the SPS changes. */
  | {
      readonly kind: 'init'
      readonly codec: string
      readonly bytes: Uint8Array
    }
  /** Source `("media", bytes, keyframe)`: one moof+mdat per frame, from a keyframe on. */
  | {
      readonly kind: 'media'
      readonly bytes: Uint8Array
      readonly keyframe: boolean
    }

export type KobraAnnexbFeed =
  | { readonly kind: 'events'; readonly events: readonly KobraAnnexbEvent[] }
  | KobraAnnexbRefusal

/** Source `self.pending`: the frame waiting for the next one's timestamp. */
interface PendingFrame {
  readonly timestampMs: number
  readonly compositionOffsetMs: number
  readonly keyframe: boolean
  readonly data: Uint8Array
}

/**
 * Source `Remuxer`: turns the printer's HTTP-FLV camera stream into fragmented
 * MP4 events. A frame goes out when the next one arrives, so its duration is the
 * gap between them and decode times are the running sum of those durations.
 *
 * Pure byte transform: it performs no I/O, opens no transport and authorizes no
 * command. A refusal leaves the instance in the state the source's exception
 * would have left it in; callers should discard the instance after one.
 */
export class Remuxer {
  private readonly reader = new FlvReader()
  private avcc: Uint8Array | null = null
  private pending: PendingFrame | null = null
  private nextDts: bigint | null = null
  private sequence = 0

  feed(chunk: Uint8Array): KobraAnnexbFeed {
    const split = this.reader.feed(chunk)
    if (split.kind === 'refused') return split
    const events: KobraAnnexbEvent[] = []
    for (const tag of split.tags) {
      // Audio (none on the Kobra X) and script data are not needed.
      if (tag.type !== VIDEO_TAG || tag.body.length < 5) continue
      const flags = tag.body[0]!
      if ((flags & 0x80) !== 0 || (flags & 0x0f) !== AVC_CODEC) {
        return { kind: 'refused', reason: 'not-h264' }
      }
      const packet = tag.body[1]!
      const compositionOffsetMs = int24At(tag.body, 2)
      if (packet === AVC_SEQUENCE_HEADER) {
        const refusal = this.config(tag.body.subarray(5), events)
        if (refusal) return refusal
      } else if (
        packet === AVC_NALU &&
        this.avcc !== null &&
        flags >> 4 !== FRAME_TYPE_VIDEO_INFO
      ) {
        const keyframe = flags >> 4 === FRAME_TYPE_KEY
        // Wait for a keyframe: the decoder can start nowhere else.
        if (this.pending === null && this.nextDts === null && !keyframe) {
          continue
        }
        const refusal = this.frame(
          {
            timestampMs: tag.timestampMs,
            compositionOffsetMs,
            keyframe,
            data: tag.body.subarray(5),
          },
          events,
        )
        if (refusal) return refusal
      }
    }
    return { kind: 'events', events }
  }

  /** Source `_config`. */
  private config(
    avcc: Uint8Array,
    events: KobraAnnexbEvent[],
  ): KobraAnnexbRefusal | null {
    if (this.avcc !== null && sameBytes(avcc, this.avcc)) return null
    if (avcc.length < 8 || avcc[0] !== 1 || (avcc[5]! & 0x1f) < 1) {
      return { kind: 'refused', reason: 'bad-avc-configuration' }
    }
    const spsLength = (avcc[6]! << 8) | avcc[7]!
    let width: number
    let height: number
    try {
      ;[width, height] = spsSize(avcc.subarray(8, 8 + spsLength))
    } catch (error) {
      if (error instanceof SpsError) {
        return { kind: 'refused', reason: 'bad-sps' }
      }
      throw error
    }
    if (
      !(width >= MIN_DIMENSION && width <= MAX_DIMENSION) ||
      !(height >= MIN_DIMENSION && height <= MAX_DIMENSION)
    ) {
      return { kind: 'refused', reason: 'bad-sps-size' }
    }
    // A new decoder: a new stream. The sequence number keeps counting.
    const kept = avcc.slice()
    this.avcc = kept
    this.pending = null
    this.nextDts = null
    const init = initSegment(kept, width, height)
    if (init.kind === 'refused') {
      return { kind: 'refused', reason: `init-segment:${init.reason}` }
    }
    events.push({
      kind: 'init',
      codec: `avc1.${hex2(kept[1]!)}${hex2(kept[2]!)}${hex2(kept[3]!)}`,
      bytes: init.bytes,
    })
    return null
  }

  /** Source `_frame`. */
  private frame(
    frame: PendingFrame,
    events: KobraAnnexbEvent[],
  ): KobraAnnexbRefusal | null {
    if (this.pending !== null) {
      const { timestampMs, compositionOffsetMs, keyframe, data } = this.pending
      const gap = frame.timestampMs - timestampMs
      const durationMs = gap > 0 && gap <= MAX_GAP_MS ? gap : DEFAULT_DURATION
      // Source `self.next_dts or 0`: both None and 0 give the same decode time.
      const decodeTimeMs = this.nextDts ?? 0n
      this.nextDts = decodeTimeMs + BigInt(durationMs)
      this.sequence += 1
      const media = mediaSegment({
        sequence: this.sequence,
        decodeTimeMs,
        durationMs,
        compositionOffsetMs,
        keyframe,
        data,
      })
      if (media.kind === 'refused') {
        return { kind: 'refused', reason: `media-segment:${media.reason}` }
      }
      events.push({ kind: 'media', bytes: media.bytes, keyframe })
    }
    this.pending = frame
    return null
  }
}
