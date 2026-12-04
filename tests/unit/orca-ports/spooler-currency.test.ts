// SPDX-License-Identifier: GPL-3.0-only
// Parity with bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/stats.py
import { describe, expect, it } from 'vitest'
import {
  spoolman_currency,
  stats_currency,
  type SpoolmanCurrencyCache,
} from '../../../packages/shared/src/orca-spooler/spooler-currency.ts'

const URL_A = 'http://spoolman.test'
const URL_B = 'http://other.test'

/** In-process transport: each entry answers one read; an Error rejects it. */
function fake(...answers: unknown[]) {
  const reads: string[] = []
  const clock = { now: 1000 }
  return {
    reads,
    clock,
    deps: {
      monotonicSeconds: () => clock.now,
      readCurrencySetting: async (url: string) => {
        reads.push(url)
        if (answers.length === 0) throw new Error('unexpected read')
        const answer = answers.shift()
        if (answer instanceof Error) throw answer
        return answer
      },
    },
  }
}

const lookup = async (body: unknown) =>
  (await spoolman_currency(URL_A, null, fake(body).deps)).currency

describe('spoolman_currency', () => {
  it.each([
    ['GBP', 'GBP'],
    ['usd', 'USD'],
    ['Brl', 'BRL'],
    ['"chf"', 'CHF'],
    ['"nok" \n', 'NOK'],
    ['" sek "', 'SEK'],
    ['  pln\t', 'PLN'],
    ['\u0085jpy\u001c', 'JPY'],
    ['"\\u0063ad"', 'CAD'],
    // Not checked against a list of real currencies, as in the source.
    ['zzz', 'ZZZ'],
    // A reported EUR is not the fallback EUR.
    ['EUR', 'EUR'],
    ['"EUR"', 'EUR'],
  ])('reports %j as %s', async (value, code) => {
    expect(await lookup({ value })).toEqual({ code, provenance: 'reported' })
  })

  it.each([
    ['an absent value', {}, 'setting-missing'],
    ['a null value', { value: null }, 'setting-missing'],
    ['a quoted JSON null-like string', { value: '"null"' }, 'invalid-value'],
    ['an empty value', { value: '' }, 'invalid-value'],
    ['two letters', { value: 'GB' }, 'invalid-value'],
    ['four letters', { value: 'EURO' }, 'invalid-value'],
    ['a symbol', { value: '€' }, 'invalid-value'],
    ['a digit', { value: 'US1' }, 'invalid-value'],
    ['inner space', { value: 'E R' }, 'invalid-value'],
    ['non-ASCII letters', { value: 'ÉUR' }, 'invalid-value'],
    ['a byte order mark', { value: '﻿GBP' }, 'invalid-value'],
    ['space before JSON text', { value: ' "GBP"' }, 'invalid-value'],
    ['doubly encoded text', { value: '"\\"GBP\\""' }, 'invalid-value'],
    ['a number', { value: 978 }, 'invalid-value'],
    ['an array', { value: ['GBP'] }, 'invalid-value'],
    ['broken JSON text', { value: '"GBP' }, 'lookup-failed'],
    ['text after JSON', { value: '"GBP"x' }, 'lookup-failed'],
    ['a null body', null, 'lookup-failed'],
    ['a string body', 'GBP', 'lookup-failed'],
    ['an array body', [{ value: 'GBP' }], 'lookup-failed'],
    ['a rejected read', new Error('offline'), 'lookup-failed'],
  ])('marks the EUR fallback for %s', async (_name, body, reason) => {
    expect(await lookup(body)).toEqual({
      code: 'EUR',
      provenance: 'fallback',
      reason,
    })
  })

  it('falls back when the adapter throws synchronously', async () => {
    const result = await spoolman_currency(URL_A, null, {
      monotonicSeconds: () => 0,
      readCurrencySetting: () => {
        throw new Error('bad address')
      },
    })
    expect(result.currency).toEqual({
      code: 'EUR',
      provenance: 'fallback',
      reason: 'lookup-failed',
    })
  })

  it('reuses a result for less than 600 seconds, then reads again', async () => {
    const io = fake({ value: 'GBP' }, { value: 'USD' })
    const first = await spoolman_currency(URL_A, null, io.deps)
    expect(first.cached).toBe(false)

    io.clock.now = 1599.999
    const hit = await spoolman_currency(URL_A, first.cache, io.deps)
    expect(hit).toEqual({
      currency: { code: 'GBP', provenance: 'reported' },
      cached: true,
      cache: first.cache,
    })
    expect(io.reads).toEqual([URL_A])

    io.clock.now = 1600
    const expired = await spoolman_currency(URL_A, hit.cache, io.deps)
    expect(expired.currency.code).toBe('USD')
    expect(expired.cached).toBe(false)
    expect(expired.cache?.time).toBe(1600)
    expect(io.reads).toEqual([URL_A, URL_A])
  })

  it('caches a failed lookup as a fallback, without retrying', async () => {
    const io = fake(new Error('offline'), { value: 'GBP' })
    const first = await spoolman_currency(URL_A, null, io.deps)
    const hit = await spoolman_currency(URL_A, first.cache, io.deps)
    expect(hit.currency).toEqual({
      code: 'EUR',
      provenance: 'fallback',
      reason: 'lookup-failed',
    })
    expect(hit.cached).toBe(true)
    expect(io.reads).toEqual([URL_A])
  })

  it('does not use the cache of another URL', async () => {
    const io = fake({ value: 'GBP' }, { value: 'USD' })
    const first = await spoolman_currency(URL_A, null, io.deps)
    const other = await spoolman_currency(URL_B, first.cache, io.deps)
    expect(other.currency.code).toBe('USD')
    expect(other.cache?.url).toBe(URL_B)
    expect(first.cache?.url).toBe(URL_A)
    expect(io.reads).toEqual([URL_A, URL_B])
  })

  it('starts the cache age when the lookup finishes', async () => {
    const clock = { now: 10 }
    const result = await spoolman_currency(URL_A, null, {
      monotonicSeconds: () => clock.now,
      readCurrencySetting: async () => {
        clock.now = 15
        return { value: 'GBP' }
      },
    })
    expect(result.cache?.time).toBe(15)
  })
})

