// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import {
  cleanPrinters,
  hostKey,
  printerLabel,
} from '../../../packages/shared/src/orca-kobracontrol/kobra-printer-settings'

describe('Kobra printer settings', () => {
  it('normalizes labels and address identity without connecting', () => {
    expect(printerLabel('  Sala\n  Árvore  ')).toBe('Sala Árvore')
    expect(printerLabel('  ')).toBe('Anycubic Kobra X')
    expect(printerLabel('\u001cA\u0085B\ufeff')).toBe('A B\ufeff')
    expect(hostKey('\u0085EXAMPLE.test\u001c')).toBe('example.test')
    expect(printerLabel('😀'.repeat(57))).toBe('😀'.repeat(56))
    expect(hostKey(' "HTTP://Example.COM:80/path" ')).toBe('example.com')
    expect(hostKey('[2001:DB8::1]:7125/path')).toBe('2001:db8::1')
    expect(hostKey('2001:db8::1')).toBe('2001:db8::1')
  })

  it('reserves requested names and removes duplicate endpoints in input order', () => {
    expect(
      cleanPrinters([
        {
          id: '一',
          name: 'Shop',
          host: 'HTTP://example.test:80/x',
          cloud: '１２',
        },
        { id: '二', name: 'shop', host: 'example.test:81', cloud: '34' },
        { id: '三', name: 'Shop 2', host: 'elsewhere', cloud: '34' },
        { id: '四', name: 'old', host: 'example.test', cloud: '１２' },
      ]),
    ).toEqual([
      {
        id: '一',
        name: 'Shop',
        host: 'HTTP://example.test:80/x',
        cloud: '１２',
      },
      { id: '二', name: 'shop 3', host: '', cloud: '34' },
      { id: '三', name: 'Shop 2', host: 'elsewhere', cloud: '' },
    ])
  })

  it('fits generated names within 56 Unicode characters', () => {
    expect(
      cleanPrinters([
        { id: '1', name: '😀'.repeat(56), host: 'a' },
        { id: '2', name: '😀'.repeat(56), host: 'b' },
      ]),
    ).toEqual([
      { id: '1', name: '😀'.repeat(56), host: 'a', cloud: '' },
      { id: '2', name: `${'😀'.repeat(54)} 2`, host: 'b', cloud: '' },
    ])
  })

  it('accepts 16 entries and refuses invalid or oversized lists atomically', () => {
    const entries = Array.from({ length: 16 }, (_, i) => ({
      id: `p${i}`,
      host: `host${i}`,
    }))
    expect(cleanPrinters(entries)).toHaveLength(16)
    expect(
      cleanPrinters([...entries, { id: 'p16', host: 'host16' }]),
    ).toBeNull()
    for (const input of [
      null,
      {},
      [{ host: 'a' }],
      [{ id: 'a-b', host: 'a' }],
      [{ id: 'a', host: 'has space' }],
      [{ id: 'a', cloud: '12x' }],
      [
        { id: 'a', host: 'a' },
        { id: 'a', host: 'b' },
      ],
      [{ id: 'a' }],
      [{ id: 'a', host: 'a'.repeat(254) }],
      [{ id: 'a', cloud: '1'.repeat(21) }],
    ]) {
      expect(cleanPrinters(input)).toBeNull()
    }
    expect(cleanPrinters([])).toEqual([])
  })
})
