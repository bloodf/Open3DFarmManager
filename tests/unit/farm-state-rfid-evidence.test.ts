import { describe, expect, it } from 'vitest'
import {
  LegacyQueuedPrinterState,
  PrinterState,
  RfidEvidence,
} from '../../packages/farm-protocol/src/state.ts'

// Synthetic identities only; none was captured from a printer.
const UUID = 'abcdef0123456789ABCDEF0123456789'
const CHIP = '04aa1122334455'
const state = (material: Record<string, unknown>) => ({
  printerKey: 'printer-1',
  state: 'idle',
  progress: 0,
  observedAt: 1,
  materials: [{ slot: 'ams:0:1', rfid: { tag: 'ABCD1234' }, ...material }],
})

describe('PrinterState RFID evidence', () => {
  it('round-trips both Bambu fields and a U1 card UID exactly', () => {
    for (const rfidEvidence of [
      {
        kind: 'observed',
        identities: [
          { field: 'tray_uuid', literal: UUID },
          { field: 'tag_uid', literal: CHIP },
        ],
      },
      {
        kind: 'observed',
        identities: [
          { field: 'CARD_UID', literal: [4, 170, 17], physicalHead: 3 },
        ],
      },
      {
        kind: 'observed',
        identities: [
          { field: 'CARD_UID', literal: ' 04:aa:11 ', physicalHead: 0 },
        ],
      },
      { kind: 'unavailable', reason: 'malformed' },
      { kind: 'unavailable', reason: 'oversized' },
    ]) {
      const input = state({ rfidEvidence })
      expect(PrinterState.parse(input)).toStrictEqual(input)
      expect(LegacyQueuedPrinterState.parse(input)).toStrictEqual(input)
    }
  })

  it('keeps ordinary observations without evidence valid', () => {
    expect(PrinterState.safeParse(state({})).success).toBe(true)
  })

  it('accepts at most three distinct known fields at their bounds', () => {
    expect(
      RfidEvidence.safeParse({
        kind: 'observed',
        identities: [
          { field: 'tray_uuid', literal: 'f'.repeat(64) },
          { field: 'tag_uid', literal: '1'.repeat(8) },
          {
            field: 'CARD_UID',
            literal: Array.from({ length: 32 }, () => 255),
            physicalHead: 1,
          },
        ],
      }).success,
    ).toBe(true)
  })

  it('refuses unknown, duplicate, empty, zero or oversized evidence', () => {
    const tray = (literal: unknown) => ({ field: 'tag_uid', literal })
    const card = (literal: unknown, physicalHead: unknown = 0) => ({
      field: 'CARD_UID',
      literal,
      physicalHead,
    })
    for (const rfidEvidence of [
      { kind: 'observed', identities: [] },
      { kind: 'observed', identities: [tray(CHIP), tray(CHIP)] },
      { kind: 'observed', identities: [tray(CHIP)], extra: 1 },
      { kind: 'observed', identities: [{ ...tray(CHIP), service: 'x' }] },
      { kind: 'observed', identities: [{ field: 'uid', literal: CHIP }] },
      { kind: 'observed', identities: [tray('0'.repeat(16))] },
      { kind: 'observed', identities: [tray('a'.repeat(65))] },
      { kind: 'observed', identities: [tray('abc123')] },
      { kind: 'observed', identities: [tray('04:aa:11:22')] },
      { kind: 'observed', identities: [card([])] },
      { kind: 'observed', identities: [card([0, 0])] },
      { kind: 'observed', identities: [card([256])] },
      { kind: 'observed', identities: [card([1.5])] },
      { kind: 'observed', identities: [card(Array(33).fill(1))] },
      { kind: 'observed', identities: [card('')] },
      { kind: 'observed', identities: [card('f'.repeat(65))] },
      { kind: 'observed', identities: [card('a\u0001b')] },
      { kind: 'observed', identities: [card('\uD800')] },
      { kind: 'observed', identities: [card([1], 4)] },
      { kind: 'observed', identities: [card([1], 31)] },
      { kind: 'observed', identities: [{ field: 'CARD_UID', literal: [1] }] },
      { kind: 'unavailable', reason: 'unknown' },
      { kind: 'unavailable', reason: 'malformed', literal: CHIP },
      { kind: 'other' },
    ])
      expect(PrinterState.safeParse(state({ rfidEvidence })).success).toBe(
        false,
      )
  })

  it('keeps the display tag and SKU semantics unchanged', () => {
    expect(
      PrinterState.safeParse(state({ rfid: { tag: 'x'.repeat(65) } })).success,
    ).toBe(false)
    expect(
      PrinterState.parse(state({ rfid: { sku: 'SKU-1' } })).materials?.[0]
        ?.rfid,
    ).toStrictEqual({ sku: 'SKU-1' })
  })
})
