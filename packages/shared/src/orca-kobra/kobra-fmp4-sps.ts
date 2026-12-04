// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol src/kobracontrol/fmp4.py at 94c76fd64d3600c7a43801a0540c799c0d6f9570.

const HIGH_PROFILES = new Set([
  100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135,
])
const MAX_SPS_BYTES = 1024 * 1024
const MAX_POC_CYCLE = 4096

export class SpsError extends Error {}

/** Upstream's bit reader pads reads past the end with zero bits. */
export class Bits {
  private pos = 0

  constructor(private readonly data: Uint8Array) {
    if (data.length > MAX_SPS_BYTES) throw new SpsError('SPS too large')
  }

  u(n: number): number {
    if (!Number.isInteger(n) || n < 0 || n > 32)
      throw new SpsError('bad bit count')
    let value = 0
    for (let i = 0; i < n; i++) {
      const byte = this.data[Math.floor(this.pos / 8)] ?? 0
      value = value * 2 + ((byte >> (7 - (this.pos % 8))) & 1)
      this.pos++
    }
    return value
  }

  ue(): number {
    let zeros = 0
    while (!this.u(1)) {
      if (++zeros > 31) throw new SpsError('bad SPS')
    }
    return 2 ** zeros - 1 + this.u(zeros)
  }

  se(): number {
    const value = this.ue()
    return value % 2 ? (value + 1) / 2 : -(value / 2) || 0
  }
}

/**
 * Returns [width, height] in pixels, as computed by the upstream SPS parser.
 * Reads past the input are zero-padded, so some truncated input can still return
 * dimensions. Throws SpsError for malformed codes or resource-limit refusals;
 * callers must validate dimensions for their use.
 */
export function spsSize(sps: Uint8Array): [number, number] {
  if (sps.length > MAX_SPS_BYTES) throw new SpsError('SPS too large')
  const rbsp: number[] = []
  for (let i = 0; i < sps.length; i++) {
    if (sps[i] === 0 && sps[i + 1] === 0 && sps[i + 2] === 3) {
      rbsp.push(0, 0)
      i += 2
    } else {
      rbsp.push(sps[i] ?? 0)
    }
  }
  const b = new Bits(Uint8Array.from(rbsp.slice(1)))
  const profile = b.u(8)
  b.u(16)
  b.ue()
  let chroma = 1
  if (HIGH_PROFILES.has(profile)) {
    chroma = b.ue()
    if (chroma === 3) b.u(1)
    b.ue()
    b.ue()
    b.u(1)
    if (b.u(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (b.u(1)) {
          let last = 8
          let next = 8
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (next) next = (((last + b.se()) % 256) + 256) % 256
            last = next || last
          }
        }
      }
    }
  }
  b.ue()
  const poc = b.ue()
  if (poc === 0) b.ue()
  else if (poc === 1) {
    b.u(1)
    b.se()
    b.se()
    const count = b.ue()
    if (count > MAX_POC_CYCLE) throw new SpsError('SPS POC cycle too large')
    for (let i = 0; i < count; i++) b.se()
  }
  b.ue()
  b.u(1)
  const wMbs = b.ue() + 1
  const hUnits = b.ue() + 1
  const frameMbsOnly = b.u(1)
  if (!frameMbsOnly) b.u(1)
  b.u(1)
  let width = wMbs * 16
  let height = (2 - frameMbsOnly) * hUnits * 16
  if (b.u(1)) {
    const left = b.ue()
    const right = b.ue()
    const top = b.ue()
    const bottom = b.ue()
    const cx = chroma === 0 || chroma === 3 ? 1 : 2
    const cy = (2 - frameMbsOnly) * (chroma === 1 ? 2 : 1)
    width -= (left + right) * cx
    height -= (top + bottom) * cy
  }
  return [width, height]
}
