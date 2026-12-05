// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/settings.py
import { describe, expect, it } from 'vitest'
import {
  cleanU1Dashboard,
  cleanU1Printers,
} from '../../../packages/shared/src/orca-u1/u1-dashboard-settings'

describe('U1 dashboard snapshots', () => {
  it('keeps unknown widgets and scalar settings, truncates names and defaults active', () => {
    expect(
      cleanU1Dashboard({
        v: 1,
        active: 8,
        ignored: 1,
        layouts: [
          {
            name: 'a'.repeat(41),
            items: [
              {
                id: 'unknown',
                x: 0,
                y: 200,
                w: 0,
                h: 1,
                cfg: { colour: 'x', enabled: true, level: 1.5 },
                ignored: true,
              },
            ],
          },
        ],
      }),
    ).toEqual({
      v: 1,
      active: 0,
      layouts: [
        {
          name: 'a'.repeat(40),
          items: [
            {
              id: 'unknown',
              x: 0,
              y: 200,
              w: 0,
              h: 1,
              cfg: { colour: 'x', enabled: true, level: 1.5 },
            },
          ],
        },
      ],
    })
  })
  it('rejects malformed and oversized snapshots', () => {
    expect(cleanU1Dashboard({})).toBeNull()
    expect(cleanU1Dashboard({ v: 1, layouts: [] })).toBeNull()
    expect(
      cleanU1Dashboard({
        v: 1,
        layouts: Array(13).fill({ name: '', items: [] }),
      }),
    ).toBeNull()
    expect(
      cleanU1Dashboard({
        v: 1,
        layouts: [
          { name: '', items: [{ id: 'a', x: true, y: 0, w: 0, h: 0 }] },
        ],
      }),
    ).toBeNull()
    expect(
      cleanU1Dashboard({
        v: 1,
        layouts: [
          {
            name: '',
            items: [{ id: 'a', x: 0, y: 0, w: 0, h: 0, cfg: { x: null } }],
          },
        ],
      }),
    ).toBeNull()
    expect(
      cleanU1Dashboard({
        v: 1,
        layouts: [
          {
            name: '',
            items: [
              {
                id: 'a',
                x: 0,
                y: 0,
                w: 0,
                h: 0,
                cfg: { x: 'a'.repeat(32000) },
              },
            ],
          },
        ],
      }),
    ).toBeNull()
  })
})

describe('U1 saved printers', () => {
  it('keeps stable order, normalizes names and drops duplicate hosts', () => {
    expect(
      cleanU1Printers([
        { name: ' Garage ', host: ' "HTTP://Printer/" ' },
        { name: 'Garage U1', host: 'second' },
        { name: 'duplicate', host: 'https://printer' },
        { host: 'third' },
        { name: 'ignored' },
      ]),
    ).toEqual({
      printers: [
        { name: 'Garage', host: 'HTTP://Printer/', api_key: '' },
        { name: 'Garage 2', host: 'second', api_key: '' },
        { name: 'third', host: 'third', api_key: '' },
      ],
      notes: [
        ['renamed', 'Garage U1', 'Garage 2'],
        ['dropped', 'duplicate'],
      ],
    })
  })
  it('rejects wrong types and more than 32 printers', () => {
    expect(cleanU1Printers(null)).toBeNull()
    expect(cleanU1Printers([{ host: 5 }])).toBeNull()
    expect(cleanU1Printers(Array(33).fill({}))).toBeNull()
    expect(cleanU1Printers([])).toEqual({ printers: [], notes: [] })
  })
})
