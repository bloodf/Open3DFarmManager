// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570, src/kobracontrol/mqtt.py

export const MAX_LENGTH = 268435455
export const MAX_PACKET = 4 * 1024 * 1024

export class MqttError extends Error {}

export function encodeLength(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > MAX_LENGTH)
    throw new RangeError('remaining length out of range')
  const out: number[] = []
  do {
    const digit = n % 128
    n = Math.floor(n / 128)
    out.push(digit | (n ? 0x80 : 0))
  } while (n)
  return Uint8Array.from(out)
}

export function decodeLength(
  buf: ArrayLike<number>,
  start: number,
): [number, number] | null {
  let value = 0
  let mult = 1
  for (let i = 0; i < 4; i++) {
    if (start + i >= buf.length) return null
    const b = buf[start + i]!
    value += (b & 0x7f) * mult
    if (!(b & 0x80)) return [value, start + i + 1]
    mult *= 128
  }
  throw new MqttError('protocol error: malformed remaining length')
}

export type MqttPacket = [type: number, flags: number, body: Uint8Array]

// Mutates buf like the upstream bytearray, leaving any incomplete packet in place.
export function splitPackets(buf: number[]): MqttPacket[] {
  const out: MqttPacket[] = []
  while (buf.length >= 2) {
    const decoded = decodeLength(buf, 1)
    if (decoded === null) break
    const [n, start] = decoded
    if (n > MAX_PACKET)
      throw new MqttError(`protocol error: packet too large (${n} bytes)`)
    if (buf.length < start + n) break
    out.push([
      buf[0]! >> 4,
      buf[0]! & 0x0f,
      Uint8Array.from(buf.slice(start, start + n)),
    ])
    buf.splice(0, start + n)
  }
  return out
}

export function parsePublish(
  flags: number,
  body: Uint8Array,
): [string, Uint8Array] {
  const n = body.length >= 2 ? body[0]! * 256 + body[1]! : (body[0] ?? 0)
  const start = 2 + n + ((flags >> 1) & 3 ? 2 : 0)
  return [
    new TextDecoder('utf-8', { ignoreBOM: true }).decode(body.slice(2, 2 + n)),
    body.slice(start),
  ]
}
