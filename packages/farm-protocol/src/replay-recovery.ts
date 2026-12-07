import { z } from 'zod'
import { canonicalize } from './canonical.ts'
import { SignedCommandV2, decodeCommandV2 } from './command-v2.ts'
import { ControlSessionBinding } from './control-session-binding.ts'
import { PauseCapabilityV1 } from './pause-capability.ts'
import {
  type PauseChannelFrame,
  MAX_PAUSE_CHANNEL_SEQUENCE,
} from './pause-channel.ts'
import { parseBoundedJson } from './json.ts'

/** Inactive foundation. Parsing and correlation grant no authority or send permission. */
export const MAX_REPLAY_RECOVERY_WIRE_BYTES = 4096
const time = SignedCommandV2.shape.issued_at
const uuid = SignedCommandV2.shape.cmd_id
const wireDigest = z.string().regex(/^[0-9a-f]{64}$/)

/** Assertions to match against verified session and journal provenance, never authority. */
export const ReplayAttemptRef = z.strictObject({
  command_origin: z.literal('browser-v2'),
  cmd_id: uuid,
  farm_id: SignedCommandV2.shape.farm_id,
  agent_id: SignedCommandV2.shape.agent_id,
  assignment_id: SignedCommandV2.shape.assignment_id,
  account_id: SignedCommandV2.shape.account_id,
  key_id: SignedCommandV2.shape.key_id,
  browser_thumbprint: ControlSessionBinding.shape.browser_thumbprint,
  origin: ControlSessionBinding.shape.origin,
  printer_key: PauseCapabilityV1.shape.printer_key,
  action: z.literal('start_library_print'),
  command_wire_sha256: wireDigest,
})
export type ReplayAttemptRef = z.infer<typeof ReplayAttemptRef>

const correlation = {
  v: z.literal(1),
  request_id: uuid,
  transport_id: SignedCommandV2.shape.transport_id,
  seq: z.number().int().min(0).max(MAX_PAUSE_CHANNEL_SEQUENCE),
  attempt: ReplayAttemptRef,
}
const declaration = z.literal('printer-checked')
const fitsWire = (value: unknown) =>
  new TextEncoder().encode(canonicalize(value)).byteLength <=
  MAX_REPLAY_RECOVERY_WIRE_BYTES

/** Fresh verified start_library_print for reads; OWNER/ADMIN clear_hold for inspection. */
export const ReplayRecoveryRequest = z
  .discriminatedUnion('t', [
    z.strictObject({ ...correlation, t: z.literal('control.recovery-read') }),
    z.strictObject({
      ...correlation,
      t: z.literal('control.recovery-inspect'),
      inspection_id: uuid,
      declaration,
    }),
  ])
  .refine(fitsWire, 'Recovery frame exceeds 4096 bytes')
export type ReplayRecoveryRequest = z.infer<typeof ReplayRecoveryRequest>

// The journal normalizes claimed/write-started rows to unknown, with no finish time.
const terminalOutcome = z.enum(['not-sent', 'applied'] satisfies Exclude<
  Extract<PauseChannelFrame, { t: 'control.result' }>['outcome'],
  'rejected' | 'outcome-unknown'
>[])
export const ReplayOutcomeEvidence = z
  .discriminatedUnion('outcome', [
    z.strictObject({
      outcome: terminalOutcome,
      claimed_at: time,
      finished_at: time,
    }),
    z.strictObject({
      outcome: z.literal('outcome-unknown'),
      claimed_at: time,
      finished_at: time.nullable(),
    }),
  ])
  .refine(
    (value) =>
      value.finished_at === null || value.finished_at >= value.claimed_at,
  )
export type ReplayOutcomeEvidence = z.infer<typeof ReplayOutcomeEvidence>

