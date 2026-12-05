// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/kobra-annexb-stream/fixtures.json'
import {
  DEFAULT_DURATION,
  FlvReader,
  MAX_TAG,
  Remuxer,
  type KobraAnnexbEvent,
  type KobraFlvTag,
} from '../../../packages/shared/src/orca-kobra/kobra-annexb-stream.ts'

/** A byte reference from the fixtures: hex up to 4 KiB, a uniform fill beyond. */
interface ByteRef {
  readonly hex?: string
  readonly fill?: number
  readonly length?: number
  readonly sha256?: string
}

interface TagRef {
  readonly type: number
  readonly timestampMs: number
  readonly body: ByteRef
}

interface EventRef {
  readonly kind: 'init' | 'media'
  readonly codec?: string
  readonly bytes: ByteRef
  readonly keyframe?: boolean
}

interface CallRef {
  readonly kind: 'tags' | 'events' | 'refused'
  readonly tags?: readonly TagRef[]
  readonly events?: readonly EventRef[]
  readonly error?: string
  readonly message?: string
}

interface CaseRef {
  readonly name: string
  readonly chunks: readonly ByteRef[]
  readonly calls: readonly CallRef[]
}

const readerCases = fixtures.flvReader as unknown as readonly CaseRef[]
const remuxerCases = fixtures.remuxer as unknown as readonly CaseRef[]

function bytesOf(ref: ByteRef): Uint8Array {
  if (ref.hex !== undefined) return Uint8Array.from(Buffer.from(ref.hex, 'hex'))
  if (ref.fill !== undefined && ref.length !== undefined) {
    return new Uint8Array(ref.length).fill(ref.fill)
  }
  throw new Error('unusable fixture byte reference')
}

function expectBytes(actual: Uint8Array, ref: ByteRef): void {
  if (ref.hex !== undefined) {
    expect(Buffer.from(actual).toString('hex')).toBe(ref.hex)
    return
  }
  expect(actual.length).toBe(ref.length)
  expect(createHash('sha256').update(actual).digest('hex')).toBe(ref.sha256)
}

/**
 * Maps a pinned Python exception to the refusal reason the port must return.
 * An unmapped pair fails the test rather than passing silently.
 */
function reasonFor(error: string, message: string): string {
  const key = `${error}: ${message}`
  const known: Record<string, string> = {
    'Unsupported: not an FLV stream': 'not-flv-stream',
    'FlvError: bad FLV header': 'bad-flv-header',
    'FlvError: FLV tag too large': 'flv-tag-too-large',
    'Unsupported: the camera stream is not H.264': 'not-h264',
    'FlvError: bad AVC configuration': 'bad-avc-configuration',
    'FlvError: bad SPS': 'bad-sps',
  }
  const reason = known[key]
  if (reason !== undefined) return reason
  if (error === 'FlvError' && message.startsWith('bad SPS size ')) {
    return 'bad-sps-size'
  }
  throw new Error(`unmapped pinned refusal: ${key}`)
}

function expectTags(
  actual: readonly KobraFlvTag[],
  expected: readonly TagRef[],
): void {
  expect(actual.length).toBe(expected.length)
  for (const [index, want] of expected.entries()) {
    const got = actual[index]!
    expect(got.type).toBe(want.type)
    expect(got.timestampMs).toBe(want.timestampMs)
    expectBytes(got.body, want.body)
  }
}

function expectEvents(
  actual: readonly KobraAnnexbEvent[],
  expected: readonly EventRef[],
): void {
  expect(actual.length).toBe(expected.length)
  for (const [index, want] of expected.entries()) {
    const got = actual[index]!
    expect(got.kind).toBe(want.kind)
    if (want.kind === 'init') {
      if (got.kind !== 'init') throw new Error('Expected an init event')
      expect(got.codec).toBe(want.codec)
      expectBytes(got.bytes, want.bytes)
    } else {
      if (got.kind !== 'media') throw new Error('Expected a media event')
      expect(got.keyframe).toBe(want.keyframe)
      expectBytes(got.bytes, want.bytes)
    }
  }
}

