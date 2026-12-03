// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises'

// The shared camera clip, prepared as FLV.
//
// The picture data is the same real H.264 asset the RTSP path already plays:
// the FLV carries the AVC configuration record and one video tag per access
// unit, so a real FFmpeg decodes it. Only the container is synthetic.

/** The FLV file header: signature, version, flags and the data offset. */
export const flvHeader = Buffer.from([0x46, 0x4c, 0x56, 1, 1, 0, 0, 0, 9])

/** One FLV video tag: its header, the payload and the trailing tag size. */
export function flvTag(payload: Buffer, time: number): Buffer {
  const head = Buffer.alloc(11)
  head[0] = 9
  head.writeUIntBE(payload.length, 1, 3)
  head.writeUIntBE(time & 0xffffff, 4, 3)
  head[7] = (time >>> 24) & 255
  const previous = Buffer.alloc(4)
  previous.writeUInt32BE(11 + payload.length)
  return Buffer.concat([head, payload, previous])
}

export interface FlvFixture {
  /** The FLV file header with its first PreviousTagSize0. */
  header: Buffer
  /** The AVC sequence header payload: the configuration record. */
  config: Buffer
  /** One video tag payload per access unit; empty when it has no slice. */
  frames: Buffer[]
  /** The access units of the clip, NAL by NAL, for the RTSP path. */
  accessUnits: Buffer[][]
  /** The sequence parameter set, for the RTSP description. */
  sps: Buffer
  /** The picture parameter set. */
  pps: Buffer
}

/** Reads the shared H.264 clip and prepares the FLV that carries it. */
export async function loadFlvFixture(): Promise<FlvFixture> {
  const annex = await readFile(
    new URL('../../sim-cams/fixtures/test-pattern.h264', import.meta.url),
  )
  const starts: { start: number; data: number }[] = []
  for (let i = 0; i < annex.length - 3; i++) {
    if (
      annex[i] === 0 &&
      annex[i + 1] === 0 &&
      (annex[i + 2] === 1 || (annex[i + 2] === 0 && annex[i + 3] === 1))
    ) {
      const size = annex[i + 2] === 1 ? 3 : 4
      starts.push({ start: i, data: i + size })
      i += size - 1
    }
  }
  const nals = starts.map((s, i) =>
    annex.subarray(s.data, starts[i + 1]?.start ?? annex.length),
  )
  const sps = nals.find((n) => (n[0]! & 31) === 7)!
  const pps = nals.find((n) => (n[0]! & 31) === 8)!
  // The fixed Annex B clip has two slices per picture and no AUDs. A first
  // slice encodes first_mb_in_slice = 0 as the first set bit after the header.
  const accessUnits: Buffer[][] = [[]]
  let hasSlice = false
  for (const nal of nals) {
    const type = nal[0]! & 31
    const isSlice = type === 1 || type === 5
    if (isSlice && hasSlice && nal[1]! & 0x80) accessUnits.push([])
    accessUnits.at(-1)!.push(nal)
    hasSlice ||= isSlice
  }
  // The configuration record: the profile and the level of the SPS, the
  // four-byte NAL lengths, the SPS and the PPS.
  const config = Buffer.concat([
    Buffer.from([
      0x17,
      0,
      0,
      0,
      0,
      1,
      sps[1]!,
      sps[2]!,
      sps[3]!,
      0xff,
      0xe1,
      sps.length >> 8,
      sps.length & 255,
    ]),
    sps,
    Buffer.from([1, pps.length >> 8, pps.length & 255]),
    pps,
  ])
  const frames = accessUnits.map((unit) => {
    const slices = unit.filter((nal) => [1, 5].includes(nal[0]! & 31))
    if (slices.length === 0) return Buffer.alloc(0)
    const key = slices.some((nal) => (nal[0]! & 31) === 5)
    // An AVC FLV tag carries the whole access unit, including both slices.
    return Buffer.concat([
      Buffer.from([key ? 0x17 : 0x27, 1, 0, 0, 0]),
      ...slices.flatMap((nal) => {
        const length = Buffer.alloc(4)
        length.writeUInt32BE(nal.length)
        return [length, nal]
      }),
    ])
  })
  return {
    header: Buffer.concat([flvHeader, Buffer.alloc(4)]),
    config,
    frames,
    accessUnits,
    sps,
    pps,
  }
}
