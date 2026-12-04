// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { describe, expect, it } from 'vitest'
import {
  decideCalculatorRedirect,
  type CalculatorRedirectSnapshot,
} from '../../../packages/shared/src/orca-calculator/calculator-redirect-policy'

const request = { url: 'https://example.test/start', method: 'GET' }
const snapshot = (
  overrides: Partial<CalculatorRedirectSnapshot>,
): CalculatorRedirectSnapshot => ({
  request,
  status: 302,
  visited: [],
  ...overrides,
})

describe('calculator redirect decisions', () => {
  it('follows same-origin relative redirects and retains HEAD', () => {
    expect(decideCalculatorRedirect(snapshot({ location: '/next' }))).toEqual({
      kind: 'follow',
      location: 'location',
      method: 'GET',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 1,
    })
    expect(
      decideCalculatorRedirect(
        snapshot({
          request: { ...request, method: 'HEAD' },
          status: 308,
          uri: 'https://EXAMPLE.test:443/next',
        }),
      ),
    ).toEqual({
      kind: 'follow',
      location: 'uri',
      method: 'HEAD',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 1,
    })
  })
  it('converts POST only for 301, 302 and 303', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({
          request: { ...request, method: 'POST' },
          status: 303,
          location: '/next',
        }),
      ),
    ).toEqual({
      kind: 'follow',
      location: 'location',
      method: 'GET',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 1,
    })
    expect(
      decideCalculatorRedirect(
        snapshot({
          request: { ...request, method: 'POST' },
          status: 307,
          location: '/next',
        }),
      ),
    ).toEqual({
      kind: 'refuse',
      reason: 'unsupported-method',
      response: 'unchanged',
    })
  })
  it('refuses cross-origin before method checks and closes the response', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({
          request: { ...request, method: 'DELETE' },
          location: 'http://example.test/next',
        }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'redirected', response: 'close' })
    expect(
      decideCalculatorRedirect(snapshot({ location: '//other.test/next' })),
    ).toEqual({ kind: 'refuse', reason: 'redirected', response: 'close' })
    expect(
      decideCalculatorRedirect(snapshot({ location: 'file:///private' })),
    ).toEqual({ kind: 'refuse', reason: 'redirected', response: 'close' })
  })
  it('uses the subclass truthy check before urllib header presence order', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({ location: '', uri: 'https://other.test/' }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'redirected', response: 'close' })
    expect(
      decideCalculatorRedirect(snapshot({ location: '', uri: '/next' })),
    ).toEqual({
      kind: 'follow',
      location: 'location',
      method: 'GET',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 1,
    })
    expect(decideCalculatorRedirect(snapshot({}))).toEqual({
      kind: 'refuse',
      reason: 'missing-location',
      response: 'unchanged',
    })
  })
  it('counts normalized target visits and enforces limits', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({
          location: '/next',
          visited: [{ url: 'https://example.test/next', count: 3 }],
        }),
      ),
    ).toEqual({
      kind: 'follow',
      location: 'location',
      method: 'GET',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 4,
    })
    expect(
      decideCalculatorRedirect(
        snapshot({
          location: '/next',
          visited: [{ url: 'https://example.test/next', count: 4 }],
        }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'limit', response: 'unchanged' })
    expect(
      decideCalculatorRedirect(
        snapshot({
          location: '/next',
          visited: Array.from({ length: 10 }, (_, i) => ({
            url: `https://example.test/${i}`,
            count: 1,
          })),
        }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'limit', response: 'unchanged' })
  })
  it('retains urllib history identity for host spelling and explicit ports', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({
          location: 'https://EXAMPLE.test:443/next',
          visited: [{ url: 'https://example.test/next', count: 4 }],
        }),
      ),
    ).toEqual({
      kind: 'follow',
      location: 'location',
      method: 'GET',
      stripContentHeaders: true,
      response: 'drain-and-close',
      nextVisitCount: 1,
    })
    expect(
      decideCalculatorRedirect(
        snapshot({
          location: 'https://EXAMPLE.test:443/next',
          visited: [{ url: 'https://EXAMPLE.test:443/next', count: 4 }],
        }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'limit', response: 'unchanged' })
  })
  it('refuses malformed or sensitive URLs without echoing them', () => {
    expect(
      decideCalculatorRedirect(
        snapshot({ location: 'https://user:password@example.test/' }),
      ),
    ).toEqual({ kind: 'refuse', reason: 'invalid-url', response: 'unchanged' })
    expect(decideCalculatorRedirect(snapshot({ location: '/%zz' }))).toEqual({
      kind: 'refuse',
      reason: 'invalid-url',
      response: 'unchanged',
    })
    expect(
      decideCalculatorRedirect(snapshot({ location: `/${'x'.repeat(4096)}` })),
    ).toEqual({ kind: 'refuse', reason: 'invalid-url', response: 'unchanged' })
    expect(
      decideCalculatorRedirect(snapshot({ status: 304, location: '/next' })),
    ).toEqual({
      kind: 'refuse',
      reason: 'unsupported-status',
      response: 'unchanged',
    })
  })
})
