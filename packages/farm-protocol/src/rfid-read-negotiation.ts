import { z } from 'zod'

export const RFID_OFFERS_PROTOCOL = 'open3dfarm.rfid-offers.v1'
export const RFID_OFFERS_ACCEPT_WIRE = '{"t":"rfid.offers.accept","v":1}'

export const RfidOffersAccept = z.strictObject({
  t: z.literal('rfid.offers.accept'),
  v: z.literal(1),
})
export type RfidOffersAccept = z.infer<typeof RfidOffersAccept>

export function isRfidOffersAcceptWire(wire: unknown): boolean {
  return wire === RFID_OFFERS_ACCEPT_WIRE
}
