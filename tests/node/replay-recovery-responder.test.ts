import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  controlBindingHash,
  encodeControlProof,
  signControlSessionProof,
} from '../../packages/farm-protocol/src/control-session-binding.ts'
import { encodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import {
  encodePauseAdmissionProof,
  encodePauseCapability,
  signPauseAdmissionProof,
  signPauseCapability,
} from '../../packages/farm-protocol/src/pause-capability.ts'
import {
  decodeReplayRecoveryReply,
  encodeReplayRecoveryRequest,
} from '../../packages/farm-protocol/src/replay-recovery.ts'
import { createPauseCapabilityVerifier } from '../../packages/connector/src/auth/pause-capability.ts'
import {
  claimCommand,
  finishCommand,
  hasUncertainHold,
  markWriteStarted,
  openGuardedJournal,
  readCommandOutcome,
  readOriginalBrowserProvenance,
} from '../../packages/connector/src/control/command-journal.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import type { QuiescentWriter } from '../../packages/connector/src/control/attempt-writer-registry.ts'
import { createReplayRecoveryResponder } from '../../packages/connector/src/webrtc/replay-recovery-responder.ts'

const ORIGIN = 'https://farm.example'
const AUDIENCE = 'open3dfarmmanager:pause'
const PRINTER_KEY = 'printer-a'
const ISSUER = 'farm:issuer'
const KID = 'issuer-1'

/**
 * Everything here is real: a guarded journal, a real capability verifier and a
 * capability that verifier admitted. Nothing fabricates a role, a capability or
 * a provider, and no driver or command receiver exists in this fixture.
 */
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'recovery-responder-'))
  let now = 1000
  const digest = () => randomBytes(32).toString('base64url')
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  const { publicKey, thumbprint } = await validateBrowserDevicePublicKey({
    kty,
    crv,
    x,
    y,
  })
  const issuer = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const connector = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  const ids = {
    farm: randomUUID(),
    agent: randomUUID(),
    assignment: randomUUID(),
    key: randomUUID(),
    transport: randomUUID(),
    capability: randomUUID(),
    credential: randomUUID(),
  }
  const account = 'original-account'
  const binding = {
    v: 1 as const,
    purpose: 'pause-rtc' as const,
    transport_id: ids.transport,
    farm_id: ids.farm,
    agent_id: ids.agent,
    account_id: account,
    key_id: ids.key,
    assignment_id: ids.assignment,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_public_key_spki: spki.toString('base64url'),
    connector_fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
    credential_jti: ids.credential,
    origin: ORIGIN,
    audience: AUDIENCE,
    browser_nonce: digest(),
    connector_nonce: digest(),
    issued_at: 1000,
    expires_at: 30_000,
    offer_sha256: digest(),
    answer_sha256: digest(),
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  }
  const bindingHash = await controlBindingHash(binding)
  const capabilityBase = {
    v: 1 as const,
    purpose: 'pause-authority' as const,
    capability_id: ids.capability,
    kid: KID,
    issuer: ISSUER,
    audience: AUDIENCE,
    origin: ORIGIN,
    issued_at: 1000,
    expires_at: 30_000,
    account_id: account,
    role: 'admin' as 'admin' | 'operator' | 'owner',
    farm_id: ids.farm,
    agent_id: ids.agent,
    key_id: ids.key,
    assignment_id: ids.assignment,
    transport_id: ids.transport,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_fingerprint: binding.connector_fingerprint,
    credential_jti: ids.credential,
    printer_key: PRINTER_KEY,
    control_binding_sha256: bindingHash,
    admission_nonce: '',
    actions: ['start_library_print', 'clear_hold'] as (
      'start_library_print' | 'clear_hold'
    )[],
  }
  const challengeBase = {
    v: 1 as const,
    purpose: 'pause-admission' as const,
    challenge_id: randomUUID(),
    farm_id: ids.farm,
    agent_id: ids.agent,
    key_id: ids.key,
    assignment_id: ids.assignment,
    transport_id: ids.transport,
    account_id: account,
    browser_thumbprint: thumbprint,
    origin: ORIGIN,
    audience: AUDIENCE,
    control_binding_sha256: bindingHash,
    admission_nonce: '',
    issued_at: 1000,
    expires_at: 8000,
  }
  const verifier = createPauseCapabilityVerifier({
    issuers: [{ issuer: ISSUER, kid: KID, publicKey: issuer.publicKey }],
    clock: { wallNow: () => now, monotonicNow: () => now },
  })
  const bindings = createPrinterBindingRegistry({
    allowedOrigins: ['http://127.0.0.1:7125'],
  })
  const printerBinding = bindings.provision({
    assignment_id: ids.assignment,
    farm_id: ids.farm,
    agent_id: ids.agent,
    printer_key: PRINTER_KEY,
    moonraker_origin: 'http://127.0.0.1:7125',
  })
  const peer = verifier.createPeer(1)
  const guard = openGuardedJournal({ directory, clock: () => now })
  const command = {
    v: 2 as const,
    purpose: 'printer-control' as const,
    cmd_id: randomUUID(),
    farm_id: ids.farm,
    agent_id: ids.agent,
    assignment_id: ids.assignment,
    account_id: account,
    key_id: ids.key,
    transport_id: ids.transport,
    capability_id: ids.capability,
    action: 'start_library_print' as const,
    args: { sha256: 'a'.repeat(64), plate: 1 },
    issued_at: 1000,
    expires_at: 5000,
    nonce: randomBytes(16).toString('base64url'),
    sig: 'A'.repeat(86),
  }
  const wire = encodeCommandV2(command)
  let sends = 0
  let closes = 0
  const writer = guard.registerCommandAttempt(command.cmd_id, PRINTER_KEY, {
    cancel() {},
    close: async () => {
      closes++
    },
  })
  const claim = claimCommand(guard.journal, {
    command,
    printerKey: PRINTER_KEY,
    wireSha256: createHash('sha256').update(wire).digest('hex'),
    originalBrowser: {
      wire,
      origin: ORIGIN,
      browser_thumbprint: thumbprint,
      control_binding_sha256: bindingHash,
    },
  })
  assert.ok(claim.ok)
  const attempt = readOriginalBrowserProvenance(
    guard.journal,
    command.cmd_id,
  )!.attempt
  const scope = {
    assignmentId: ids.assignment,
    farmId: ids.farm,
    printerKey: PRINTER_KEY,
  }

  async function admit(
    overrides: Partial<Pick<typeof capabilityBase, 'role' | 'actions'>> = {},
  ) {
    const admission = verifier.beginAdmission({
      binding,
      printerBinding,
      peer: peer.peer,
    })
    const nonce = admission.challenge.admissionNonce
    const capability = await signPauseCapability(
      { ...capabilityBase, admission_nonce: nonce, ...overrides },
      issuer.privateKey,
    )
    const proof = await signPauseAdmissionProof(
      { ...challengeBase, admission_nonce: nonce },
      pair.privateKey,
    )
    const result = await verifier.admit(admission.token, {
      capabilityWire: encodePauseCapability(capability),
      admissionProofWire: encodePauseAdmissionProof(proof),
      browserProofWire: encodeControlProof({
        v: 1,
        role: 'browser',
        binding,
        signature: await signControlSessionProof(
          binding,
          'browser',
          pair.privateKey,
        ),
      }),
      connectorProofWire: encodeControlProof({
        v: 1,
        role: 'connector',
        binding,
        signature: await signControlSessionProof(
          binding,
          'connector',
          connector.privateKey,
        ),
      }),
    })
    assert.ok(result.ok)
    return result.handle
  }

  function responderFor(
    handle?: ReturnType<typeof admit> extends Promise<infer H> ? H : never,
    proofFor?: (cmdId: string) => QuiescentWriter | undefined,
    transportId = ids.transport,
  ) {
    return createReplayRecoveryResponder(
      {
        journal: guard.journal,
        // The relay admits a capability for one exact transport only.
        admittedHandle: (id) => (id === ids.transport ? handle : undefined),
        ...(proofFor ? { proofFor } : {}),
      },
      transportId,
    )
  }

  return {
    directory,
    guard,
    command,
    attempt,
    scope,
    admit,
    responderFor,
    ids,
    advance(ms: number) {
      now += ms
    },
    sends: () => sends,
    closes: () => closes,
    readRequest(seq = 1) {
      return encodeReplayRecoveryRequest({
        v: 1,
        t: 'control.recovery-read',
        request_id: randomUUID(),
        transport_id: ids.transport,
        seq,
        attempt,
      })
    },
    inspectRequest(seq = 1, inspectionId = randomUUID()) {
      return encodeReplayRecoveryRequest({
        v: 1,
        t: 'control.recovery-inspect',
        request_id: randomUUID(),
        inspection_id: inspectionId,
        transport_id: ids.transport,
        seq,
        attempt,
        declaration: 'printer-checked',
      })
    },
    /** The real per-attempt drain proof of this exact attempt. */
    async terminalUnknown() {
      assert.ok(markWriteStarted(guard.journal, claim.receipt))
      guard.handoff(writer, guard.issuePermit(writer), () => {
        sends++
        return undefined
      })
      assert.ok(
        finishCommand(
          guard.journal,
          claim.receipt,
          'outcome-unknown',
          'rpc-unknown',
        ),
      )
      return guard.completeAttempt(writer)
    },
    async cleanup() {
      await guard.revokeAndDrain()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

test('an admitted current capability reads the exact original attempt and dispatches nothing', async () => {
  const f = await fixture()
  try {
    await f.terminalUnknown()
    const handle = await f.admit()
    const responder = f.responderFor(handle)
    const before = readCommandOutcome(f.guard.journal, f.command.cmd_id)
    const sends = f.sends()
    const replyWire = responder.receive(f.readRequest())
    assert.ok(replyWire)
    const reply = decodeReplayRecoveryReply(replyWire)
    assert.equal(reply.t, 'control.recovery-result')
    assert.equal(reply.result.status, 'evidence')
    if (
      reply.t === 'control.recovery-result' &&
      reply.result.status === 'evidence'
    ) {
      assert.equal(reply.result.evidence.outcome, 'outcome-unknown')
      assert.equal(reply.result.inspection, null)
    }
    assert.deepEqual(
      readCommandOutcome(f.guard.journal, f.command.cmd_id),
      before,
    )
    assert.equal(f.sends(), sends)
    assert.ok(hasUncertainHold(f.guard.journal, f.scope))
  } finally {
    await f.cleanup()
  }
})

test('a real guarded drain proof records the targeted receipt and preserves the unknown outcome', async () => {
  const f = await fixture()
  try {
    const proof = await f.terminalUnknown()
    const handle = await f.admit()
    const before = readCommandOutcome(f.guard.journal, f.command.cmd_id)
    const sends = f.sends()
    const closes = f.closes()
    const responder = f.responderFor(handle, (cmdId) =>
      cmdId === f.command.cmd_id ? proof : undefined,
    )
    const inspectionId = randomUUID()
    const request = f.inspectRequest(1, inspectionId)
    const replyWire = responder.receive(request)
    assert.ok(replyWire)
    const reply = decodeReplayRecoveryReply(replyWire)
    assert.equal(reply.t, 'control.recovery-inspection-result')
    assert.equal(reply.result.status, 'recorded')
    assert.equal(hasUncertainHold(f.guard.journal, f.scope), false)
    assert.deepEqual(
      readCommandOutcome(f.guard.journal, f.command.cmd_id),
      before,
    )
    assert.equal(f.sends(), sends)
    assert.equal(f.closes(), closes)
    // The exact durable receipt reads back under the same fresh authority.
    const again = decodeReplayRecoveryReply(
      responder.receive(f.inspectRequest(2, inspectionId))!,
    )
    assert.deepEqual(again.result, reply.result)
    // A consumed proof cannot write a second receipt under a new id.
    const fresh = decodeReplayRecoveryReply(
      responder.receive(f.inspectRequest(3))!,
    )
    assert.equal(fresh.result.status, 'unavailable')
    assert.equal(hasUncertainHold(f.guard.journal, f.scope), false)
  } finally {
    await f.cleanup()
  }
})

test('no proof producer, a foreign proof, an expired capability and an unsupported role all answer unavailable', async () => {
  const f = await fixture()
  try {
    const proof = await f.terminalUnknown()
    const handle = await f.admit()
    const unavailable = (wire: string | undefined) => {
      assert.ok(wire, 'a refusal is a reply, never silence')
      const reply = decodeReplayRecoveryReply(wire)
      assert.equal(reply.result.status, 'unavailable')
    }
    // No real proof producer: inspection releases nothing.
    unavailable(f.responderFor(handle).receive(f.inspectRequest()))
    assert.ok(hasUncertainHold(f.guard.journal, f.scope))
    // A proof for another attempt never qualifies.
    unavailable(
      f
        .responderFor(handle, (cmdId) =>
          cmdId === f.command.cmd_id ? undefined : proof,
        )
        .receive(f.inspectRequest()),
    )
    assert.ok(hasUncertainHold(f.guard.journal, f.scope))
    // An admitted capability of another transport is indistinguishable.
    unavailable(
      f.responderFor(handle, undefined, randomUUID()).receive(f.readRequest()),
    )
    // A capability without the read action reads nothing.
    unavailable(
      f
        .responderFor(await f.admit({ actions: ['clear_hold'] }))
        .receive(f.readRequest()),
    )
    // An operator role without clear_hold inspects nothing.
    unavailable(
      f
        .responderFor(
          await f.admit({ role: 'operator', actions: ['start_library_print'] }),
          (cmdId) => (cmdId === f.command.cmd_id ? proof : undefined),
        )
        .receive(f.inspectRequest()),
    )
    // A missing admitted handle answers unavailable, never authority.
    unavailable(f.responderFor(undefined).receive(f.readRequest()))
    unavailable(f.responderFor(undefined).receive(f.inspectRequest()))
    // An expired capability is indistinguishable from an absent one.
    f.advance(40_000)
    unavailable(
      f
        .responderFor(handle, (cmdId) =>
          cmdId === f.command.cmd_id ? proof : undefined,
        )
        .receive(f.inspectRequest()),
    )
    unavailable(f.responderFor(handle).receive(f.readRequest()))
    assert.ok(hasUncertainHold(f.guard.journal, f.scope))
    assert.equal(f.sends(), 1)
  } finally {
    await f.cleanup()
  }
})

test('malformed, oversized, non-string and non-recovery frames stay silent', async () => {
  const f = await fixture()
  try {
    await f.terminalUnknown()
    const responder = f.responderFor(await f.admit())
    assert.equal(responder.receive(undefined), undefined)
    assert.equal(responder.receive(Buffer.from(f.readRequest())), undefined)
    assert.equal(responder.receive({ t: 'control.recovery-read' }), undefined)
    assert.equal(responder.receive('{"v":1}'), undefined)
    assert.equal(responder.receive('x'.repeat(5000)), undefined)
    assert.equal(responder.receive(f.readRequest().slice(0, -1)), undefined)
    assert.equal(responder.receive(f.readRequest() + 'x'), undefined)
    assert.equal(
      responder.receive(
        f.readRequest().replace('{"attempt"', '{"extra":1,"attempt"'),
      ),
      undefined,
    )
    // An out-of-range sequence and an unknown frame type never decode. The
    // encoder refuses to build them, so the raw wires are used here.
    assert.equal(
      responder.receive(
        JSON.stringify({
          v: 1,
          t: 'control.recovery-read',
          request_id: randomUUID(),
          transport_id: f.ids.transport,
          seq: 256,
          attempt: f.attempt,
        }),
      ),
      undefined,
    )
    assert.equal(
      responder.receive(
        JSON.stringify({
          v: 1,
          t: 'control.command',
          transport_id: f.ids.transport,
        }),
      ),
      undefined,
    )
    assert.equal(f.sends(), 1)
  } finally {
    await f.cleanup()
  }
})
