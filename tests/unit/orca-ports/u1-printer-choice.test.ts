// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/settings.py
import { describe, expect, it } from 'vitest'
import {
  chosenU1Printer,
  sameU1Printer,
  u1PrinterChoices,
  u1PrinterLocations,
} from '../../../packages/shared/src/orca-u1/u1-printer-choice'

const a = {
  id: 'a',
  name: 'Office',
  host: 'http://printer.local/',
  api_key: 'a',
}
const b = { id: 'b', name: 'Workshop U1', host: 'other', api_key: 'b' }

describe('U1 printer snapshots', () => {
  it('compares addresses using upstream normalization', () => {
    expect(sameU1Printer(' "HTTP://Printer.Local/" ', 'printer.local')).toBe(
      true,
    )
    expect(sameU1Printer('', '')).toBe(false)
    expect(sameU1Printer('printer.local:80', 'printer.local')).toBe(false)
  })
  it('offers saved printers and a distinct default in source order', () => {
    expect(u1PrinterChoices({}, 'default')).toEqual([])
    expect(
      u1PrinterChoices({ printers: [a, b] }, 'https://PRINTER.local'),
    ).toEqual([a, b])
    expect(u1PrinterChoices({ printers: [a, b] }, 'default', 'key')).toEqual([
      { name: '', host: 'default', api_key: 'key' },
      a,
      b,
    ])
  })
  it('uses source location labels and default', () => {
    expect(u1PrinterLocations({}, '')).toEqual([])
    expect(u1PrinterLocations({}, 'host')).toEqual([
      { host: 'host', name: 'Snapmaker U1' },
    ])
    expect(u1PrinterLocations({ printers: [a, b] })).toEqual([
      { host: a.host, name: 'Office U1' },
      { host: b.host, name: 'Workshop U1' },
    ])
    expect(
      u1PrinterLocations({ printer_name: '  Lab   Floor  ' }, 'host'),
    ).toEqual([{ host: 'host', name: 'Lab Floor U1' }])
  })
  it('selects by stable identity or address, never by display name', () => {
    const moved = { ...a, name: 'Renamed', host: 'new-address' }
    expect(
      chosenU1Printer({ active_printer_id: 'a', active_printer: a.host }, [
        b,
        moved,
      ]),
    ).toEqual(moved)
    expect(chosenU1Printer({ active_printer: 'OTHER/' }, [a, b])).toEqual(b)
    expect(chosenU1Printer({ active_printer: 'Workshop U1' }, [a, b])).toEqual(
      a,
    )
    expect(chosenU1Printer({ active_printer_id: 'missing' }, [a, b])).toBeNull()
    expect(chosenU1Printer({}, [])).toBeNull()
  })
  it('rejects ambiguous identity and address matches', () => {
    expect(
      chosenU1Printer({ active_printer_id: 'a' }, [a, { ...b, id: 'a' }]),
    ).toBeNull()
    expect(
      chosenU1Printer({ active_printer: 'printer.local' }, [
        a,
        { ...b, host: 'https://PRINTER.local/' },
      ]),
    ).toBeNull()
  })
})
