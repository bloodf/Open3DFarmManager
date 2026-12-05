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
const observed = (
  ...identities: { field: 'tray_uuid' | 'tag_uid'; literal: string }[]
) => ({ kind: 'observed', identities })
const unavailable = (reason: 'malformed' | 'oversized') => ({
  kind: 'unavailable',
  reason,
})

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
      rfidEvidence: observed(
        { field: 'tray_uuid', literal: UUID },
        { field: 'tag_uid', literal: CHIP },
      ),
    })
  })
  it('keeps both conflicting identities with their original spelling', () => {
    const uuid = 'AbCdEf0123456789aBcDeF0123456789'
    const chip = '04bb1122334455AA'
    expect(decodeTray({ tag_uid: chip, tray_uuid: uuid })).toStrictEqual({
      rfid: { tag: uuid.toUpperCase() },
      rfidEvidence: observed(
        { field: 'tray_uuid', literal: uuid },
        { field: 'tag_uid', literal: chip },
      ),
    })
  })
  it('makes all evidence unavailable when one present field is unusable', () => {
    for (const [tag_uid, reason] of [
      ['not-a-tag', 'malformed'],
      ['abc123', 'malformed'],
      [12345678, 'malformed'],
      ['a'.repeat(65), 'oversized'],
    ] as const)
      expect(decodeTray({ tray_uuid: UUID, tag_uid })).toStrictEqual({
        rfid: { tag: UUID.toUpperCase() },
        rfidEvidence: unavailable(reason),
      })
  })
  it('keeps a 64-digit tag whole at the bound', () => {
    const long = 'c'.repeat(64)
    expect(decodeTray({ tag_uid: long })).toStrictEqual({
      rfid: { tag: long.toUpperCase() },
      rfidEvidence: observed({ field: 'tag_uid', literal: long }),
    })
  })
  it('falls back to the chip UID without a usable tray UUID', () => {
    for (const tray_uuid of [undefined, '', ZERO_UUID])
      expect(decodeTray({ tray_uuid, tag_uid: CHIP })).toStrictEqual({
        rfid: { tag: CHIP.toUpperCase() },
        rfidEvidence: observed({ field: 'tag_uid', literal: CHIP }),
      })
    expect(decodeTray({ tray_uuid: 'not-a-tag', tag_uid: CHIP })).toStrictEqual(
      {
        rfid: { tag: CHIP.toUpperCase() },
        rfidEvidence: unavailable('malformed'),
      },
    )
  })
  it('never reports an empty, zero or malformed tag', () => {
    for (const value of [undefined, null, '', ZERO_UUID, ZERO_CHIP])
      expect(decodeTray({ tray_uuid: value, tag_uid: value })).toStrictEqual({})
    for (const [value, reason] of [
      ['   ', 'malformed'],
      ['abc123', 'malformed'],
      ['zzzzzzzzzzzzzzzz', 'malformed'],
      ['1234abcd,5678ef90', 'malformed'],
      ['a'.repeat(65), 'oversized'],
      [12345678, 'malformed'],
      [[UUID], 'malformed'],
      [{ id: UUID }, 'malformed'],
    ] as const)
      expect(decodeTray({ tray_uuid: value, tag_uid: value })).toStrictEqual({
        rfidEvidence: unavailable(reason),
      })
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
        rfidEvidence: observed({ field: 'tray_uuid', literal: UUID }),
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
