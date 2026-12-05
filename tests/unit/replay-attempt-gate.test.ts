import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../packages/farm-protocol/src/canonical'
import {
  encodeCommandV2,
  SignedCommandV2,
} from '../../packages/farm-protocol/src/command-v2'
import { SignedPauseCapabilityV1 } from '../../packages/farm-protocol/src/pause-capability'
import { digestReplayCommandWire } from '../../packages/farm-protocol/src/replay-recovery'
import {
  createReplayAttemptGate,
  deriveReplayIdentityEpoch,
} from '../../apps/farm/app/utils/replay-attempt-gate'
import {
  replaySha256,
  ReplayAttemptBlockedError,
  type ReplayAttempt,
  type createReplayAttemptStore,
} from '../../apps/farm/app/utils/replay-attempt-store'

const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const b64 = 'a'.repeat(42) + 'A'
const scope = {
  account_id: id,
  key_id: id,
  browser_thumbprint: b64,
  origin: 'https://farm.example',
  farm_id: id,
  agent_id: id,
  assignment_id: id,
  printer_key: 'printer-1',
}
const selection = {
  scope,
  itemId: id,
  versionId: other,
  sha256: 'b'.repeat(64),
  plate: null,
}
const issued = SignedPauseCapabilityV1.parse({
  ...scope,
  v: 1,
  purpose: 'pause-authority',
  capability_id: id,
  kid: 'issuer-1',
  issuer: 'farm:issuer',
  audience: 'open3dfarmmanager:pause',
  issued_at: 10,
  expires_at: 30_010,
  role: 'operator',
  transport_id: id,
  browser_public_key: { kty: 'EC', crv: 'P-256', x: b64, y: b64 },
  connector_fingerprint: 'SHA256:' + b64,
  credential_jti: id,
  control_binding_sha256: b64,
  admission_nonce: b64,
  actions: ['start_library_print'],
  signature: 'a'.repeat(85) + 'A',
})
const signed = SignedCommandV2.parse({
  v: 2,
  purpose: 'printer-control',
  cmd_id: id,
  farm_id: id,
  agent_id: id,
  account_id: id,
  key_id: id,
  transport_id: id,
  capability_id: id,
  assignment_id: id,
  action: 'start_library_print',
  args: { sha256: selection.sha256 },
  issued_at: 10,
  expires_at: 5010,
  nonce: 'a'.repeat(21) + 'A',
  sig: 'a'.repeat(85) + 'A',
})
const wire = encodeCommandV2(signed)
function fixture() {
  const prepared: ReplayAttempt[] = []
  const results: Parameters<
    ReturnType<typeof createReplayAttemptStore>['recordOriginalTransportResult']
  >[0][] = []
  let failure: Error | undefined
  let failedSettlement = false
  const store = {
    async prepareReplayHandoff(attempt: ReplayAttempt) {
      if (failure) throw failure
      prepared.push(structuredClone(attempt))
      return { handle: 'x'.repeat(43) }
    },
    async recordOriginalTransportResult(result: (typeof results)[number]) {
      if (failedSettlement) throw new Error('lost persistence')
      results.push(structuredClone(result))
    },
  }
  return {
    store,
    prepared,
    results,
    fail(error: Error) {
      failure = error
    },
    failSettlement() {
      failedSettlement = true
    },
  }
}
describe('unmounted replay attempt gate', () => {
  it('derives the same identity after reload and excludes UI/request generations and printer scope', async () => {
    const epoch = await deriveReplayIdentityEpoch(scope)
    expect(epoch).toBe(
      'v1-' +
        (await replaySha256(
          canonicalize({
            account_id: id,
            key_id: id,
            browser_thumbprint: b64,
            origin: scope.origin,
          }),
        )),
    )
    expect(await deriveReplayIdentityEpoch(structuredClone(scope))).toBe(epoch)
    for (const changed of [
      { ...scope, account_id: other },
      { ...scope, key_id: other },
      { ...scope, browser_thumbprint: 'b'.repeat(42) + 'A' },
      { ...scope, origin: 'https://other.example' },
    ])
      expect(await deriveReplayIdentityEpoch(changed)).not.toBe(epoch)
  })
  it('captures exact selection and wire identity and binds only the first settlement', async () => {
    const f = fixture()
    const selected = structuredClone(selection)
    let now = 20
    const gate = createReplayAttemptGate({
      selection: selected,
      store: f.store,
      now: () => now,
    })
    selected.itemId = other
    selected.scope.printer_key = 'changed'
    const handoff = await gate.beforeCommandHandoff({ issued, signed, wire })
    expect(f.prepared).toEqual([
      {
        version: 1,
        context: { ...scope, epoch: await deriveReplayIdentityEpoch(scope) },
        attempt: {
          ...scope,
          command_origin: 'browser-v2',
          cmd_id: id,
          action: 'start_library_print',
          command_wire_sha256: await digestReplayCommandWire(wire),
        },
        itemId: id,
        versionId: other,
        sha256: selection.sha256,
        plate: null,
        contextCommitment: await replaySha256(
          canonicalize({
            ...scope,
            epoch: await deriveReplayIdentityEpoch(scope),
          }),
        ),
        createdAt: 20,
        originalOutcome: 'pending',
      },
    ])
    expect(canonicalize(f.prepared)).not.toContain(wire)
    expect(handoff).toBeDefined()
    if (!handoff) throw new Error('Missing committed handoff')
    now = 30
    await handoff.settle('outcome-unknown')
    now = 40
    await handoff.settle('applied')
    expect(f.results).toEqual([
      {
        context: f.prepared[0]?.context,
        attempt: f.prepared[0]?.attempt,
        handle: 'x'.repeat(43),
        result: { outcome: 'outcome-unknown', recordedAt: 30 },
      },
    ])
    expect(gate.refusal).toBeNull()
  })
  it('refuses missing real identity and mismatched scope or digest before preparing', async () => {
    const f = fixture()
    for (const selected of [
      { ...selection, itemId: '' },
      { ...selection, versionId: '' },
      { ...selection, scope: { ...scope, assignment_id: other } },
      { ...selection, sha256: 'e'.repeat(64) },
    ]) {
      const gate = createReplayAttemptGate({
        selection: selected,
        store: f.store,
      })
      await expect(
        gate.beforeCommandHandoff({ issued, signed, wire }),
      ).rejects.toThrow()
      expect(gate.refusal).toBe('replay-attempt-identity-missing')
    }
    expect(f.prepared).toEqual([])
  })
  it('does not prepare or settle unrelated controls', async () => {
    const f = fixture()
    const gate = createReplayAttemptGate({ selection, store: f.store })
    const pause = SignedCommandV2.parse({
      ...signed,
      purpose: 'printer-pause',
      action: 'pause',
      args: {},
    })
    expect(
      await gate.beforeCommandHandoff({
        issued,
        signed: pause,
        wire: encodeCommandV2(pause),
      }),
    ).toBeUndefined()
    expect(f.prepared).toEqual([])
    expect(f.results).toEqual([])
  })
  it('never grants a settlement callback after failed commit and retains a failed first persistence', async () => {
    const f = fixture()
    const gate = createReplayAttemptGate({
      selection,
      store: f.store,
      now: () => 20,
    })
    f.fail(new ReplayAttemptBlockedError())
    await expect(
      gate.beforeCommandHandoff({ issued, signed, wire }),
    ).rejects.toThrow()
    expect(gate.refusal).toBe('replay-attempt-blocked')
    expect(f.results).toEqual([])
    const lost = fixture()
    const handoff = await createReplayAttemptGate({
      selection,
      store: lost.store,
      now: () => 20,
    }).beforeCommandHandoff({ issued, signed, wire })
    lost.failSettlement()
    if (!handoff) throw new Error('Missing committed handoff')
    await expect(handoff.settle('applied')).rejects.toThrow('lost persistence')
    await expect(handoff.settle('not-sent')).rejects.toThrow('lost persistence')
    expect(lost.results).toEqual([])
    expect(lost.prepared[0]?.originalOutcome).toBe('pending')
  })
})
