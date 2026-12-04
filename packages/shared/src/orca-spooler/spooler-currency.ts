// SPDX-License-Identifier: GPL-3.0-only
// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/stats.py
// Licence and notice: third_party/orca-ports/spooler-currency/. This file stays
// under GPL-3.0-only; it is combined with the AGPL-3.0-or-later project under
// section 13 of both licences.
//
// Modifications, 2026-12-04:
// - TypeScript port of spoolman_currency and stats_currency, with private
//   adaptations of parse_stats (plugin/spooler/core.py) and clean_url
//   (plugin/spooler/sources.py) from the same revision.
// - Plugin globals became explicit settings and cache arguments. The new cache
//   is returned to the caller; null replaces the source's empty initial cache.
// - Spoolman I/O and the monotonic clock are injected. Nothing is logged.
// - Results say whether the code was configured, reported by Spoolman or is the
//   source's EUR fallback, and why. The cache keeps that origin.

/** core.CACHE_SECS * 5, in seconds. */
const CACHE_SECONDS = 600

export type SpoolmanCurrency =
  | { readonly code: string; readonly provenance: 'reported' }
  | {
      /** Spoolman's default, for reference only: the real currency is unknown. */
      readonly code: 'EUR'
      readonly provenance: 'fallback'
      readonly reason: 'lookup-failed' | 'setting-missing' | 'invalid-value'
    }

export type StatsCurrency =
  | SpoolmanCurrency
  | { readonly code: 'GBP' | 'EUR' | 'USD'; readonly provenance: 'configured' }
  | {
      readonly code: 'EUR'
      readonly provenance: 'fallback'
      readonly reason: 'no-url'
    }

export interface SpoolmanCurrencyCache {
  readonly url: string
  /** Monotonic seconds, read after the lookup finished. */
  readonly time: number
  readonly currency: SpoolmanCurrency
}

export interface SpoolmanCurrencyDeps {
  /**
   * One read of `<url>/api/v1/setting/currency`, resolving to the decoded JSON
   * body and rejecting on failure. The adapter owns the scheme check (http and
   * https only), credentials and the timeout.
   */
  readonly readCurrencySetting: (url: string) => Promise<unknown>
  readonly monotonicSeconds: () => number
}

export interface StatsCurrencySettings {
  /** The saved `stats` value, unchecked. */
  readonly stats?: unknown
  readonly spoolman_url?: string | null | undefined
}

export interface CurrencyResolution<Currency extends StatsCurrency> {
  readonly currency: Currency
  /** True when `currency` came from the cache and Spoolman was not read. */
  readonly cached: boolean
  /** The cache to pass to the next call. */
  readonly cache: SpoolmanCurrencyCache | null
}

// The characters Python's str.strip() removes. String.prototype.trim differs:
// it also removes U+FEFF and keeps U+001C-U+001F and U+0085.
const PYTHON_SPACE =
  '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
const LEADING_SPACE = new RegExp(`^${PYTHON_SPACE}+`)
const ONE_SPACE = new RegExp(`^${PYTHON_SPACE}$`)

function strip(text: string): string {
  const rest = text.replace(LEADING_SPACE, '')
  let end = rest.length
  while (end > 0 && ONE_SPACE.test(rest.charAt(end - 1))) end -= 1
  return rest.slice(0, end)
}

function cleanUrl(url: string | null | undefined): string {
  const text = strip(url ?? '')
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end -= 1
  return text.slice(0, end)
}

function selectedCurrency(stats: unknown): 'spoolman' | 'gbp' | 'eur' | 'usd' {
  const cur =
    typeof stats === 'object' && stats !== null && !Array.isArray(stats)
      ? (stats as { cur?: unknown }).cur
      : undefined
  return cur === 'gbp' || cur === 'eur' || cur === 'usd' ? cur : 'spoolman'
}

function unknownCurrency(
  reason: 'lookup-failed' | 'setting-missing' | 'invalid-value',
): SpoolmanCurrency {
  return { code: 'EUR', provenance: 'fallback', reason }
}

async function readCurrency(
  url: string,
  read: SpoolmanCurrencyDeps['readCurrencySetting'],
): Promise<SpoolmanCurrency> {
  try {
    const body = await read(url)
    if (typeof body !== 'object' || body === null || Array.isArray(body))
      return unknownCurrency('lookup-failed')
    let value = (body as { value?: unknown }).value
    // Spoolman stores setting values as JSON text.
    if (typeof value === 'string' && value.startsWith('"'))
      value = JSON.parse(value) as unknown
    if (value === undefined || value === null)
      return unknownCurrency('setting-missing')
    if (typeof value === 'string') {
      const code = strip(value)
      if (/^[A-Za-z]{3}$/.test(code))
        return { code: code.toUpperCase(), provenance: 'reported' }
    }
    return unknownCurrency('invalid-value')
  } catch {
    return unknownCurrency('lookup-failed')
  }
}

/**
 * Spoolman's own currency setting. Every outcome, the fallback included, is
 * cached for the same URL for less than 600 seconds. It never rejects because
 * of the lookup.
 */
export async function spoolman_currency(
  url: string,
  cache: SpoolmanCurrencyCache | null,
  deps: SpoolmanCurrencyDeps,
): Promise<CurrencyResolution<SpoolmanCurrency>> {
  if (
    cache !== null &&
    cache.url === url &&
    deps.monotonicSeconds() - cache.time < CACHE_SECONDS
  )
    return { currency: cache.currency, cached: true, cache }
  const currency = await readCurrency(url, deps.readCurrencySetting)
  return {
    currency,
    cached: false,
    cache: { url, time: deps.monotonicSeconds(), currency },
  }
}

/**
 * The currency of the stock statistics: the one chosen in the settings, or else
 * Spoolman's. A missing or unrecognized choice means Spoolman's.
 */
export async function stats_currency(
  settings: StatsCurrencySettings,
  cache: SpoolmanCurrencyCache | null,
  deps: SpoolmanCurrencyDeps,
): Promise<CurrencyResolution<StatsCurrency>> {
  const choice = selectedCurrency(settings.stats)
  if (choice !== 'spoolman') {
    const code =
      choice === 'gbp' ? 'GBP' : choice === 'usd' ? 'USD' : ('EUR' as const)
    return {
      currency: { code, provenance: 'configured' },
      cached: false,
      cache,
    }
  }
  const url = cleanUrl(settings.spoolman_url)
  if (url === '')
    return {
      currency: { code: 'EUR', provenance: 'fallback', reason: 'no-url' },
      cached: false,
      cache,
    }
  return spoolman_currency(url, cache, deps)
}
