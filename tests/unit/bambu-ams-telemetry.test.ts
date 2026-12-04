import { describe, expect, it } from 'vitest'
import { applyBambuAmsReport } from '../../packages/connector/src/bambu/ams.ts'
import { decodeBambuReport } from '../../packages/connector/src/bambu/report.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'

// Synthetic trays: every ID and value is made up, none was captured from a
// printer. Field names and fallback order follow bloodf/spooler
// plugin/spooler/rfid.py at 084e3da36b57d3cbe24fe173d6a4cb448cba7030.
const UUID = 'abcdef0123456789abcdef0123456789'
const CHIP = '1234abcd00000100'
const ZERO_UUID = '0'.repeat(32)
const ZERO_CHIP = '0'.repeat(16)

/** One AMS tray and the same fields on the external spool. */
function decodeTray(fields: Record<string, unknown>) {
  const decoded = decodeBambuReport({
    print: {
      ams: { ams: [{ id: '0', tray: [{ id: '0', ...fields }] }] },
      vt_tray: fields,
    },
  })
  if (decoded.kind !== 'observation') throw new Error(decoded.kind)
  const [ams, external] = decoded.materials ?? []
  const { slot: amsName, ...amsFields } = ams!
  const { slot: externalName, ...externalFields } = external!
  expect([amsName, externalName]).toEqual(['ams:0:0', 'external'])
  expect(externalFields).toStrictEqual(amsFields)
  expect(
    PrinterState.shape.materials.safeParse(decoded.materials).success,
  ).toBe(true)
  return amsFields
}

describe('AMS telemetry', () => {
  it('decodes material and external spool', () => {
    expect(
      decodeBambuReport({
        print: {
          ams: {
            tray_now: '0',
            ams: [
              {
                id: '0',
                tray: [
                  {
                    id: '0',
                    tray_type: 'PLA',
                    tray_color: 'ff0000ff',
                    remain: 42,
                  },
                ],
              },
            ],
          },
          vt_tray: { remain: -1 },
        },
      }),
    ).toMatchObject({
      materials: [
        {
          slot: 'ams:0:0',
          materialType: 'PLA',
          colorHex: 'FF0000FF',
          remainingPercent: 42,
          active: true,
        },
        { slot: 'external', active: false },
      ],
    })
  })
  it('omits unknown remaining and malformed arrays', () => {
    expect(
      decodeBambuReport({
        print: { ams: { ams: [{ id: '0', tray: [{ id: '0', remain: -1 }] }] } },
      }),
    ).toEqual({ kind: 'observation', materials: [{ slot: 'ams:0:0' }] })
    expect(
      decodeBambuReport({
        print: { ams: { ams: [null, { id: '99', tray: [] }] } },
      }),
    ).toEqual({ kind: 'observation' })
  })
  it('prefers the tray UUID over the chip UID', () => {
    expect(decodeTray({ tray_uuid: UUID, tag_uid: CHIP })).toStrictEqual({
      rfid: { tag: UUID.toUpperCase() },
    })
  })
  it('falls back to the chip UID without a usable tray UUID', () => {
    for (const tray_uuid of [undefined, '', ZERO_UUID, 'not-a-tag'])
      expect(decodeTray({ tray_uuid, tag_uid: CHIP })).toStrictEqual({
        rfid: { tag: CHIP.toUpperCase() },
      })
  })
  it('never reports an empty, zero or malformed tag', () => {
    for (const value of [
      undefined,
      null,
      '',
      '   ',
      ZERO_UUID,
      ZERO_CHIP,
      'abc123',
      'zzzzzzzzzzzzzzzz',
      '1234abcd,5678ef90',
      'a'.repeat(65),
      12345678,
      [UUID],
      { id: UUID },
    ])
      expect(decodeTray({ tray_uuid: value, tag_uid: value })).toStrictEqual({})
  })
  it('reads diameter and remaining from numbers or numeric text', () => {
    expect(decodeTray({ tray_diameter: '1.75', remain: '37' })).toStrictEqual({
      filamentDiameterMm: 1.75,
      remainingPercent: 37,
    })
    expect(decodeTray({ tray_diameter: 2.85, remain: ' 100 ' })).toStrictEqual({
      filamentDiameterMm: 2.85,
      remainingPercent: 100,
    })
    expect(decodeTray({ tray_diameter: '10', remain: '0' })).toStrictEqual({
      filamentDiameterMm: 10,
      remainingPercent: 0,
    })
    expect(decodeTray({ remain: 0 })).toStrictEqual({ remainingPercent: 0 })
  })
  it('omits unknown or out-of-range diameter and remaining', () => {
    for (const tray_diameter of [
      '0.00',
      0,
      '-1.75',
      '10.01',
      '',
      '1.75mm',
      '0x2',
      'Infinity',
      'NaN',
      '1e999',
      true,
      null,
    ])
      expect(decodeTray({ tray_diameter })).toStrictEqual({})
    for (const remain of [
      -1,
      '-1',
      -0.5,
      101,
      '101',
      '',
      ' ',
      '50%',
      '0x10',
      'NaN',
      true,
      false,
      null,
    ])
      expect(decodeTray({ remain })).toStrictEqual({})
  })
  it('keeps or clears the external spool identity across partial reports', () => {
    const first = applyBambuAmsReport(undefined, {
      vt_tray: { tray_uuid: UUID, tray_diameter: '1.75', remain: '80' },
    })
    const partial = applyBambuAmsReport(first, { vt_tray: { remain: '79' } })
    expect(partial).toStrictEqual([
      {
        slot: 'external',
        rfid: { tag: UUID.toUpperCase() },
        filamentDiameterMm: 1.75,
        remainingPercent: 79,
      },
    ])
    expect(
      applyBambuAmsReport(partial, {
        vt_tray: {
          tray_uuid: ZERO_UUID,
          tag_uid: ZERO_CHIP,
          tray_diameter: '0.00',
        },
      }),
    ).toStrictEqual([{ slot: 'external', remainingPercent: 79 }])
  })
})
