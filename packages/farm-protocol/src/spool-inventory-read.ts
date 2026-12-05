// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import { BrowserDeviceUuid } from './browser-device-proof.ts'
import { RtcAssignmentRef } from './rtc-assignment-set.ts'
import { SpoolSummary } from './inventory.ts'
import { parseBoundedJson } from './json.ts'

export const SPOOL_READ_FRAME_LIMIT = 2048
export const SpoolReadScope = z.strictObject({
  farmId: BrowserDeviceUuid,
  agentId: BrowserDeviceUuid,
  assignmentId: BrowserDeviceUuid,
  printerKey: RtcAssignmentRef.shape.printerKey,
  serviceId: BrowserDeviceUuid,
})
export const SpoolReadRow = SpoolSummary.extend({
  spoolId: z.number().int().positive().safe(),
})
export type SpoolReadRow = z.infer<typeof SpoolReadRow>
export const SpoolReadSearch = z
  .string()
  .max(64)
  .refine(
    (value) =>
      value === value.trim() &&
      value === value.normalize('NFC') &&
      !/[\p{Cc}\p{Cs}]/u.test(value) &&
      new TextEncoder().encode(value).length <= 256,
  )
const cursor = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const envelope = {
  v: z.literal(1),
  requestId: BrowserDeviceUuid,
  ...SpoolReadScope.shape,
}
const request = { ...envelope, t: z.literal('spool.read') }
const bounded = (value: unknown) => {
  const wire = JSON.stringify(value)
  return (
    wire.length <= SPOOL_READ_FRAME_LIMIT &&
    new TextEncoder().encode(wire).length <= SPOOL_READ_FRAME_LIMIT
  )
}
export const SpoolInventoryReadRequest = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...request,
      kind: z.literal('page'),
      search: SpoolReadSearch,
      cursor: cursor.nullable(),
      limit: z.number().int().min(1).max(2),
    }),
    z.strictObject({
      ...request,
      kind: z.literal('row'),
      spoolId: z.number().int().positive().safe(),
    }),
  ])
  .refine(bounded)
const interval = {
  observedFrom: z.number().int().nonnegative().safe(),
  observedTo: z.number().int().nonnegative().safe(),
}
export const SpoolReadErrorReason = z.enum([
  'unsupported',
  'unavailable',
  'scope-changed',
  'service-changed',
  'expired',
  'invalid-cursor',
  'too-large',
  'busy',
])
const result = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('page'),
      ...interval,
      rows: z.array(SpoolReadRow).max(2),
      nextCursor: cursor.nullable(),
    }),
    z.strictObject({
      kind: z.literal('row'),
      ...interval,
      row: SpoolReadRow.nullable(),
    }),
    z.strictObject({ kind: z.literal('error'), reason: SpoolReadErrorReason }),
  ])
  .refine(
    (value) => value.kind === 'error' || value.observedTo >= value.observedFrom,
  )
export const SpoolInventoryReadReply = z
  .strictObject({ ...envelope, t: z.literal('spool.read.result'), result })
  .refine(bounded)
export type SpoolInventoryReadRequest = z.infer<
  typeof SpoolInventoryReadRequest
>
export type SpoolInventoryReadReply = z.infer<typeof SpoolInventoryReadReply>
export function parseSpoolInventoryReadRequest(wire: string) {
  return SpoolInventoryReadRequest.parse(
    parseBoundedJson(wire, {
      maxBytes: 2048,
      maxStringChars: 2048,
      maxDepth: 4,
      maxValues: 64,
    }),
  )
}
export function parseSpoolInventoryReadReply(wire: string) {
  return SpoolInventoryReadReply.parse(
    parseBoundedJson(wire, {
      maxBytes: 2048,
      maxStringChars: 2048,
      maxDepth: 5,
      maxValues: 128,
    }),
  )
}
/** Row comparison is review evidence only; it grants no confirmation or write authority. */
export function compareSpoolReadReview(
  reviewed: SpoolReadRow,
  current: SpoolReadRow | null,
): 'absent' | 'archived' | 'changed' | 'equal' {
  if (!current) return 'absent'
  if (current.archived) return 'archived'
  return Object.keys(SpoolReadRow.shape).every(
    (key) => Reflect.get(reviewed, key) === Reflect.get(current, key),
  )
    ? 'equal'
    : 'changed'
}
