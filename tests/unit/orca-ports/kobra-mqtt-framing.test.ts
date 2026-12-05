// SPDX-License-Identifier: GPL-3.0-only
// Parity with bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  decodeLength,
  encodeLength,
  MqttError,
  parsePublish,
  splitPackets,
} from '../../../packages/shared/src/orca-kobra/kobra-mqtt-framing'

describe('Kobra MQTT framing', () => {
  it.each([
    [0, [0]],
    [127, [127]],
    [128, [128, 1]],
    [16383, [255, 127]],
    [16384, [128, 128, 1]],
    [2097151, [255, 255, 127]],
    [2097152, [128, 128, 128, 1]],
    [268435455, [255, 255, 255, 127]],
  ])('encodes and decodes %i', (value, bytes) => {
    expect([...encodeLength(value)]).toEqual(bytes)
    expect(decodeLength([42, ...bytes], 1)).toEqual([value, bytes.length + 1])
  })
  it('handles invalid and incomplete lengths', () => {
    expect(() => encodeLength(-1)).toThrow('remaining length out of range')
    expect(() => encodeLength(268435456)).toThrow(
      'remaining length out of range',
    )
    expect(() => encodeLength(1.5)).toThrow()
    expect(decodeLength([128, 128], 0)).toBeNull()
    expect(decodeLength([128, 0], 0)).toEqual([0, 2])
    expect(() => decodeLength([128, 128, 128, 128], 0)).toThrow(MqttError)
  })
  it('consumes complete packets and retains incomplete bytes', () => {
    const buffer = [0x31, 2, 5, 6, 0xd0, 0, 0x30, 3, 9]
    expect(splitPackets(buffer)).toEqual([
      [3, 1, Uint8Array.of(5, 6)],
      [13, 0, new Uint8Array()],
    ])
    expect(buffer).toEqual([0x30, 3, 9])
    buffer.push(10, 11)
    expect(splitPackets(buffer)).toEqual([[3, 0, Uint8Array.of(9, 10, 11)]])
    expect(buffer).toEqual([])
  })
  it('rejects oversized and malformed lengths before waiting for bodies', () => {
    expect(splitPackets([0x30, 0x80, 0x80, 0x80, 2])).toEqual([])
    expect(() => splitPackets([0x30, 0x81, 0x80, 0x80, 2])).toThrow(
      'packet too large (4194305 bytes)',
    )
    expect(() => splitPackets([0x30, 0x80, 0x80, 0x80, 0x80])).toThrow(
      'malformed remaining length',
    )
  })
  it('parses QoS and permissive truncated and invalid UTF-8 bodies', () => {
    expect(parsePublish(0, Uint8Array.of(0, 1, 97, 9))).toEqual([
      'a',
      Uint8Array.of(9),
    ])
    expect(parsePublish(2, Uint8Array.of(0, 1, 97, 0, 7, 9))).toEqual([
      'a',
      Uint8Array.of(9),
    ])
    expect(parsePublish(6, Uint8Array.of(0, 1, 255, 0, 7, 9))).toEqual([
      '�',
      Uint8Array.of(9),
    ])
    expect(parsePublish(0, Uint8Array.of(0, 4, 97))).toEqual([
      'a',
      new Uint8Array(),
    ])
    expect(parsePublish(0, Uint8Array.of(1))).toEqual(['', new Uint8Array()])
    expect(parsePublish(0, Uint8Array.of(0, 3, 0xef, 0xbb, 0xbf))).toEqual([
      '\ufeff',
      new Uint8Array(),
    ])
  })
})
