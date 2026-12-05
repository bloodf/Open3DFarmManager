import { z } from 'zod'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical.ts'
import { decodeCommandV2 } from '../../../../packages/farm-protocol/src/command-v2.ts'
import { LibraryPrintArgs } from '../../../../packages/farm-protocol/src/control-actions.ts'
import { SignedPauseCapabilityV1 } from '../../../../packages/farm-protocol/src/pause-capability.ts'
import { digestReplayCommandWire } from '../../../../packages/farm-protocol/src/replay-recovery.ts'
import {
  ReplayContext,
  ReplayAttemptBlockedError,
  replaySha256,
  type createReplayAttemptStore,
} from './replay-attempt-store.ts'
import type { PauseCommandOutcome } from '../../../../packages/connector/src/webrtc/pause-control-session.ts'
import type { BeforeCommandHandoff } from './webrtc/pause-command-client.ts'

const principal = ReplayContext.pick({
  account_id: true,
  key_id: true,
  browser_thumbprint: true,
  origin: true,
}).strip()
/** Stable browser identity only. UI and request generations never enter this value. */
export async function deriveReplayIdentityEpoch(
  input: z.infer<typeof principal>,
): Promise<string> {
  const identity = principal.parse(input)
  return 'v1-' + (await replaySha256(canonicalize(identity)))
}
const selection = z.strictObject({
  scope: ReplayContext.omit({ epoch: true }),
  itemId: z.string().uuid(),
  versionId: z.string().uuid(),
  sha256: LibraryPrintArgs.shape.sha256,
  plate: z.number().int().nonnegative().nullable(),
})
export type ReplayAttemptGateSelection = z.infer<typeof selection>
export type ReplayAttemptRefusal =
  | 'replay-attempt-unavailable'
  | 'replay-attempt-blocked'
  | 'replay-attempt-identity-missing'
type Store = Pick<
  ReturnType<typeof createReplayAttemptStore>,
  'prepareReplayHandoff' | 'recordOriginalTransportResult'
>

/** Unmounted preparation adapter. It has no transport, recovery or retry callback. */
export function createReplayAttemptGate(input: {
  selection: ReplayAttemptGateSelection
  store: Store
  now?: () => number
}) {
  // Capture the selection before any asynchronous signing or persistence work.
  const selected = selection.safeParse(input.selection)
  const now = input.now ?? Date.now
  let refusal: ReplayAttemptRefusal | null = null
  const beforeCommandHandoff: BeforeCommandHandoff = async ({
    issued: capability,
    signed,
    wire,
  }) => {
    const decoded = decodeCommandV2(wire)
    if (decoded.action !== 'start_library_print') return
    if (!selected.success) {
      refusal = 'replay-attempt-identity-missing'
      throw new Error(refusal)
    }
    const issued = SignedPauseCapabilityV1.parse(capability)
    const { scope, itemId, versionId, sha256, plate } = selected.data
    const args = LibraryPrintArgs.parse(decoded.args)
    if (
      canonicalize(decoded) !== canonicalize(signed) ||
      Object.entries(scope).some(
        ([key, value]) => Reflect.get(issued, key) !== value,
      ) ||
      decoded.farm_id !== issued.farm_id ||
      decoded.agent_id !== issued.agent_id ||
      decoded.account_id !== issued.account_id ||
      decoded.key_id !== issued.key_id ||
      decoded.assignment_id !== issued.assignment_id ||
      decoded.transport_id !== issued.transport_id ||
      decoded.capability_id !== issued.capability_id ||
      !issued.actions.includes('start_library_print') ||
      args.sha256 !== sha256 ||
      (args.plate ?? null) !== plate
    ) {
      refusal = 'replay-attempt-identity-missing'
      throw new Error(refusal)
    }
    try {
      const context = ReplayContext.parse({
        ...scope,
        epoch: await deriveReplayIdentityEpoch(principal.parse(issued)),
      })
      const attempt = {
        ...scope,
        command_origin: 'browser-v2' as const,
        cmd_id: decoded.cmd_id,
        action: 'start_library_print' as const,
        command_wire_sha256: await digestReplayCommandWire(wire),
      }
      const createdAt = now()
      const prepared = {
        version: 1 as const,
        context,
        attempt,
        itemId,
        versionId,
        sha256,
        plate,
        contextCommitment: await replaySha256(canonicalize(context)),
        createdAt,
        originalOutcome: 'pending' as const,
      }
      const { handle } = await input.store.prepareReplayHandoff(
        prepared,
        createdAt,
      )
      let settlement: Promise<void> | undefined
      return Object.freeze({
        settle(outcome: PauseCommandOutcome) {
          // Capture the first actual result and its time before the store can await.
          settlement ??= input.store.recordOriginalTransportResult({
            context,
            attempt,
            handle,
            result: {
              outcome: outcome === 'rejected' ? 'not-sent' : outcome,
              recordedAt: now(),
            },
          })
          return settlement
        },
      })
    } catch (error) {
      refusal =
        error instanceof ReplayAttemptBlockedError
          ? 'replay-attempt-blocked'
          : 'replay-attempt-unavailable'
      throw error
    }
  }
  return Object.freeze({
    beforeCommandHandoff,
    get refusal() {
      return refusal
    },
  })
}
