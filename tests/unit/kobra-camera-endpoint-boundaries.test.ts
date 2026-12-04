// SPDX-License-Identifier: MIT
import { expect, test } from 'vitest'
import {
  isKobraXFlvPath,
  isKobraXFlvPort,
} from '../../packages/connector/src/kobra-x/camera.ts'
import { selectAnycubicCamera } from '../../packages/connector/src/anycubic/camera.ts'
import {
  getNetworkGuardStats,
  resetNetworkGuardStats,
  withNetworkGuard,
} from '../../packages/sim-tools/src/mocks/network-guard.ts'

/**
 * The passive Kobra X camera endpoint is operator-selected: the Connector
 * reads it once per authorized admission and never asks the printer for it
 * (an MQTT report is an unscoped hint only). These two validators are that
 * boundary, so the cases below pin what they accept and what they refuse.
 *
 * The documented endpoint is `http://<printer-lan-ipv4>:18088/flv` or
 * `.../live/<token>` (docs/compatibility/kobra-x-lan.md). The loopback
 * allowance is intentional and stays: a local address may use any port.
 */

/** Endpoints the printer and its simulator announce. */
const ACCEPTED_PATHS = [
  '/flv',
  '/live/0123456789abcdef0123456789abcdef',
  '/live/capture-0123456789abcdef',
  '/live/synthetic-session',
  '/live/camera-token',
  // Every character the token charset allows, in the first position.
  '/live/a',
  '/live/0',
  '/live/_',
  '/live/~',
  '/live/-',
  // And in a later position.
  '/live/a.b',
  '/live/a-b_c~d',
  '/live/Z9',
]

/** [path, why it is refused] */
const REFUSED_PATHS: [string, string][] = [
  // Traversal: no segment boundary may be crossed in either direction.
  ['/live/..', 'parent segment'],
  ['/live/../x', 'parent segment with a child'],
  ['/live/./x', 'current segment'],
  ['/live/a/../b', 'parent segment in the middle'],
  ['/flv/../live/x', 'parent segment after the flat path'],
  ['//flv', 'protocol-relative path'],
  ['/live/%2e%2e', 'encoded parent segment'],
  ['/live/..%2fx', 'encoded separator'],
  ['/live/.hidden', 'leading dot'],
  // Query and fragment never belong to an operator-selected path.
  ['/flv?x=1', 'query string'],
  ['/flv?', 'empty query string'],
  ['/live/token?x=1', 'query string on a token'],
  ['/flv#f', 'fragment'],
  ['/live/token#f', 'fragment on a token'],
  // Control characters, including the CR/LF pair that would split a header.
  ['/flv\n', 'line feed'],
  ['/flv\r', 'carriage return'],
  ['/flv\r\n', 'CRLF pair'],
  ['/flv\x00', 'NUL'],
  ['/flv\t', 'tab'],
  ['/live/token\x1f', 'unit separator'],
  ['/live/token\x7f', 'delete'],
  // Whitespace, credentials and separators the path may not carry.
  ['/live/a b', 'space'],
  ['/live/a\tb', 'embedded tab'],
  ['/live/a@b', 'credentials'],
  ['/live/a\\b', 'backslash'],
  ['/live/a%20b', 'percent-encoded space'],
  // A whole URL is not a path.
  ['http://192.168.1.20:18088/flv', 'absolute URL'],
  ['//192.168.1.20/flv', 'protocol-relative URL'],
  // Shapes the printer never announces.
  ['', 'empty path'],
  ['flv', 'missing leading slash'],
  ['/FLV', 'wrong case'],
  ['/flvx', 'extra suffix'],
  ['/flv/', 'trailing slash'],
  ['/live/', 'missing token'],
]

/** [address, why it is refused] */
const REFUSED_ADDRESSES: [string, string][] = [
  ['', 'empty address'],
  ['192.168.1', 'short IPv4'],
  ['192.168.1.256', 'octet out of range'],
  ['127.1', 'short IPv4 loopback'],
  ['127.0.0.01', 'leading zero'],
  ['0177.0.0.1', 'octal-looking octet'],
  ['0x7f.0.0.1', 'hex-looking octet'],
  ['2130706433', 'numeric address'],
  ['127.0.0.1 ', 'trailing space'],
  ['127.0.0.1\n', 'trailing line feed'],
  ['127.0.0.1/8', 'prefix suffix'],
  ['192.168.1.20:18088', 'port inside the address'],
  ['localhost', 'host name'],
  ['printer.local', 'host name'],
  ['::1', 'IPv6 loopback'],
  ['::ffff:127.0.0.1', 'IPv4-mapped IPv6'],
]

