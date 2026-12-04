// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import { kobraPrinterRenameMap } from '../../../packages/shared/src/orca-kobracontrol/kobra-printer-rename-map'

describe('Kobra printer rename map', () => {
  it('matches saved printers by stable id, ignoring additions, removals and ordering', () => {
    expect(
      kobraPrinterRenameMap(
        {
          printer_name: 'fallback',
          printers: [
            { id: 'a', name: 'Old' },
            { id: 'b', name: 'Gone' },
          ],
        },
        {
          printer_name: 'other',
          printers: [
            { id: 'c', name: 'New' },
            { id: 'a', name: 'Renamed' },
          ],
        },
      ),
    ).toEqual({ ok: true, renames: { Old: 'Renamed' } })
  })

  it('uses the single-printer name only when both lists are empty', () => {
    expect(
      kobraPrinterRenameMap(
        { printer_name: 'Old', printers: [] },
        { printer_name: 'New', printers: [] },
      ),
    ).toEqual({ ok: true, renames: { Old: 'New' } })
    expect(
      kobraPrinterRenameMap(
        { printer_name: 'Old', printers: [] },
        { printer_name: 'New', printers: [{ id: 'a', name: 'New' }] },
      ),
    ).toEqual({ ok: true, renames: {} })
  })

  it('does not infer a rename from a stale or replaced id', () => {
    expect(
      kobraPrinterRenameMap(
        { printer_name: 'Fallback', printers: [{ id: 'a', name: 'Old' }] },
        { printer_name: 'Fallback', printers: [{ id: 'b', name: 'New' }] },
      ),
    ).toEqual({ ok: true, renames: {} })
  })

  it('preserves special property names in the returned map', () => {
    expect(
      kobraPrinterRenameMap(
        { printer_name: '__proto__', printers: [] },
        { printer_name: 'New', printers: [] },
      ),
    ).toEqual({ ok: true, renames: { ['__proto__']: 'New' } })
  })

  it('refuses snapshots with duplicate ids, duplicate names or too many printers', () => {
    const empty = { printer_name: 'Fallback', printers: [] }
    expect(
      kobraPrinterRenameMap(
        {
          printer_name: 'Fallback',
          printers: [
            { id: 'a', name: 'One' },
            { id: 'a', name: 'Two' },
          ],
        },
        empty,
      ),
    ).toEqual({ ok: false, reason: 'invalid-snapshot' })
    expect(
      kobraPrinterRenameMap(empty, {
        printer_name: 'Fallback',
        printers: [
          { id: 'a', name: 'One' },
          { id: 'b', name: 'one' },
        ],
      }),
    ).toEqual({ ok: false, reason: 'invalid-snapshot' })
    expect(
      kobraPrinterRenameMap(empty, {
        printer_name: 'Fallback',
        printers: Array.from({ length: 17 }, (_, i) => ({
          id: `${i}`,
          name: `Printer ${i}`,
        })),
      }),
    ).toEqual({ ok: false, reason: 'invalid-snapshot' })
  })
})
