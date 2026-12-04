// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

/** A snapshot of the response and redirect history; this function performs no I/O. */
export type CalculatorRedirectSnapshot = {
  request: { url: string; method: string }
  status: number
  location?: string | null
  uri?: string | null
  visited: readonly { url: string; count: number }[]
}

export type CalculatorRedirectDecision =
  | {
      kind: 'follow'
      location: 'location' | 'uri'
      method: 'GET' | 'HEAD'
      stripContentHeaders: true
      response: 'drain-and-close'
      nextVisitCount: number
    }
  | {
      kind: 'refuse'
      reason:
        | 'missing-location'
        | 'unsupported-status'
        | 'unsupported-method'
        | 'redirected'
        | 'invalid-url'
        | 'limit'
      response: 'close' | 'unchanged'
    }

const URL_LIMIT = 4096
const MAX_REDIRECTIONS = 10
const MAX_REPEATS = 4

function parseUrl(value: string, base?: URL): URL | null {
  // Avoid WHATWG repairs whose meaning differs from urllib, and bound work.
  if (
    value.length > URL_LIMIT ||
    /[^\x20-\x7e]|[\\]/.test(value) ||
    /%(?![\da-fA-F]{2})/.test(value)
  )
    return null
  try {
    const url = base ? new URL(value, base) : new URL(value)
    if (url.username || url.password || url.href.length > URL_LIMIT) return null
    if (
      !base &&
      ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname)
    )
      return null
    return url
  } catch {
    return null
  }
}

// urllib's loop dictionary uses the resolved URL text, not a canonical origin.
// Preserve the authority's spelling while using URL to resolve the path.
function redirectIdentity(
  baseText: string,
  location: string,
  target: URL,
): string | null {
  const baseAuthority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]+)/i.exec(baseText)?.[1]
  const locationAuthority = /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/?#]+)/i.exec(
    location,
  )?.[1]
  const authority = locationAuthority ?? baseAuthority
  if (!authority) return null
  // WHATWG removes encoded dot segments and absolute dot segments that urllib
  // preserves. Refuse these ambiguous inputs instead of changing loop identity.
  if (/%2e/i.test(location) || /%2e/i.test(baseText)) return null
  if (
    locationAuthority &&
    /(?:^|\/)\.{1,2}(?:\/|[?#]|$)/.test(location.split('://').at(-1) ?? '')
  )
    return null
  if (/^[a-z][a-z\d+.-]*:(?!\/\/)/i.test(location)) return null
  return `${target.protocol}//${authority}${target.pathname}${target.search}${target.hash}`
}

/**
 * Decide one upstream redirect using only supplied records. Returned effects omit
 * URLs and headers so a decision can be logged without exposing private data.
 * A follow refers to the selected input field; it grants no network authority.
 */
export function decideCalculatorRedirect(
  snapshot: CalculatorRedirectSnapshot,
): CalculatorRedirectDecision {
  const refuse = (
    reason: Extract<CalculatorRedirectDecision, { kind: 'refuse' }>['reason'],
    response: 'close' | 'unchanged' = 'unchanged',
  ): CalculatorRedirectDecision => ({ kind: 'refuse', reason, response })
  if (![301, 302, 303, 307, 308].includes(snapshot.status))
    return refuse('unsupported-status')
  const base = parseUrl(snapshot.request.url)
  if (!base) return refuse('invalid-url')
  // The subclass checks location OR uri before urllib chooses the first present header.
  const preliminary = snapshot.location || snapshot.uri
  if (preliminary != null) {
    const preliminaryTarget = parseUrl(preliminary, base)
    if (!preliminaryTarget) return refuse('invalid-url')
    if (preliminaryTarget.origin !== base.origin)
      return refuse('redirected', 'close')
  }
  const field =
    snapshot.location != null ? 'location' : snapshot.uri != null ? 'uri' : null
  if (field === null) return refuse('missing-location')
  const location = snapshot[field] ?? ''
  const target = parseUrl(location, base)
  if (!target) return refuse('invalid-url')
  if (target.origin !== base.origin) return refuse('redirected')
  const method = snapshot.request.method
  if (!(
    method === 'GET' ||
    method === 'HEAD' ||
    (method === 'POST' && [301, 302, 303].includes(snapshot.status))
  ))
    return refuse('unsupported-method')
  if (snapshot.visited.length > MAX_REDIRECTIONS) return refuse('limit')
  const identity = redirectIdentity(snapshot.request.url, location, target)
  if (identity === null) return refuse('invalid-url')
  let count = 0
  const seen = new Set<string>()
  for (const entry of snapshot.visited) {
    const url = parseUrl(entry.url)
    if (
      !url ||
      !Number.isSafeInteger(entry.count) ||
      entry.count < 1 ||
      seen.has(entry.url)
    )
      return refuse('invalid-url')
    seen.add(entry.url)
    if (entry.url === identity) count = entry.count
  }
  if (count >= MAX_REPEATS || snapshot.visited.length >= MAX_REDIRECTIONS)
    return refuse('limit')
  return {
    kind: 'follow',
    location: field,
    method: method === 'HEAD' ? 'HEAD' : 'GET',
    stripContentHeaders: true,
    response: 'drain-and-close',
    nextVisitCount: count + 1,
  }
}
