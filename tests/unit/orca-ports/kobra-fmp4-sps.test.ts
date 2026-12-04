// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol src/kobracontrol/fmp4.py at 94c76fd64d3600c7a43801a0540c799c0d6f9570.

import { describe, expect, it } from 'vitest'
import {
  Bits,
  SpsError,
  spsSize,
} from '../../../packages/shared/src/orca-kobra/kobra-fmp4-sps'

describe('Kobra SPS bit reader', () => {
  it('reads across bytes and pads past the input', () => {
    const bits = new Bits(Uint8Array.of(0xb3, 0x40))
    expect([bits.u(3), bits.u(7), bits.u(8)]).toEqual([5, 77, 0])
  })
  it('accepts zero and 32-bit reads and rejects invalid bit counts', () => {
    const bits = new Bits(Uint8Array.of(0xff, 0xff, 0xff, 0xff))
    expect(bits.u(0)).toBe(0)
    expect(bits.u(32)).toBe(4294967295)
    expect(() => bits.u(-1)).toThrow('bad bit count')
    expect(() => bits.u(1.5)).toThrow('bad bit count')
  })
  it('decodes unsigned and signed Exp-Golomb values', () => {
    const bits = new Bits(Uint8Array.of(0xa6, 0x42, 0x80))
    expect([bits.ue(), bits.ue(), bits.ue(), bits.se(), bits.se()]).toEqual([
      0, 1, 2, 2, -2,
    ])
  })
  it('handles the maximum Exp-Golomb prefix and signed zero', () => {
    expect(new Bits(Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 0])).ue()).toBe(
      2147483647,
    )
    expect(new Bits(Uint8Array.of(0x80)).se()).toBe(0)
    expect(() => new Bits(Uint8Array.from([0, 0, 0, 0, 0x80])).ue()).toThrow(
      'bad SPS',
    )
  })
  it('rejects unterminated codes and out of bounds reads', () => {
    expect(() => new Bits(new Uint8Array()).ue()).toThrow('bad SPS')
    expect(() => new Bits(new Uint8Array()).u(33)).toThrow('bad bit count')
    expect(() => new Bits(new Uint8Array(1024 * 1024 + 1))).toThrow(SpsError)
  })
})

describe('Kobra SPS dimensions', () => {
  it('reads common baseline and high profile fixtures', () => {
    expect(
      spsSize(
        Uint8Array.from([
          0x67, 0x42, 0xc0, 0x1e, 0xda, 0x02, 0x80, 0xb7, 0xfe, 0x5c, 0x05,
          0x05, 0x05, 0x02,
        ]),
      ),
    ).toEqual([640, 352])
    expect(
      spsSize(
        Uint8Array.from([
          0x67, 0x64, 0x00, 0x1f, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5,
          0xc0, 0x44, 0x00, 0x00, 0x03, 0x00, 0x04,
        ]),
      ),
    ).toEqual([1920, 1080])
  })
  it('matches scaling lists, POC cycles, interlacing, crop units and emulation prevention', () => {
    expect(
      spsSize(
        Uint8Array.from(
          Buffer.from('6764000091bffff0014da70280f1a642c0', 'hex'),
        ),
      ),
    ).toEqual([637, 946])
    expect(
      spsSize(
        Uint8Array.from(
          Buffer.from('676400000391bffff0014da70280f1a642c0', 'hex'),
        ),
      ),
    ).toEqual([637, 946])
    expect(
      spsSize(Uint8Array.from(Buffer.from('67640000acf0280f74c858', 'hex'))),
    ).toEqual([634, 466])
    expect(
      spsSize(Uint8Array.from(Buffer.from('67420000d369c0a03c6990b0', 'hex'))),
    ).toEqual([634, 932])
  })
  it('accepts 4096 POC entries and refuses 4097', () => {
    const allowed = Uint8Array.from([
      ...Buffer.from('67420000d3000800ff', 'hex'),
      ...new Uint8Array(511).fill(0xff),
      ...Buffer.from('c0a03d80', 'hex'),
    ])
    const refused = Uint8Array.from([
      ...Buffer.from('67420000d30008017f', 'hex'),
      ...new Uint8Array(511).fill(0xff),
      ...Buffer.from('e0501ec0', 'hex'),
    ])
    expect(spsSize(allowed)).toEqual([640, 480])
    expect(() => spsSize(refused)).toThrow('SPS POC cycle too large')
  })
  it('preserves upstream zero-padding for a late-truncated SPS', () => {
    expect(
      spsSize(Uint8Array.from(Buffer.from('6742c01eda0280b7fe', 'hex'))),
    ).toEqual([640, 352])
  })
  it('rejects truncated and oversized inputs', () => {
    expect(() => spsSize(new Uint8Array())).toThrow('bad SPS')
    expect(() => spsSize(new Uint8Array(1024 * 1024 + 1))).toThrow(
      'SPS too large',
    )
  })
})
