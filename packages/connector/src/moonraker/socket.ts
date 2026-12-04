import { moonrakerAuthHeaders } from '../config/moonraker.ts'
import type { MoonrakerLimits } from '../config/moonraker.ts'

// Set before module evaluation. Do not statically import ws or enable addons.
process.env.WS_NO_BUFFER_UTIL = '1'
process.env.WS_NO_UTF_8_VALIDATE = '1'
const { default: WebSocket } = await import('ws')

// The ws receiver enforces payload/fragment/chunk bounds before message dispatch.
// Compression, redirects and optional native addons are disabled.
export function createMoonrakerSocket(
  origin: string,
  limits: MoonrakerLimits,
  extra: { allowSynchronousEvents?: boolean; authenticatedUrl?: string } = {},
) {
  const { authenticatedUrl, ...options } = extra
  const url = authenticatedUrl
    ? new URL(authenticatedUrl)
    : new URL('/websocket', origin)
  // http(s) endpoints map to ws(s). An endpoint that already speaks ws(s)
  // keeps its scheme, so a secure socket is never downgraded to clear text.
  url.protocol =
    url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:'
  // Every option below is Connector policy: caller options cannot widen the
  // payload, fragment, chunk or handshake bounds, nor the credential header.
  return new WebSocket(url, {
    ...options,
    maxPayload: limits.maxMessageBytes,
    maxFragments: 128,
    maxBufferedChunks: 128,
    headers: moonrakerAuthHeaders(origin, limits),
    perMessageDeflate: false,
    followRedirects: false,
    handshakeTimeout: limits.connectTimeoutMs,
    skipUTF8Validation: false,
  })
}