describe('stats_currency', () => {
  const cache: SpoolmanCurrencyCache = {
    url: URL_A,
    time: 1000,
    currency: { code: 'CHF', provenance: 'reported' },
  }

  it.each([
    ['gbp', 'GBP'],
    ['eur', 'EUR'],
    ['usd', 'USD'],
  ])('uses the chosen %s without reading Spoolman', async (cur, code) => {
    const io = fake()
    const result = await stats_currency(
      { stats: { cur }, spoolman_url: URL_A },
      cache,
      io.deps,
    )
    expect(result).toEqual({
      currency: { code, provenance: 'configured' },
      cached: false,
      cache,
    })
    expect(io.reads).toEqual([])
  })

  it.each([
    ['no stats', undefined],
    ['null stats', null],
    ['text stats', 'gbp'],
    ['array stats', ['gbp']],
    ['no choice', {}],
    ['the spoolman choice', { cur: 'spoolman' }],
    ['an upper case choice', { cur: 'GBP' }],
    ['an unlisted choice', { cur: 'brl' }],
    ['a padded choice', { cur: ' usd' }],
  ])('asks Spoolman for %s', async (_name, stats) => {
    const io = fake({ value: 'SEK' })
    const result = await stats_currency(
      { stats, spoolman_url: URL_A },
      null,
      io.deps,
    )
    expect(result.currency).toEqual({ code: 'SEK', provenance: 'reported' })
    expect(io.reads).toEqual([URL_A])
  })

  it.each([undefined, null, '', '   ', '/', ' /// '])(
    'marks EUR as unknown for the address %j',
    async (spoolman_url) => {
      const io = fake()
      const result = await stats_currency({ spoolman_url }, cache, io.deps)
      expect(result).toEqual({
        currency: { code: 'EUR', provenance: 'fallback', reason: 'no-url' },
        cached: false,
        cache,
      })
      expect(io.reads).toEqual([])
    },
  )

  it.each([
    [' http://spoolman.test/// ', 'http://spoolman.test'],
    ['\u0085http://spoolman.test/\n', 'http://spoolman.test'],
    ['http://spoolman.test/base/', 'http://spoolman.test/base'],
    // Spaces are stripped before slashes, once, as in the source.
    ['http://spoolman.test /', 'http://spoolman.test '],
  ])('cleans the address %j', async (spoolman_url, url) => {
    const io = fake({ value: 'GBP' })
    const result = await stats_currency({ spoolman_url }, null, io.deps)
    expect(io.reads).toEqual([url])
    expect(result.cache?.url).toBe(url)
  })

  it('hits the cache with an equivalent address', async () => {
    const io = fake()
    const result = await stats_currency(
      { spoolman_url: `${URL_A}/` },
      cache,
      io.deps,
    )
    expect(result.currency).toEqual({ code: 'CHF', provenance: 'reported' })
    expect(result.cached).toBe(true)
  })

  it('keeps the fallback origin of a Spoolman lookup', async () => {
    const result = await stats_currency(
      { spoolman_url: URL_A },
      null,
      fake({}).deps,
    )
    expect(result.currency).toEqual({
      code: 'EUR',
      provenance: 'fallback',
      reason: 'setting-missing',
    })
  })
})