/** [port, why it is refused] */
const REFUSED_PORTS: [number, string][] = [
  [0, 'below the range'],
  [-1, 'negative'],
  [65536, 'above the range'],
  [18088.5, 'not an integer'],
  [Number.NaN, 'not a number'],
  [Number.POSITIVE_INFINITY, 'infinite'],
]

test('the passive Kobra X path validator accepts the announced endpoints', () => {
  for (const path of ACCEPTED_PATHS) {
    expect(isKobraXFlvPath(path), path).toBe(true)
  }
})

test('the passive Kobra X path validator refuses traversal and query', () => {
  for (const [path, why] of REFUSED_PATHS) {
    expect(isKobraXFlvPath(path), `${why}: ${JSON.stringify(path)}`).toBe(false)
  }
})

test('the passive Kobra X path validator bounds the path length', () => {
  const longest = '/live/' + 'a'.repeat(1018)
  expect(longest.length).toBe(1024)
  expect(isKobraXFlvPath(longest)).toBe(true)
  expect(isKobraXFlvPath(longest + 'a')).toBe(false)
})

test('the passive Kobra X port validator accepts the documented endpoint', () => {
  for (const address of [
    '192.168.1.20',
    '10.1.2.3',
    '172.16.0.5',
    '127.0.0.1',
  ]) {
    expect(isKobraXFlvPort(address, 18088), address).toBe(true)
  }
})

test('the passive Kobra X port validator keeps the loopback allowance', () => {
  for (const port of [1, 8080, 18088, 65535]) {
    expect(isKobraXFlvPort('127.0.0.1', port), String(port)).toBe(true)
  }
  expect(isKobraXFlvPort('127.255.255.255', 18088)).toBe(true)
})

test('the passive Kobra X port validator refuses a LAN address off-port', () => {
  expect(isKobraXFlvPort('192.168.1.20', 8080)).toBe(false)
  expect(isKobraXFlvPort('10.1.2.3', 554)).toBe(false)
})

test('the passive Kobra X port validator refuses malformed addresses', () => {
  for (const [address, why] of REFUSED_ADDRESSES) {
    expect(
      isKobraXFlvPort(address, 18088),
      `${why}: ${JSON.stringify(address)}`,
    ).toBe(false)
  }
})

test('the passive Kobra X port validator refuses invalid ports', () => {
  for (const [port, why] of REFUSED_PORTS) {
    expect(isKobraXFlvPort('192.168.1.20', port), why).toBe(false)
  }
  // A port that is not a number is not an integer, however it arrives.
  expect(isKobraXFlvPort('127.0.0.1', '18088' as unknown as number)).toBe(false)
})

test('the endpoint the Connector would open refuses the hostile values', async () => {
  resetNetworkGuardStats()
  await withNetworkGuard(() => {
    expect(
      selectAnycubicCamera({
        kind: 'kobra-x-flv',
        host: '192.168.1.20',
        port: 18088,
        path: '/flv',
      }),
    ).toEqual({ kind: 'flv', host: '192.168.1.20', port: 18088 })
    // The loopback allowance survives the whole selection path.
    expect(
      selectAnycubicCamera({
        kind: 'kobra-x-flv',
        host: '127.0.0.1',
        port: 8080,
        path: '/live/0123456789abcdef0123456789abcdef',
      }),
    ).toEqual({ kind: 'flv', host: '127.0.0.1', port: 8080 })

    for (const [path, why] of REFUSED_PATHS) {
      expect(
        () =>
          selectAnycubicCamera({
            kind: 'kobra-x-flv',
            host: '192.168.1.20',
            port: 18088,
            path,
          }),
        `path ${why}: ${JSON.stringify(path)}`,
      ).toThrow(/configuration/)
    }
    for (const [address, why] of REFUSED_ADDRESSES) {
      expect(
        () =>
          selectAnycubicCamera({
            kind: 'kobra-x-flv',
            host: address,
            port: 18088,
            path: '/flv',
          }),
        `address ${why}: ${JSON.stringify(address)}`,
      ).toThrow(/configuration/)
    }
    expect(
      () =>
        selectAnycubicCamera({
          kind: 'kobra-x-flv',
          host: '192.168.1.20',
          port: 8080,
          path: '/flv',
        }),
      'a LAN address off the documented port',
    ).toThrow(/configuration/)
  })
  // Refusing an endpoint must not open a socket for it.
  expect(getNetworkGuardStats().listenAttempts).toBe(0)
})
