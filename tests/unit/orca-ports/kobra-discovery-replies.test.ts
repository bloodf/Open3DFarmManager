// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  headers,
  isPrinterReply,
  lanAddress,
  searchPacket,
} from '../../../packages/shared/src/orca-kobra/kobra-discovery-replies'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('Kobra discovery reply contract', () => {
  it('encodes the exact search packet and rejects non-ASCII targets', () => {
    expect(new TextDecoder().decode(searchPacket('ac:3dprinter:'))).toBe(
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ac:3dprinter:\r\n\r\n',
    )
    expect(() => searchPacket('é')).toThrow()
  })
  it.each([
    ['10.0.0.1', true],
    ['172.15.255.255', false],
    ['172.16.0.0', true],
    ['172.31.255.255', true],
    ['172.32.0.0', false],
    ['127.0.0.1', true],
    ['169.254.1.1', true],
    ['192.168.0.1', true],
    ['192.0.2.1', true],
    ['192.0.0.9', false],
    ['192.0.0.10', false],
    ['192.0.0.11', true],
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['0.0.0.1', true],
    ['224.0.0.1', false],
    ['255.255.255.255', true],
    ['8.8.8.8', false],
    ['01.2.3.4', false],
    ['256.0.0.1', false],
    ['::1', false],
    ['', false],
  ])('classifies %s', (ip, expected) => expect(lanAddress(ip)).toBe(expected))
  it('parses headers after the first line, keeping first values and truncating', () => {
    expect(
      headers(
        bytes(
          'HTTP/1.1 200 OK\r\n name : first:part \r\nNAME: second\n: no\nX: ' +
            '😀'.repeat(201),
        ),
      ),
    ).toEqual({ NAME: 'first:part', X: '😀'.repeat(200) })
    expect(headers(new Uint8Array([255, 10, 88, 58, 32, 255]))).toEqual({
      X: '�',
    })
    expect(headers(bytes('only: first'))).toEqual({})
  })
  it('recognizes empty and marked replies without trusting unrelated replies', () => {
    expect(isPrinterReply(new Uint8Array())).toBe(true)
    expect(isPrinterReply(bytes('ST: AC:3DPRINTER:20030'))).toBe(true)
    expect(isPrinterReply(bytes('http://192.168.0.1:18910/info'))).toBe(true)
    expect(isPrinterReply(bytes('upnp:rootdevice'))).toBe(false)
    expect(isPrinterReply(new Uint8Array([255]))).toBe(false)
  })
})
