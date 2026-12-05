import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ReplayAttemptRef,
  ReplayRecoveryRequest,
  ReplayRecoveryReply,
  ReplayInspectionReceipt,
  decodeReplayRecoveryRequest,
  decodeReplayRecoveryReply,
  encodeReplayRecoveryRequest,
  encodeReplayRecoveryReply,
  replayRecoveryReplyMatches,
  digestReplayCommandWire,
} from '../../packages/farm-protocol/src/replay-recovery.ts'
import { encodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import { PauseChannelFrame } from '../../packages/farm-protocol/src/pause-channel.ts'
import { ControlArguments } from '../../packages/farm-protocol/src/control-actions.ts'

const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const attempt = {
  command_origin: 'browser-v2',
  cmd_id: id,
  farm_id: id,
  agent_id: id,
  assignment_id: id,
  account_id: 'account-a',
  key_id: id,
  browser_thumbprint: 'A'.repeat(43),
  origin: 'https://farm.example',
  printer_key: 'printer-a',
  action: 'start_library_print',
  command_wire_sha256: 'a'.repeat(64),
} as const
const read = {
  v: 1,
  t: 'control.recovery-read',
  request_id: id,
  transport_id: id,
  seq: 1,
  attempt,
} as const
const inspect = {
  ...read,
  t: 'control.recovery-inspect',
  inspection_id: other,
  declaration: 'printer-checked',
} as const
const receipt = {
  inspection_id: other,
  attempt,
  inspected_at: 30,
  declaration: 'printer-checked',
  original_outcome: 'outcome-unknown',
  hold: 'released',
} as const
const evidence = {
  outcome: 'outcome-unknown',
  claimed_at: 10,
  finished_at: 20,
} as const
const readReply = {
  ...read,
  t: 'control.recovery-result',
  result: { status: 'evidence', evidence, inspection: null },
} as const
const inspectedReply = {
  v: 1,
  t: 'control.recovery-inspection-result',
  request_id: id,
  transport_id: id,
  seq: 1,
  attempt,
  inspection_id: other,
  result: { status: 'recorded', receipt },
} as const

describe('inactive exact replay recovery contracts', () => {
  it('round trips separate read and inspection requests and replies', () => {
    for (const request of [read, inspect]) {
      expect(
        decodeReplayRecoveryRequest(encodeReplayRecoveryRequest(request)),
      ).toEqual(request)
    }
    for (const reply of [readReply, inspectedReply]) {
      expect(
        decodeReplayRecoveryReply(encodeReplayRecoveryReply(reply)),
      ).toEqual(reply)
    }
    expect(replayRecoveryReplyMatches(read, readReply)).toBe(true)
    expect(replayRecoveryReplyMatches(inspect, inspectedReply)).toBe(true)
    expect(replayRecoveryReplyMatches(read, inspectedReply)).toBe(false)
    expect(replayRecoveryReplyMatches(inspect, readReply)).toBe(false)
  })

  it('rejects unknown fields at every request and reply boundary', () => {
    for (const field of [
      'role',
      'capability',
      'wire',
      'resend',
      'history',
      'send_allowed',
    ]) {
      expect(
        ReplayRecoveryRequest.safeParse({ ...read, [field]: true }).success,
      ).toBe(false)
      expect(
        ReplayAttemptRef.safeParse({ ...attempt, [field]: true }).success,
      ).toBe(false)
      expect(
        ReplayRecoveryReply.safeParse({ ...readReply, [field]: true }).success,
      ).toBe(false)
      expect(
        ReplayInspectionReceipt.safeParse({ ...receipt, [field]: true })
          .success,
      ).toBe(false)
    }
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: { ...readReply.result, extra: 1 },
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: { ...readReply.result, evidence: { ...evidence, extra: 1 } },
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryRequest.safeParse({ ...inspect, declaration: 'send-again' })
        .success,
    ).toBe(false)
  })

  it('bounds wire by UTF-8 bytes and rejects duplicate keys and malformed values', () => {
    const wire = encodeReplayRecoveryRequest(read)
    expect(decodeReplayRecoveryRequest(wire.padEnd(4096, ' '))).toEqual(read)
    expect(() => decodeReplayRecoveryRequest(wire.padEnd(4097, ' '))).toThrow()
    expect(() =>
      decodeReplayRecoveryReply(
        encodeReplayRecoveryReply(readReply).padEnd(4097, ' '),
      ),
    ).toThrow()
    expect(() =>
      decodeReplayRecoveryRequest(wire.replace('"v":1', '"v":1,"v":1')),
    ).toThrow()
    expect(() => decodeReplayRecoveryRequest(null)).toThrow()
    expect(() => decodeReplayRecoveryReply('{}')).toThrow()
    expect(ReplayRecoveryRequest.safeParse({ ...read, seq: 256 }).success).toBe(
      false,
    )
    expect(ReplayRecoveryRequest.safeParse({ ...read, seq: -1 }).success).toBe(
      false,
    )
    expect(
      ReplayRecoveryRequest.safeParse({
        ...read,
        attempt: { ...attempt, cmd_id: 'invalid' },
      }).success,
    ).toBe(false)
    expect(
      ReplayAttemptRef.safeParse({ ...attempt, command_origin: 'api' }).success,
    ).toBe(false)
    expect(
      ReplayAttemptRef.safeParse({
        ...attempt,
        command_wire_sha256: 'A'.repeat(64),
      }).success,
    ).toBe(false)
    // Oversized object input also fails schema validation before encoding.
    const oversized = {
      ...read,
      attempt: {
        ...attempt,
        account_id: '\\'.repeat(1000),
        printer_key: '\\'.repeat(128),
      },
    }
    expect(ReplayRecoveryRequest.safeParse(oversized).success).toBe(false)
    expect(() =>
      decodeReplayRecoveryRequest(wire.replace('printer-a', 'é'.repeat(2000))),
    ).toThrow()
  })

  it('requires every original binding and fresh request correlation to match', () => {
    const replacements = {
      cmd_id: other,
      farm_id: other,
      agent_id: other,
      assignment_id: other,
      account_id: 'account-b',
      key_id: other,
      browser_thumbprint: 'B'.repeat(42) + 'A',
      origin: 'https://other.example',
      printer_key: 'printer-b',
      command_wire_sha256: 'b'.repeat(64),
    }
    for (const [key, value] of Object.entries(replacements)) {
      expect(
        replayRecoveryReplyMatches(read, {
          ...readReply,
          attempt: { ...attempt, [key]: value },
        }),
      ).toBe(false)
    }
    for (const [key, value] of Object.entries({
      request_id: other,
      transport_id: other,
      seq: 2,
    })) {
      expect(
        replayRecoveryReplyMatches(read, { ...readReply, [key]: value }),
      ).toBe(false)
    }
    expect(
      replayRecoveryReplyMatches(inspect, {
        ...inspectedReply,
        inspection_id: id,
      }),
    ).toBe(false)
    expect(replayRecoveryReplyMatches({}, readReply)).toBe(false)
  })

  it('keeps terminal outcome evidence distinct from a committed inspection', () => {
    for (const outcome of ['not-sent', 'applied', 'outcome-unknown']) {
      const reply = {
        ...readReply,
        result: { ...readReply.result, evidence: { ...evidence, outcome } },
      }
      const unfinished = {
        ...readReply,
        result: {
          ...readReply.result,
          evidence: { ...evidence, finished_at: null },
        },
      }
      expect(ReplayRecoveryReply.safeParse(unfinished).success).toBe(true)
      expect(
        ReplayRecoveryReply.safeParse({
          ...unfinished,
          result: { ...unfinished.result, inspection: receipt },
        }).success,
      ).toBe(false)
      expect(
        ReplayRecoveryReply.safeParse({
          ...unfinished,
          result: {
            ...unfinished.result,
            evidence: { ...unfinished.result.evidence, outcome: 'applied' },
          },
        }).success,
      ).toBe(false)
      expect(ReplayRecoveryReply.safeParse(reply).success).toBe(true)
      expect(
        ReplayRecoveryReply.safeParse({
          ...reply,
          result: { ...reply.result, inspection: receipt },
        }).success,
      ).toBe(outcome === 'outcome-unknown')
    }
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: {
          ...readReply.result,
          evidence: { ...evidence, outcome: 'write-started' },
        },
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: {
          ...readReply.result,
          evidence: { ...evidence, finished_at: 9 },
        },
      }).success,
    ).toBe(false)
    expect(
      ReplayInspectionReceipt.safeParse({
        ...receipt,
        original_outcome: 'applied',
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryReply.safeParse({
        ...inspectedReply,
        result: {
          status: 'recorded',
          receipt: { ...receipt, attempt: { ...attempt, cmd_id: other } },
        },
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: {
          ...readReply.result,
          inspection: { ...receipt, inspected_at: 19 },
        },
      }).success,
    ).toBe(false)
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: { status: 'unavailable' },
      }).success,
    ).toBe(true)
    expect(
      ReplayRecoveryReply.safeParse({
        ...readReply,
        result: { status: 'unavailable', reason: 'foreign-row-exists' },
      }).success,
    ).toBe(false)
  })

  it('requires explicit original provenance rather than legacy inference', () => {
    for (const field of [
      'command_origin',
      'origin',
      'browser_thumbprint',
      'command_wire_sha256',
      'account_id',
      'key_id',
    ]) {
      const legacy = { ...attempt }
      expect(
        ReplayAttemptRef.safeParse(
          Object.fromEntries(
            Object.entries(legacy).filter(([key]) => key !== field),
          ),
        ).success,
      ).toBe(false)
    }
  })

  it('never makes recovery a live frame or a legacy clear_hold argument', () => {
    for (const frame of [read, inspect, readReply, inspectedReply]) {
      expect(PauseChannelFrame.safeParse(frame).success).toBe(false)
    }
    expect(
      ControlArguments.safeParse({ action: 'clear_hold', args: {} }).success,
    ).toBe(true)
    expect(
      ControlArguments.safeParse({ action: 'clear_hold', args: { attempt } })
        .success,
    ).toBe(false)
    expect(
      ControlArguments.safeParse({
        action: 'start_library_print',
        args: { sha256: 'a'.repeat(64) },
      }).success,
    ).toBe(true)
  })

  it('hashes the original exact signed wire bytes, including its signature', async () => {
    const command = {
      v: 2,
      purpose: 'printer-control',
      cmd_id: id,
      farm_id: id,
      agent_id: id,
      account_id: 'account-a',
      key_id: id,
      transport_id: id,
      capability_id: id,
      assignment_id: id,
      action: 'start_library_print',
      args: { sha256: 'a'.repeat(64) },
      issued_at: 10,
      expires_at: 20,
      nonce: 'A'.repeat(22),
      sig: 'A'.repeat(86),
    }
    const wire = encodeCommandV2(command)
    expect(await digestReplayCommandWire(wire)).toBe(
      createHash('sha256').update(wire, 'utf8').digest('hex'),
    )
    expect(await digestReplayCommandWire(wire)).not.toBe(command.args.sha256)
    expect(
      await digestReplayCommandWire(
        encodeCommandV2({ ...command, sig: 'B'.repeat(85) + 'A' }),
      ),
    ).not.toBe(await digestReplayCommandWire(wire))
    await expect(digestReplayCommandWire(wire + ' ')).rejects.toThrow()
    await expect(
      digestReplayCommandWire(
        encodeCommandV2({ ...command, action: 'clear_hold', args: {} }),
      ),
    ).rejects.toThrow()
  })
})
