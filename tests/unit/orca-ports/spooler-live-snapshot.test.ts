// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  liveSnapshot,
  stageText,
  trayKey,
} from '../../../packages/shared/src/orca-spooler/spooler-live-snapshot'

describe('Spooler live snapshot', () => {
  it('maps known stages and rejects malformed or unknown codes', () => {
    expect(stageText(' 4 ')).toBe('Changing Filament')
    expect(stageText(35)).toBe('Paused: Nozzle Clog')
    expect(stageText('4.0')).toBeNull()
    expect(stageText(36)).toBeNull()
    expect(stageText(1, (text) => `translated: ${text}`)).toBe(
      'translated: Auto Bed Levelling',
    )
  })
  it('selects extruder, HT and external tray addresses', () => {
    expect(trayKey({ tray_now: '254' })).toBe(254)
    expect(trayKey({ tray_now: 255 })).toBe(-1)
    expect(trayKey({ snow: { 0: 258, 1: 32768 }, ex_now: 1 })).toBe(128)
    expect(trayKey({ snow: { 0: 258 } })).toBe(6)
    expect(trayKey({ snow: { 0: 65024 } })).toBe(254)
    expect(trayKey({ snow: { 0: 65280 } })).toBe(-1)
    expect(trayKey({ snow: { 0: 1, 1: 2 }, ex_now: 3 })).toBe(-1)
  })
  it('normalizes ordered trays and job fields with unchanged units', () => {
    expect(
      liveSnapshot({
        now: 101,
        links: { p: 'online' },
        printers: [
          {
            id: 'p',
            name: 'Printer',
            time: 99,
            heads: true,
            units: [
              {
                id: 128,
                slots: {
                  0: {
                    tray_type: ' PLA ',
                    tray_color: '#aabbccff',
                    remain: 42,
                    tray_uuid: '000A00',
                    spool_id: 7,
                  },
                },
                meta: { humidity: 2 },
              },
              { id: 0, slots: {}, meta: { size: 1 } },
            ],
            prog: {
              gcode_state: 'running',
              mc_percent: '24',
              mc_remaining_time: 12,
              gcode_file: '/jobs/part.gcode',
              stg_cur: 4,
              tray_now: 254,
              gcode_start_time: 10,
              end: 160,
            },
          },
        ],
      }),
    ).toEqual({
      kind: 'snapshot',
      value: {
        links: { p: 'online' },
        printers: [
          {
            id: 'p',
            link: '',
            name: 'Printer',
            age: 2,
            units: [
              {
                id: 0,
                kind: 'ams',
                size: 1,
                trays: [
                  {
                    slot: 0,
                    empty: true,
                    type: '',
                    name: '',
                    colour: '',
                    remain: null,
                    rfid: false,
                    spool: null,
                    profile: '',
                    linked: '',
                  },
                ],
              },
              {
                id: 128,
                kind: 'ht',
                humidity: 2,
                trays: [
                  {
                    slot: 0,
                    empty: false,
                    type: 'PLA',
                    name: 'PLA',
                    colour: 'AABBCC',
                    remain: 42,
                    rfid: true,
                    spool: 7,
                    profile: '',
                    linked: '',
                  },
                ],
              },
            ],
            ext: null,
            job: {
              state: 'RUNNING',
              pct: 24,
              left: 12,
              layer: null,
              layers: null,
              name: 'part.gcode',
              stage: 'Changing Filament',
              tray: { unit: 'ext', slot: 0 },
              took: 2,
              end: 160,
            },
            heads: true,
            unit_label: '',
            spool_set: false,
            hh: false,
            bind: '',
            via: '',
          },
        ],
      },
    })
  })
  it('refuses oversized output and normalizes invalid tray data', () => {
    expect(
      liveSnapshot({
        now: 1,
        links: {},
        printers: [
          {
            id: 'p',
            name: 'P',
            time: 1,
            units: [{ id: 0, slots: {}, meta: { size: 257 } }],
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
    expect(
      liveSnapshot({
        now: 1,
        links: {},
        printers: [
          {
            id: 'p',
            name: 'P',
            time: 1,
            units: [
              {
                id: 0,
                slots: {
                  0: { tray_color: 'not hex', remain: 101, tag_uid: '000' },
                },
                meta: { size: 1 },
              },
            ],
          },
        ],
      }),
    ).toEqual({
      kind: 'snapshot',
      value: {
        links: {},
        printers: [
          {
            id: 'p',
            name: 'P',
            link: '',
            age: 0,
            units: [
              {
                id: 0,
                kind: 'ams',
                size: 1,
                trays: [
                  {
                    slot: 0,
                    empty: true,
                    type: '',
                    name: '',
                    colour: '',
                    remain: null,
                    rfid: false,
                    spool: null,
                    profile: '',
                    linked: '',
                  },
                ],
              },
            ],
            ext: null,
            job: null,
            heads: false,
            unit_label: '',
            spool_set: false,
            hh: false,
            bind: '',
            via: '',
          },
        ],
      },
    })
  })
  it('refuses malformed nested input and bounds unknown metadata', () => {
    const base = {
      now: 1,
      links: {},
      printers: [{ id: 'p', name: 'P', time: 1, units: [] }],
    }
    expect(
      liveSnapshot({ ...base, links: { extra: 'x'.repeat(4097) } }),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
    expect(
      liveSnapshot({
        ...base,
        links: { value: { nested: { invalid: Number.NaN } } },
      }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(
      liveSnapshot({
        ...base,
        printers: [
          {
            id: 'p',
            name: 'P',
            time: 1,
            units: [{ id: 0, slots: { 0: { tray_type: ['PLA'] } } }],
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(
      liveSnapshot({
        ...base,
        printers: [
          {
            id: 'p',
            name: 'P',
            time: 1,
            units: Array.from({ length: 17 }, (_, id) => ({
              id,
              slots: {},
              meta: { size: 256 },
            })),
          },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
    expect(trayKey({ snow: { 0: 65536 } })).toBe(256)
    expect(trayKey({ snow: { 0: 'not a number' } })).toBe(-1)
  })
})
