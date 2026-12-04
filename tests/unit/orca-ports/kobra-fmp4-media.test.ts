// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/kobra-fmp4-media/fixtures.json'
import {
  mediaSegment,
  media_segment,
  moof,
  type KobraFmp4Sample,
} from '../../../packages/shared/src/orca-kobra/kobra-fmp4-media.ts'

const sample: KobraFmp4Sample = {
  sequence: 1,
  decodeTimeMs: 0n,
  durationMs: 100,
  compositionOffsetMs: 0,
  keyframe: true,
  data: new Uint8Array([0, 0, 0, 2, 0x65, 0xff]),
}

describe('bounded Kobra fragmented MP4 media', () => {
  for (const fixture of fixtures) {
    it(`matches pinned Python bytes: ${fixture.name}`, () => {
      const input = {
        sequence: fixture.seq,
        decodeTimeMs: BigInt(fixture.dts),
        durationMs: fixture.duration,
        compositionOffsetMs: fixture.cts,
        keyframe: fixture.key,
        data: Buffer.from(fixture.dataHex, 'hex'),
      }
      const result = mediaSegment(input)
      expect(result.kind).toBe('built')
      if (result.kind !== 'built') throw new Error('Expected media bytes')
      expect(Buffer.from(result.bytes).toString('hex')).toBe(
        fixture.expectedHex,
      )
      const header = moof(input)
      expect(header).toEqual({
        kind: 'built',
        bytes: new Uint8Array(
          Buffer.from(fixture.expectedHex.slice(0, 208), 'hex'),
        ),
      })
    })
  }

  it('preserves unknown sample bytes, subarray bounds and caller ownership', () => {
    const storage = new Uint8Array([99, 0, 255, 128, 77])
    const data = storage.subarray(1, 4)
    const result = media_segment({ ...sample, data })
    if (result.kind !== 'built') throw new Error('Expected media bytes')
    expect([...result.bytes.slice(104)]).toEqual([
      0, 0, 0, 11, 109, 100, 97, 116, 0, 255, 128,
    ])
    data.fill(1)
    expect([...result.bytes.slice(112)]).toEqual([0, 255, 128])
    expect([...storage]).toEqual([99, 1, 1, 1, 77])
  })

  it('encodes explicitly requested signed offsets without changing sample fields', () => {
    const result = moof(sample, -2147483648)
    if (result.kind !== 'built') throw new Error('Expected moof bytes')
    expect([...result.bytes.slice(80)]).toEqual([
      0, 0, 0, 1, 128, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 6, 2, 0, 0, 0, 0, 0, 0,
      0,
    ])
    expect(moof(sample, 2147483647).kind).toBe('built')
    for (const offset of [NaN, Infinity, 1.5, -2147483649, 2147483648]) {
      expect(moof(sample, offset)).toEqual({
        kind: 'refused',
        reason: 'invalid-data-offset',
      })
    }
  })

  it('refuses non-integral and out-of-range source struct fields', () => {
    const invalid: KobraFmp4Sample[] = [
      ...[-1, 4294967296, 0.5, NaN, Infinity].map((sequence) => ({
        ...sample,
        sequence,
      })),
      ...[-1, 4294967296, 0.5, NaN, Infinity].map((durationMs) => ({
        ...sample,
        durationMs,
      })),
      ...[-2147483649, 2147483648, 0.5, NaN, Infinity].map(
        (compositionOffsetMs) => ({ ...sample, compositionOffsetMs }),
      ),
      { ...sample, decodeTimeMs: -1n },
      { ...sample, decodeTimeMs: 18446744073709551616n },
    ]
    for (const input of invalid) {
      expect(mediaSegment(input)).toEqual({
        kind: 'refused',
        reason: 'invalid-sample',
      })
      expect(moof(input)).toEqual({ kind: 'refused', reason: 'invalid-sample' })
    }
  })

  it('refuses malformed runtime inputs before building bytes', () => {
    for (const input of [
      null,
      undefined,
      {},
      { ...sample, decodeTimeMs: 0 },
      { ...sample, keyframe: 1 },
      { ...sample, data: [0, 1] },
    ]) {
      expect(Reflect.apply(mediaSegment, undefined, [input])).toEqual({
        kind: 'refused',
        reason: 'invalid-sample',
      })
    }
  })

  it('accepts the byte ceiling and refuses one byte beyond before copying', () => {
    const data = new Uint8Array(4 * 1024 * 1024)
    data[0] = 0x65
    data[data.length - 1] = 0xff
    const result = mediaSegment({ ...sample, data })
    if (result.kind !== 'built') throw new Error('Expected boundary bytes')
    expect(result.bytes.length).toBe(4194416)
    expect([...result.bytes.slice(104, 113)]).toEqual([
      0, 64, 0, 8, 109, 100, 97, 116, 101,
    ])
    expect(result.bytes.at(-1)).toBe(255)
    const oversized = { ...sample, data: new Uint8Array(4194305) }
    expect(mediaSegment(oversized)).toEqual({
      kind: 'refused',
      reason: 'sample-too-large',
    })
    expect(moof(oversized)).toEqual({
      kind: 'refused',
      reason: 'sample-too-large',
    })
  })
})
