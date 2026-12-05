import { describe, expect, test } from 'vitest'
import {
  RFID_OFFERS_ACCEPT_WIRE,
  RFID_OFFERS_PROTOCOL,
  RfidOffersAccept,
  StatusMessage,
  CommandAck,
  isRfidOffersAcceptWire,
} from '../../packages/farm-protocol/src/index.ts'

describe('RFID read negotiation contract', () => {
  test('exports the exact UTF-8 protocol and acceptance literals', () => {
    expect(RFID_OFFERS_PROTOCOL).toBe('open3dfarm.rfid-offers.v1')
    expect(Buffer.byteLength(RFID_OFFERS_PROTOCOL, 'utf8')).toBe(25)
    expect(RFID_OFFERS_ACCEPT_WIRE).toBe('{"t":"rfid.offers.accept","v":1}')
    expect(Buffer.byteLength(RFID_OFFERS_ACCEPT_WIRE, 'utf8')).toBe(32)
    expect(RfidOffersAccept.parse(JSON.parse(RFID_OFFERS_ACCEPT_WIRE))).toEqual(
      {
        t: 'rfid.offers.accept',
        v: 1,
      },
    )
  })

  test('rejects invalid DTOs without stripping fields', () => {
    for (const value of [
      {},
      { t: 'rfid.offers.accept', v: 0 },
      { t: 'rfid.offers.accept', v: 2 },
      { t: 'rfid.offers.unknown', v: 1 },
      { t: 'rfid.offers.accept', v: '1' },
      { t: 'rfid.offers.accept', v: 1, extra: true },
      null,
    ]) {
      expect(RfidOffersAccept.safeParse(value).success).toBe(false)
    }
  })

  test('recognizes only the exact wire bytes', () => {
    expect(isRfidOffersAcceptWire(RFID_OFFERS_ACCEPT_WIRE)).toBe(true)
    for (const wire of [
      '',
      '{}',
      '{"t":"rfid.offers.accept","v":0}',
      '{"t":"rfid.offers.accept","v":2}',
      '{"t":"rfid.offers.unknown","v":1}',
      '{"t":"rfid.offers.accept","v":1,"extra":true}',
      '{"v":1,"t":"rfid.offers.accept"}',
      '{ "t":"rfid.offers.accept","v":1}',
      `${RFID_OFFERS_ACCEPT_WIRE}\n`,
      '{"t":"rfid.offers.accept","v":1',
      { t: 'rfid.offers.accept', v: 1 },
      null,
    ]) {
      expect(isRfidOffersAcceptWire(wire)).toBe(false)
    }
  })

  test('existing status and command acknowledgment schemas remain strict', () => {
    const status = { t: 'snapshot', seq: 1, printers: [] }
    const ack = {
      t: 'ack',
      cmd_id: '11111111-1111-4111-8111-111111111111',
      ok: true,
    }
    expect(StatusMessage.parse(status)).toEqual(status)
    expect(CommandAck.parse(ack)).toEqual(ack)
    expect(StatusMessage.safeParse({ ...status, rfid: true }).success).toBe(
      false,
    )
    expect(CommandAck.safeParse({ ...ack, rfid: true }).success).toBe(false)
  })
})
