// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc, core.py

const MAX_URL_LENGTH = 2048
const MAX_RESOLVED_ADDRESSES = 32
export type BaseUrlError =
  | 'empty'
  | 'invalid'
  | 'scheme'
  | 'credentials'
  | 'host'
  | 'port'
  | 'unsafe_host'
export type BaseUrlResult =
  { kind: 'ok'; url: string } | { kind: 'error'; code: BaseUrlError }

/** Normalize source text only. This does not authorize or perform a network request. */
export function normalizeBaseUrl(input: unknown): BaseUrlResult {
  let text = typeof input === 'string' ? input.trim() : ''
  if (!text) return { kind: 'error', code: 'empty' }
  if (text.length > MAX_URL_LENGTH || /[\s\x00-\x1f\x7f\\]/u.test(text))
    return { kind: 'error', code: 'invalid' }
  if (!text.includes('://')) text = `http://${text}`
  const match = /^([^:]+):\/\/([^/?#]*)([^?#]*)/u.exec(text)
  if (!match) return { kind: 'error', code: 'invalid' }
  const scheme = match[1]?.toLowerCase()
  const authority = match[2] ?? ''
  if (scheme !== 'http' && scheme !== 'https')
    return { kind: 'error', code: 'scheme' }
  if (authority.includes('@')) return { kind: 'error', code: 'credentials' }
  if (!authority) return { kind: 'error', code: 'host' }
  const hostPort = authority.startsWith('[')
    ? /^\[([^\]]+)\](?::(.*))?$/u.exec(authority)
    : /^([^:]*)(?::(.*))?$/u.exec(authority)
  if (!hostPort) return { kind: 'error', code: 'host' }
  const host = hostPort[1]
  const port = hostPort[2]
  if (!host) return { kind: 'error', code: 'host' }
  if (port && (!/^\d+$/u.test(port) || Number(port) > 65535))
    return { kind: 'error', code: 'port' }
  try {
    // URL also validates IPv6 and rejects malformed or ambiguous hostnames.
    const parsed = new URL(`${scheme}://${authority}`)
    if (isUnsafeLiteralOrLocalHost(parsed.hostname))
      return { kind: 'error', code: 'unsafe_host' }
    const path = (match[3] ?? '')
      .replace(/\/+$/u, '')
      .replace(/\/api\/v1$/iu, '')
      .replace(/\/+$/u, '')
    const normalizedPort = port ? `:${Number(port)}` : ''
    return {
      kind: 'ok',
      url: `${scheme}://${parsed.hostname}${normalizedPort}${path}`,
    }
  } catch {
    return { kind: 'error', code: 'host' }
  }
}

// Mirrors the public IPv4 exclusions in the server webhook delivery policy.
function isPublicIpv4(address: string): boolean {
  const octets = address.split('.')
  if (
    octets.length !== 4 ||
    octets.some(
      (part) => !/^(0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255,
    )
  )
    return false
  const [a, b, c] = octets.map(Number)
  if (a === undefined || b === undefined || c === undefined) return false
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
}

function isUnsafeLiteralOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, '')
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  )
    return true
  if (host.startsWith('[')) return true // Conservative until the caller can apply the server IPv6 policy.
  if (/^[\d.]+$/u.test(host)) return !isPublicIpv4(host)
  return false
}

/** Validate a bounded DNS snapshot. The transport must pin an approved address and recheck redirects. */
export function isSafeResolvedSourceAddresses(
  addresses: readonly string[],
): boolean {
  return (
    addresses.length > 0 &&
    addresses.length <= MAX_RESOLVED_ADDRESSES &&
    addresses.every((address) => address.length <= 15 && isPublicIpv4(address))
  )
}

/** Redirects are allowed only to the same scheme, hostname and effective port. */
export function isSameSourceOrigin(source: string, target: string): boolean {
  if (source.length > MAX_URL_LENGTH || target.length > MAX_URL_LENGTH)
    return false
  try {
    const from = new URL(source)
    const to = new URL(target, from)
    if (
      !['http:', 'https:'].includes(from.protocol) ||
      !['http:', 'https:'].includes(to.protocol)
    )
      return false
    if (from.username || from.password || to.username || to.password)
      return false
    if (
      isUnsafeLiteralOrLocalHost(from.hostname) ||
      isUnsafeLiteralOrLocalHost(to.hostname)
    )
      return false
    return (
      from.protocol === to.protocol &&
      from.hostname === to.hostname &&
      from.port === to.port
    )
  } catch {
    return false
  }
}

type SourceExceptionReason = 'permission' | 'timeout' | 'other'
export type SourceFetchFailure =
  | { kind: 'core'; code: 'redirected' | 'too_large' | 'timeout' | 'bad_json' }
  | { kind: 'http'; status: number }
  | { kind: 'url'; reason: SourceExceptionReason }
  | {
      kind:
        'permission' | 'timeout' | 'json' | 'unicode' | 'recursion' | 'other'
    }

/** Classify the supplied exception observation without exposing diagnostic text. */
export function mapSourceFetchError(failure: SourceFetchFailure): {
  code: string
  message: string
} {
  if (failure.kind === 'http') {
    const valid =
      Number.isInteger(failure.status) &&
      failure.status >= 100 &&
      failure.status <= 599
    return {
      code: valid ? `http_${failure.status}` : 'unreachable',
      message: valid
        ? 'O servidor recusou a solicitação.'
        : 'Não foi possível acessar o servidor.',
    }
  }
  const code =
    failure.kind === 'core'
      ? failure.code
      : failure.kind === 'permission' ||
          (failure.kind === 'url' && failure.reason === 'permission')
        ? 'denied'
        : failure.kind === 'timeout' ||
            (failure.kind === 'url' && failure.reason === 'timeout')
          ? 'timeout'
          : failure.kind === 'json' ||
              failure.kind === 'unicode' ||
              failure.kind === 'recursion'
            ? 'bad_json'
            : 'unreachable'
  switch (code) {
    case 'redirected':
      return { code, message: 'O servidor redirecionou para outra origem.' }
    case 'too_large':
      return { code, message: 'A resposta do servidor é grande demais.' }
    case 'denied':
      return { code, message: 'O acesso ao servidor foi negado.' }
    case 'timeout':
      return { code, message: 'O servidor demorou demais para responder.' }
    case 'bad_json':
      return { code, message: 'A resposta do servidor é inválida.' }
    case 'unreachable':
      return { code, message: 'Não foi possível acessar o servidor.' }
  }
}
