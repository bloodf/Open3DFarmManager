import { describe, expect, test } from 'vitest'
import {
  RfidDeliveryOffer,
  SpoolInventory,
  StatusMessage,
  parseStatusMessageTolerant,
} from '../../packages/farm-protocol/src/index.ts'
import { boundRtcApplicationFrame } from '../../packages/connector/src/webrtc/rtc-proof-inbox.ts'
import { validatedStatusMessage } from '../../packages/connector/src/webrtc/readonly-session.ts'

const assignmentId = '22222222-2222-4222-8222-222222222222'
const serviceId = '11111111-1111-4111-8111-111111111111'
const row = {
  spoolId: 9,
  name: 'Azul 9',
  material: 'PLA',
  colorHex: '336699',
  remainingGrams: 250,
  location: null,
  archived: false,
}
const offer = {
  offerId: '44444444-4444-4444-8444-444444444444',
  assignmentId,
  printerKey: 'printer-a',
  slot: 'ams:0:1',
  observedAt: 1_800_000_001_000,
  row,
}
const inventory = {
  observedAt: 1_800_000_000_000,
  stale: false,
  total: 9,
  serviceId,
  spools: [],
  rfidOffers: [offer],
}
const printer = {
  printerKey: 'printer-a',
  state: 'idle' as const,
  observedAt: 1,
  progress: 0,
}
const refs = [{ assignmentId, agentId: serviceId, printerKey: 'printer-a' }]
const packet = {
  t: 'snapshot' as const,
  seq: 1,
  printers: [printer],
  inventory,
}

describe('RFID delivery protocol', () => {
  test('round trips a complete row in an actual status packet and preserves legacy shape', () => {
    expect(
      validatedStatusMessage(JSON.parse(JSON.stringify(packet)), refs),
    ).toEqual(packet)
    expect(RfidDeliveryOffer.parse(offer)).toEqual(offer)
    const legacy = { observedAt: 1, stale: false, total: 0, spools: [] }
    expect(SpoolInventory.parse(legacy)).toEqual(legacy)
    expect(SpoolInventory.parse({ ...legacy, rfidOffers: [] })).toEqual({
      ...legacy,
      rfidOffers: [],
    })
  })

  test.each([
    { ...offer, offerId: 'bad' },
    { ...offer, assignmentId: 'bad' },
    { ...offer, printerKey: '\u0000' },
    { ...offer, printerKey: '\ud800' },
    { ...offer, slot: '' },
    { ...offer, slot: '__proto__' },
    { ...offer, slot: '1' },
    { ...offer, slot: 'x'.repeat(33) },
    { ...offer, observedAt: Number.MAX_SAFE_INTEGER + 1 },
    { ...offer, observedAt: -1 },
    { ...offer, extra: 'raw' },
    { ...offer, row: { ...row, spoolId: undefined } },
    { ...offer, row: { ...row, spoolId: 0 } },
    { ...offer, row: { ...row, spoolId: Number.MAX_SAFE_INTEGER + 1 } },
    { ...offer, row: { ...row, archived: true } },
    { ...offer, row: { ...row, tag: 'raw' } },
  ])('rejects invalid offer %#', (bad) => {
    expect(RfidDeliveryOffer.safeParse(bad).success).toBe(false)
    expect(
      StatusMessage.safeParse({
        ...packet,
        inventory: { ...inventory, rfidOffers: [bad] },
      }).success,
    ).toBe(false)
  })

  test('keeps literal slots and rejects duplicate identities, stale and unscoped offers', () => {
    expect(RfidDeliveryOffer.parse({ ...offer, slot: 'ams:01' }).slot).toBe(
      'ams:01',
    )
    const second = { ...offer, offerId: '55555555-5555-4555-8555-555555555555' }
    for (const bad of [
      { ...inventory, serviceId: undefined },
      { ...inventory, stale: true },
      { ...inventory, rfidOffers: [offer, offer] },
      { ...inventory, rfidOffers: [offer, second] },
      {
        ...inventory,
        rfidOffers: Array.from({ length: 17 }, (_, i) => ({
          ...second,
          slot: `slot:${i}`,
        })),
      },
      { ...inventory, spools: Array(9).fill(row) },
    ])
      expect(SpoolInventory.safeParse(bad).success).toBe(false)
    const badPacket = { ...packet, inventory: { ...inventory, stale: true } }
    expect(parseStatusMessageTolerant(badPacket)).toMatchObject({
      success: true,
      data: { t: 'snapshot', printers: [printer] },
    })
    const result = parseStatusMessageTolerant(badPacket)
    expect(result.success && result.data.inventory).toBeUndefined()
  })

  test('accepts bounded prefixes as DTOs but enforces the whole packet limit', () => {
    const offers = Array.from({ length: 16 }, (_, i) => ({
      ...offer,
      offerId: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
      slot: `ams:${i}`,
    }))
    expect(
      SpoolInventory.safeParse({ ...inventory, rfidOffers: offers }).success,
    ).toBe(true)
    expect(() =>
      validatedStatusMessage(
        { ...packet, inventory: { ...inventory, rfidOffers: offers } },
        refs,
      ),
    ).toThrow()
    expect(
      validatedStatusMessage(
        {
          ...packet,
          inventory: { ...inventory, rfidOffers: offers.slice(0, 2) },
        },
        refs,
      ).inventory?.rfidOffers,
    ).toHaveLength(2)
  })
  test('enforces 2048 units and UTF-8 bytes on serialized frames', () => {
    const json = JSON.stringify(packet)
    const boundary = json + ' '.repeat(2048 - json.length)
    expect(
      StatusMessage.parse(JSON.parse(boundRtcApplicationFrame(boundary))),
    ).toEqual(packet)
    expect(() => boundRtcApplicationFrame(boundary + ' ')).toThrow()
    const unicodeJson = JSON.stringify({
      ...packet,
      inventory: {
        ...inventory,
        rfidOffers: [{ ...offer, row: { ...row, name: 'é' } }],
      },
    })
    const byteBoundary =
      unicodeJson +
      ' '.repeat(2048 - new TextEncoder().encode(unicodeJson).length)
    expect(
      StatusMessage.parse(JSON.parse(boundRtcApplicationFrame(byteBoundary))),
    ).toEqual({
      ...packet,
      inventory: {
        ...inventory,
        rfidOffers: [{ ...offer, row: { ...row, name: 'é' } }],
      },
    })
    expect(() => boundRtcApplicationFrame(byteBoundary + ' ')).toThrow()
  })
})