/** Separate committed inspection evidence. It never rewrites the original outcome. */
export const ReplayInspectionReceipt = z.strictObject({
  inspection_id: uuid,
  attempt: ReplayAttemptRef,
  inspected_at: time,
  declaration,
  original_outcome: z.literal('outcome-unknown'),
  hold: z.literal('released'),
})
export type ReplayInspectionReceipt = z.infer<typeof ReplayInspectionReceipt>
const unavailable = z.strictObject({ status: z.literal('unavailable') })
const readResult = z.discriminatedUnion('status', [
  unavailable,
  z.strictObject({
    status: z.literal('evidence'),
    evidence: ReplayOutcomeEvidence,
    inspection: ReplayInspectionReceipt.nullable(),
  }),
])
const inspectionResult = z.discriminatedUnion('status', [
  unavailable,
  z.strictObject({
    status: z.literal('recorded'),
    receipt: ReplayInspectionReceipt,
  }),
])
const sameAttempt = (left: ReplayAttemptRef, right: ReplayAttemptRef) =>
  canonicalize(left) === canonicalize(right)

/** All denial, absence, legacy provenance and storage failures share unavailable. */
export const ReplayRecoveryReply = z
  .discriminatedUnion('t', [
    z.strictObject({
      ...correlation,
      t: z.literal('control.recovery-result'),
      result: readResult,
    }),
    z.strictObject({
      ...correlation,
      t: z.literal('control.recovery-inspection-result'),
      inspection_id: uuid,
      result: inspectionResult,
    }),
  ])
  .refine((reply) => {
    if (reply.t === 'control.recovery-result') {
      if (reply.result.status === 'unavailable' || !reply.result.inspection)
        return true
      return (
        reply.result.evidence.outcome === 'outcome-unknown' &&
        reply.result.evidence.finished_at !== null &&
        sameAttempt(reply.attempt, reply.result.inspection.attempt) &&
        reply.result.inspection.inspected_at >=
          reply.result.evidence.finished_at
      )
    }
    return (
      reply.result.status === 'unavailable' ||
      (reply.inspection_id === reply.result.receipt.inspection_id &&
        sameAttempt(reply.attempt, reply.result.receipt.attempt))
    )
  }, 'Inspection must match the original unknown attempt')
  .refine(fitsWire, 'Recovery frame exceeds 4096 bytes')
export type ReplayRecoveryReply = z.infer<typeof ReplayRecoveryReply>

function readWire(wire: unknown): unknown {
  if (typeof wire !== 'string') throw new Error('Expected recovery wire string')
  return parseBoundedJson(wire, {
    maxBytes: MAX_REPLAY_RECOVERY_WIRE_BYTES,
    maxDepth: 8,
    maxValues: 128,
    maxStringChars: 1024,
  })
}
export function decodeReplayRecoveryRequest(
  wire: unknown,
): ReplayRecoveryRequest {
  return ReplayRecoveryRequest.parse(readWire(wire))
}
export function decodeReplayRecoveryReply(wire: unknown): ReplayRecoveryReply {
  return ReplayRecoveryReply.parse(readWire(wire))
}
export function encodeReplayRecoveryRequest(value: unknown): string {
  return canonicalize(ReplayRecoveryRequest.parse(value))
}
export function encodeReplayRecoveryReply(value: unknown): string {
  return canonicalize(ReplayRecoveryReply.parse(value))
}

/** Shape correlation only. Caller must still verify the current authenticated peer. */
export function replayRecoveryReplyMatches(
  request: unknown,
  reply: unknown,
): boolean {
  const pending = ReplayRecoveryRequest.safeParse(request)
  const received = ReplayRecoveryReply.safeParse(reply)
  if (!pending.success || !received.success) return false
  const left = pending.data
  const right = received.data
  if (
    left.request_id !== right.request_id ||
    left.transport_id !== right.transport_id ||
    left.seq !== right.seq ||
    !sameAttempt(left.attempt, right.attempt)
  )
    return false
  return left.t === 'control.recovery-read'
    ? right.t === 'control.recovery-result'
    : right.t === 'control.recovery-inspection-result' &&
        left.inspection_id === right.inspection_id
}

/** Hash original signed wire UTF-8 bytes, never reconstructed args or a source hash. */
export async function digestReplayCommandWire(wire: string): Promise<string> {
  if (decodeCommandV2(wire).action !== 'start_library_print')
    throw new Error('Expected original library print command')
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(wire),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