describe('bounded Kobra camera stream framing', () => {
  for (const fixture of readerCases) {
    it(`matches pinned Python tags: ${fixture.name}`, () => {
      const reader = new FlvReader()
      for (const [index, chunkRef] of fixture.chunks.entries()) {
        const want = fixture.calls[index]
        if (!want) throw new Error('fixture is missing a call')
        const result = reader.feed(bytesOf(chunkRef))
        expect(result.kind).toBe(want.kind)
        if (want.kind === 'refused') {
          if (result.kind !== 'refused') throw new Error('Expected a refusal')
          expect(result.reason).toBe(reasonFor(want.error!, want.message!))
          return
        }
        if (result.kind !== 'tags') throw new Error('Expected tags')
        expectTags(result.tags, want.tags ?? [])
      }
      expect(fixture.calls.length).toBe(fixture.chunks.length)
    })
  }

  it('exposes the source constants', () => {
    expect(MAX_TAG).toBe(4 * 1024 * 1024)
    expect(DEFAULT_DURATION).toBe(100)
  })

  it('refuses a chunk that is not a byte array', () => {
    const reader = new FlvReader()
    for (const chunk of [null, undefined, 'FLV', [0x46, 0x4c, 0x56], 12]) {
      expect(Reflect.apply(reader.feed, reader, [chunk])).toEqual({
        kind: 'refused',
        reason: 'invalid-chunk',
      })
    }
  })

  it('does not alias the caller chunk or the retained buffer', () => {
    const fixture = readerCases.find(
      (candidate) => candidate.name === 'whole stream in one chunk',
    )
    if (!fixture) throw new Error('fixture is missing')
    const expected = fixture.calls[0]?.tags
    if (!expected) throw new Error('fixture has no expected tags')
    const stream = bytesOf(fixture.chunks[0]!)
    // Leave the last tag one byte short, so the reader must retain its head.
    const split = stream.length - 5
    const reader = new FlvReader()

    const first = stream.slice(0, split)
    const head = reader.feed(first)
    if (head.kind !== 'tags') throw new Error('Expected tags')
    expect(head.tags.length).toBe(1)
    expectBytes(head.tags[0]!.body, expected[0]!.body)

    // The caller's chunk and the returned body may both change afterwards.
    first.fill(0)
    head.tags[0]!.body.fill(0xee)

    const tail = reader.feed(stream.slice(split))
    if (tail.kind !== 'tags') throw new Error('Expected tags')
    expect(tail.tags.length).toBe(1)
    expect(tail.tags[0]!.type).toBe(expected[1]!.type)
    expect(tail.tags[0]!.timestampMs).toBe(expected[1]!.timestampMs)
    expectBytes(tail.tags[0]!.body, expected[1]!.body)
  })
})

describe('bounded Kobra camera stream remux feed', () => {
  for (const fixture of remuxerCases) {
    it(`matches pinned Python events: ${fixture.name}`, () => {
      const remuxer = new Remuxer()
      for (const [index, chunkRef] of fixture.chunks.entries()) {
        const want = fixture.calls[index]
        if (!want) throw new Error('fixture is missing a call')
        const result = remuxer.feed(bytesOf(chunkRef))
        expect(result.kind).toBe(want.kind)
        if (want.kind === 'refused') {
          if (result.kind !== 'refused') throw new Error('Expected a refusal')
          expect(result.reason).toBe(reasonFor(want.error!, want.message!))
          return
        }
        if (result.kind !== 'events') throw new Error('Expected events')
        expectEvents(result.events, want.events ?? [])
      }
      expect(fixture.calls.length).toBe(fixture.chunks.length)
    })
  }

  it('refuses a chunk that is not a byte array before reading it', () => {
    const remuxer = new Remuxer()
    for (const chunk of [null, undefined, 'FLV', [0x46, 0x4c, 0x56], 12]) {
      expect(Reflect.apply(remuxer.feed, remuxer, [chunk])).toEqual({
        kind: 'refused',
        reason: 'invalid-chunk',
      })
    }
  })

  it('is deterministic across independent instances', () => {
    const fixture = remuxerCases.find(
      (candidate) => candidate.name === 'config then key then inter',
    )
    if (!fixture) throw new Error('fixture is missing')
    const run = () => {
      const remuxer = new Remuxer()
      return fixture.chunks.map((chunkRef) => {
        const result = remuxer.feed(bytesOf(chunkRef))
        if (result.kind !== 'events') throw new Error('Expected events')
        return result.events.map((event) =>
          event.kind === 'init'
            ? {
                kind: event.kind,
                codec: event.codec,
                hex: Buffer.from(event.bytes).toString('hex'),
              }
            : {
                kind: event.kind,
                keyframe: event.keyframe,
                hex: Buffer.from(event.bytes).toString('hex'),
              },
        )
      })
    }
    expect(run()).toEqual(run())
  })

  it('emits one media segment per frame with the source decode times', () => {
    const fixture = remuxerCases.find(
      (candidate) => candidate.name === 'gap boundaries',
    )
    if (!fixture) throw new Error('fixture is missing')
    const remuxer = new Remuxer()
    const result = remuxer.feed(bytesOf(fixture.chunks[0]!))
    if (result.kind !== 'events') throw new Error('Expected events')
    const media = result.events.filter((event) => event.kind === 'media')
    expect(media.length).toBe(5)
    // Duration is the gap when it is believable, otherwise the default.
    const durations = media.map((event) => {
      if (event.kind !== 'media') throw new Error('Expected a media event')
      return Buffer.from(event.bytes).readUInt32BE(88)
    })
    expect(durations).toEqual([100, 100, 100, 100, 5000])
    // Decode times are the running sum, so no two samples overlap.
    const decodeTimes = media.map((event) => {
      if (event.kind !== 'media') throw new Error('Expected a media event')
      return Buffer.from(event.bytes).readBigUInt64BE(60)
    })
    expect(decodeTimes).toEqual([0n, 100n, 200n, 300n, 400n])
    // Sequence numbers start at one and do not reset.
    const sequences = media.map((event) => {
      if (event.kind !== 'media') throw new Error('Expected a media event')
      return Buffer.from(event.bytes).readUInt32BE(20)
    })
    expect(sequences).toEqual([1, 2, 3, 4, 5])
  })
})
