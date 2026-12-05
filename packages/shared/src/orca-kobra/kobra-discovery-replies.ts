// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export function searchPacket(target: string): Uint8Array {
  if (/[^\x00-\x7f]/.test(target)) throw new TypeError('target must be ASCII')
  return new TextEncoder().encode(
    'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\n' +
      `ST: ${target}\r\n\r\n`,
  )
}

// Matches Python 3.14 ipaddress.IPv4Address.is_private, excluding unspecified.
export function lanAddress(ip: string): boolean {
  const parts = ip.split('.')
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)
  )
    return false
  const [a, b, c, d] = parts.map(Number)
  if (a === 0 && b === 0 && c === 0 && d === 0) return false
  if (a === 192 && b === 0 && c === 0 && (d === 9 || d === 10)) return false
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) ||
    (a !== undefined && a >= 240)
  )
}

export function headers(reply: Uint8Array): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  const lines = new TextDecoder()
    .decode(reply)
    .split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u)
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const name = line.slice(0, colon).trim().toUpperCase()
    if (name && !Object.hasOwn(out, name))
      out[name] = Array.from(line.slice(colon + 1).trim())
        .slice(0, 200)
        .join('')
  }
  return out
}

export function isPrinterReply(reply: Uint8Array): boolean {
  if (reply.length === 0) return true
  const text = new TextDecoder('utf-8', { ignoreBOM: true })
    .decode(reply)
    .toLowerCase()
  return text.includes('ac:3dprinter') || text.includes(':18910/')
}
