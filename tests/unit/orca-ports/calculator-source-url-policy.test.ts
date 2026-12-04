import { describe, expect, it } from 'vitest'
import {
  isSameSourceOrigin,
  isSafeResolvedSourceAddresses,
  mapSourceFetchError,
  normalizeBaseUrl,
} from '../../../packages/shared/src/orca-calculator/calculator-source-url-policy'

describe('calculator source URL policy', () => {
  it('normalizes a source URL and strips the API suffix, query and fragment', () => {
    expect(
      normalizeBaseUrl('  EXAMPLE.com:7912/prefix/API/v1/?q=1#part  '),
    ).toEqual({ kind: 'ok', url: 'http://example.com:7912/prefix' })
  })
  it('rejects malformed inputs and unsafe literal hosts', () => {
    expect(normalizeBaseUrl('')).toEqual({ kind: 'error', code: 'empty' })
    expect(normalizeBaseUrl('http://ex ample.com')).toEqual({
      kind: 'error',
      code: 'invalid',
    })
    expect(normalizeBaseUrl('ftp://example.com')).toEqual({
      kind: 'error',
      code: 'scheme',
    })
    expect(normalizeBaseUrl('http://user@example.com')).toEqual({
      kind: 'error',
      code: 'credentials',
    })
    expect(normalizeBaseUrl('http:///path')).toEqual({
      kind: 'error',
      code: 'host',
    })
    expect(normalizeBaseUrl('http://example.com:65536')).toEqual({
      kind: 'error',
      code: 'port',
    })
    expect(normalizeBaseUrl('http://localhost:7912')).toEqual({
      kind: 'error',
      code: 'unsafe_host',
    })
    expect(normalizeBaseUrl('http://127.1')).toEqual({
      kind: 'error',
      code: 'unsafe_host',
    })
    expect(normalizeBaseUrl('http://192.168.1.1')).toEqual({
      kind: 'error',
      code: 'unsafe_host',
    })
    expect(normalizeBaseUrl('http://[::1]')).toEqual({
      kind: 'error',
      code: 'unsafe_host',
    })
    expect(normalizeBaseUrl(`https://example.com/${'x'.repeat(2048)}`)).toEqual(
      { kind: 'error', code: 'invalid' },
    )
  })
  it('rejects unsafe or oversized DNS snapshots', () => {
    expect(isSafeResolvedSourceAddresses(['8.8.8.8'])).toBe(true)
    expect(isSafeResolvedSourceAddresses(['8.8.8.8', '169.254.169.254'])).toBe(
      false,
    )
    expect(isSafeResolvedSourceAddresses(['::1'])).toBe(false)
    expect(isSafeResolvedSourceAddresses([])).toBe(false)
    expect(isSafeResolvedSourceAddresses(Array(33).fill('8.8.8.8'))).toBe(false)
  })
  it('permits only same-origin redirects', () => {
    expect(
      isSameSourceOrigin(
        'https://EXAMPLE.com/api',
        'https://example.com:443/other',
      ),
    ).toBe(true)
    expect(isSameSourceOrigin('https://example.com/api', '../other')).toBe(true)
    expect(
      isSameSourceOrigin('https://example.com/api', 'http://example.com/api'),
    ).toBe(false)
    expect(
      isSameSourceOrigin('https://example.com/api', '//evil.example/api'),
    ).toBe(false)
    expect(
      isSameSourceOrigin(
        'https://example.com/api',
        'https://example.com:444/api',
      ),
    ).toBe(false)
    expect(isSameSourceOrigin('http://127.0.0.1/api', '/other')).toBe(false)
  })
  it('classifies exception observations and never exposes extra diagnostic text', () => {
    const failure = {
      kind: 'http' as const,
      status: 404,
      reason: 'secret at http://10.0.0.1',
    }
    expect(mapSourceFetchError(failure)).toEqual({
      code: 'http_404',
      message: 'O servidor recusou a solicitação.',
    })
    expect(mapSourceFetchError({ kind: 'core', code: 'too_large' })).toEqual({
      code: 'too_large',
      message: 'A resposta do servidor é grande demais.',
    })
    expect(mapSourceFetchError({ kind: 'permission' })).toEqual({
      code: 'denied',
      message: 'O acesso ao servidor foi negado.',
    })
    expect(mapSourceFetchError({ kind: 'url', reason: 'permission' })).toEqual({
      code: 'denied',
      message: 'O acesso ao servidor foi negado.',
    })
    expect(mapSourceFetchError({ kind: 'timeout' })).toEqual({
      code: 'timeout',
      message: 'O servidor demorou demais para responder.',
    })
    expect(mapSourceFetchError({ kind: 'url', reason: 'timeout' })).toEqual({
      code: 'timeout',
      message: 'O servidor demorou demais para responder.',
    })
    expect(mapSourceFetchError({ kind: 'json' })).toEqual({
      code: 'bad_json',
      message: 'A resposta do servidor é inválida.',
    })
    expect(mapSourceFetchError({ kind: 'unicode' })).toEqual({
      code: 'bad_json',
      message: 'A resposta do servidor é inválida.',
    })
    expect(mapSourceFetchError({ kind: 'recursion' })).toEqual({
      code: 'bad_json',
      message: 'A resposta do servidor é inválida.',
    })
    expect(mapSourceFetchError({ kind: 'url', reason: 'other' })).toEqual({
      code: 'unreachable',
      message: 'Não foi possível acessar o servidor.',
    })
    expect(mapSourceFetchError({ kind: 'other' })).toEqual({
      code: 'unreachable',
      message: 'Não foi possível acessar o servidor.',
    })
    expect(mapSourceFetchError({ kind: 'http', status: 999999 })).toEqual({
      code: 'unreachable',
      message: 'Não foi possível acessar o servidor.',
    })
  })
})
