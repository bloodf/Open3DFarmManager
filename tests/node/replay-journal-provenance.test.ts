import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import {
  openCommandJournal,
  closeCommandJournal,
  claimCommand,
  claimApiCommand,
  readOriginalBrowserProvenance,
} from '../../packages/connector/src/control/command-journal.ts'
import { createPauseDispatcher } from '../../packages/connector/src/control/pause-dispatcher.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import {
  signCommandV2,
  encodeCommandV2,
  decodeCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'
import { digestReplayCommandWire } from '../../packages/farm-protocol/src/replay-recovery.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import * as controls from '../../packages/farm-protocol/src/control-session-binding.ts'
import * as caps from '../../packages/farm-protocol/src/pause-capability.ts'
const hash = (wire: string) =>
  createHash('sha256').update(wire, 'utf8').digest('hex')
async function commandFixture() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  const { validateBrowserDevicePublicKey } =
    await import('../../packages/farm-protocol/src/browser-device-proof.ts')
  const { publicKey } = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  const command = {
    v: 2 as const,
    purpose: 'printer-pause' as const,
    cmd_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'legacy_account',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: randomUUID(),
    action: 'pause' as const,
    args: {},
    issued_at: 1000,
    expires_at: 6000,
    nonce: randomBytes(16).toString('base64url'),
  }
  return { pair, publicKey, command }
}

async function authorityFixture() {
  const { pair, publicKey, command } = await commandFixture()
  const { validateBrowserDevicePublicKey } =
    await import('../../packages/farm-protocol/src/browser-device-proof.ts')
  const { thumbprint } = await validateBrowserDevicePublicKey(publicKey)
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
  const { createHash } = await import('node:crypto')
  const digest = () => randomBytes(32).toString('base64url')
  const binding = {
    v: 1 as const,
    purpose: 'pause-rtc' as const,
    transport_id: command.transport_id,
    farm_id: command.farm_id,
    agent_id: command.agent_id,
    account_id: command.account_id,
    key_id: command.key_id,
    assignment_id: command.assignment_id,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_public_key_spki: spki.toString('base64url'),
    connector_fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'open3dfarmmanager:pause',
    browser_nonce: digest(),
    connector_nonce: digest(),
    issued_at: 1000,
    expires_at: 30000,
    offer_sha256: digest(),
    answer_sha256: digest(),
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  }
  const { controlBindingHash } =
    await import('../../packages/farm-protocol/src/control-session-binding.ts')
  const bindingHash = await controlBindingHash(binding),
    admissionNonce = digest()
  const capability = {
    v: 1 as const,
    purpose: 'pause-authority' as const,
    capability_id: command.capability_id,
    kid: 'issuer-1',
    issuer: 'farm:issuer',
    audience: binding.audience,
    origin: binding.origin,
    issued_at: 1000,
    expires_at: 30000,
    account_id: command.account_id,
    role: 'operator' as const,
    farm_id: binding.farm_id,
    agent_id: binding.agent_id,
    key_id: binding.key_id,
    assignment_id: binding.assignment_id,
    transport_id: binding.transport_id,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_fingerprint: binding.connector_fingerprint,
    credential_jti: binding.credential_jti,
    printer_key: 'é"\\'.repeat(32),
    control_binding_sha256: bindingHash,
    admission_nonce: admissionNonce,
    actions: ['pause'] as ['pause'],
  }
  const challenge = {
    v: 1 as const,
    purpose: 'pause-admission' as const,
    challenge_id: randomUUID(),
    farm_id: binding.farm_id,
    agent_id: binding.agent_id,
    key_id: binding.key_id,
    assignment_id: binding.assignment_id,
    transport_id: binding.transport_id,
    account_id: binding.account_id,
    browser_thumbprint: thumbprint,
    origin: binding.origin,
    audience: binding.audience,
    control_binding_sha256: bindingHash,
    admission_nonce: admissionNonce,
    issued_at: 1000,
    expires_at: 9000,
  }
  return {
    pair,
    publicKey,
    command,
    issuer,
    connector,
    binding,
    capability,
    challenge,
  }
}

async function fixture(capacity = 10) {
  const f = await authorityFixture()
  const directory = mkdtempSync(join(tmpdir(), 'replay-provenance-'))
  const journal = openCommandJournal({ directory, clock: () => 1000, capacity })
  const path = join(directory, 'pause-commands.sqlite')
  const command = await signCommandV2(
    {
      ...f.command,
      purpose: 'printer-control',
      action: 'start_library_print',
      args: { sha256: 'a'.repeat(64), plate: 2 },
    },
    f.pair.privateKey,
  )
  const wire = encodeCommandV2(command)
  const originalBrowser = {
    origin: f.binding.origin,
    browser_thumbprint: f.binding.browser_thumbprint,
    wire,
    control_binding_sha256: f.capability.control_binding_sha256,
  }
  const input = {
    command,
    printerKey: f.capability.printer_key,
    wireSha256: hash(wire),
    originalBrowser,
  }
  return {
    f,
    directory,
    journal,
    path,
    command,
    wire,
    input,
    cleanup() {
      closeCommandJournal(journal)
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

test('original browser evidence is atomic, exact, immutable on replay, and distinct from legacy/API claims', async () => {
  const f = await fixture()
  try {
    assert.ok(claimCommand(f.journal, f.input).ok)
    const evidence = readOriginalBrowserProvenance(f.journal, f.command.cmd_id)
    assert.deepEqual(evidence, {
      v: 1,
      control_binding_sha256: f.f.capability.control_binding_sha256,
      attempt: {
        command_origin: 'browser-v2',
        cmd_id: f.command.cmd_id,
        farm_id: f.command.farm_id,
        agent_id: f.command.agent_id,
        assignment_id: f.command.assignment_id,
        account_id: f.command.account_id,
        key_id: f.command.key_id,
        origin: f.f.binding.origin,
        browser_thumbprint: f.f.binding.browser_thumbprint,
        printer_key: f.input.printerKey,
        action: 'start_library_print',
        command_wire_sha256: await digestReplayCommandWire(f.wire),
      },
      library_context: {
        kind: 'signed-content-only',
        args: { sha256: 'a'.repeat(64), plate: 2 },
        args_sha256: hash(canonicalize(f.command.args)),
      },
    })
    assert.deepEqual(
      claimCommand(f.journal, {
        ...f.input,
        originalBrowser: {
          ...f.input.originalBrowser,
          origin: 'https://foreign.example',
        },
      }),
      { ok: false, reason: 'replay' },
    )
    assert.deepEqual(
      readOriginalBrowserProvenance(f.journal, f.command.cmd_id),
      evidence,
    )
    const db = new DatabaseSync(f.path)
    try {
      assert.equal(
        db
          .prepare('SELECT wire_sha256 FROM pause_commands WHERE cmd_id=?')
          .get(f.command.cmd_id)?.wire_sha256,
        hash(encodeCommandV2(f.command)),
      )
    } finally {
      db.close()
    }
    assert.equal(readOriginalBrowserProvenance(f.journal, 'not-a-uuid'), null)
    assert.ok(evidence)
    evidence.attempt.origin = 'https://mutated-copy.example'
    assert.equal(
      readOriginalBrowserProvenance(f.journal, f.command.cmd_id)?.attempt
        .origin,
      f.f.binding.origin,
    )
  } finally {
    f.cleanup()
  }
  const legacy = await fixture()
  try {
    const { originalBrowser: _unused, ...input } = legacy.input
    assert.ok(claimCommand(legacy.journal, input).ok)
    assert.equal(
      readOriginalBrowserProvenance(legacy.journal, legacy.command.cmd_id),
      null,
    )
    const envelope = {
      v: 1 as const,
      purpose: 'api-envelope' as const,
      issuer: 'open3dfarm:api-envelope-issuer' as const,
      kid: 'test',
      app_id: randomUUID(),
      grant_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      assignment_id: randomUUID(),
      resource_id: randomUUID(),
      cmd_id: randomUUID(),
      nonce: 'A'.repeat(22),
      issued_at: 1000,
      expires_at: 2000,
      kind: 'action' as const,
      action: { action: 'pause' as const, args: {} },
    }
    assert.ok(
      claimApiCommand(legacy.journal, {
        envelope,
        printerKey: 'api-printer',
        wireSha256: 'b'.repeat(64),
      }).ok,
    )
    assert.equal(
      readOriginalBrowserProvenance(legacy.journal, envelope.cmd_id),
      null,
    )
  } finally {
    legacy.cleanup()
  }
})

test('raw UTF8 hash changes with whitespace/key order, but existing protocol rejects noncanonical originals', async () => {
  const f = await fixture()
  try {
    const raw = JSON.stringify(
      Object.fromEntries(Object.entries(f.command).reverse()),
      null,
      1,
    )
    assert.notEqual(hash(raw), hash(f.wire))
    assert.throws(() => decodeCommandV2(raw), /Canonical/)
    await assert.rejects(digestReplayCommandWire(raw), /Canonical/)
    assert.deepEqual(
      claimCommand(f.journal, {
        ...f.input,
        originalBrowser: { ...f.input.originalBrowser, wire: raw },
      }),
      { ok: false, reason: 'storage-unavailable' },
    )
    assert.equal(
      readOriginalBrowserProvenance(f.journal, f.command.cmd_id),
      null,
    )
  } finally {
    f.cleanup()
  }
})

test('failed insert rolls back both claim and provenance; capacity and foreign-printer conflict create no provenance', async () => {
  const f = await fixture(1)
  const db = new DatabaseSync(f.path)
  try {
    db.exec(
      "CREATE TRIGGER reject_action BEFORE INSERT ON control_command_actions BEGIN SELECT RAISE(ABORT,'test failure'); END",
    )
    assert.deepEqual(claimCommand(f.journal, f.input), {
      ok: false,
      reason: 'storage-unavailable',
    })
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM pause_commands').get()?.n,
      0,
    )
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM original_browser_provenance').get()
        ?.n,
      0,
    )
    db.exec('DROP TRIGGER reject_action')
    assert.ok(claimCommand(f.journal, f.input).ok)
    const { sig: _sig, ...unsigned } = f.command
    const command = await signCommandV2(
      {
        ...unsigned,
        cmd_id: randomUUID(),
        nonce: randomBytes(16).toString('base64url'),
        assignment_id: randomUUID(),
      },
      f.f.pair.privateKey,
    )
    const wire = encodeCommandV2(command)
    const input = {
      ...f.input,
      command,
      originalBrowser: { ...f.input.originalBrowser, wire },
    }
    assert.deepEqual(claimCommand(f.journal, input), {
      ok: false,
      reason: 'assignment-busy',
    })
    assert.deepEqual(
      claimCommand(f.journal, { ...input, printerKey: 'another-printer' }),
      { ok: false, reason: 'capacity' },
    )
    assert.equal(readOriginalBrowserProvenance(f.journal, command.cmd_id), null)
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM original_browser_provenance').get()
        ?.n,
      1,
    )
  } finally {
    db.close()
    f.cleanup()
  }
})

test('v20 journal migration is additive and never backfills legacy evidence', async () => {
  const f = await fixture()
  let reopened: ReturnType<typeof openCommandJournal> | undefined
  try {
    const { originalBrowser: _unused, ...input } = f.input
    assert.ok(claimCommand(f.journal, input).ok)
    closeCommandJournal(f.journal)
    const db = new DatabaseSync(f.path)
    try {
      db.exec('DROP TABLE original_browser_provenance; PRAGMA user_version=20')
    } finally {
      db.close()
    }
    reopened = openCommandJournal({ directory: f.directory, clock: () => 1000 })
    assert.equal(
      readOriginalBrowserProvenance(reopened, f.command.cmd_id),
      null,
    )
  } finally {
    if (reopened) closeCommandJournal(reopened)
    f.cleanup()
  }
})

test('production dispatcher captures verified live binding before fake prepare, rejects tampered authority', async () => {
  const f = await fixture()
  const bindings = createPrinterBindingRegistry({
    allowedOrigins: ['http://127.0.0.1:7125'],
  })
  const printerBinding = bindings.provision({
    assignment_id: f.command.assignment_id,
    farm_id: f.command.farm_id,
    agent_id: f.command.agent_id,
    printer_key: f.input.printerKey,
    moonraker_origin: 'http://127.0.0.1:7125',
  })
  let prepared = 0
  const dispatcher = createPauseDispatcher({
    authority: {
      issuers: [
        {
          issuer: f.f.capability.issuer,
          kid: f.f.capability.kid,
          publicKey: f.f.issuer.publicKey,
        },
      ],
    },
    clock: { wallNow: () => 1000, monotonicNow: () => 1000 },
    journal: f.journal,
    driver: {
      controls: () => ['start_library_print'],
      async execute() {
        assert.fail('no send')
      },
      async prepare() {
        prepared++
        assert.equal(
          readOriginalBrowserProvenance(f.journal, f.command.cmd_id)?.attempt
            .origin,
          f.f.binding.origin,
        )
        throw new Error('fake preparation stops before any send')
      },
      async closeAttempt() {},
      async pauseOnce() {
        assert.fail('no send')
      },
      async waitForPaused() {
        return null
      },
    },
  })
  try {
    dispatcher.observe(printerBinding, {
      assignmentId: f.command.assignment_id,
      printerKey: f.input.printerKey,
      connectionGeneration: 1,
      sequence: 1,
      ready: true,
      printState: 'idle',
      readyObservedMono: 1000,
      printStateObservedMono: 1000,
      receivedMono: 1000,
    })
    const peer = dispatcher.createPeer(1)
    const admission = dispatcher.beginAdmission({
      binding: f.f.binding,
      printerBinding,
      peer: peer.peer,
    })
    const nonce = admission.challenge.admissionNonce
    const capability = await caps.signPauseCapability(
      {
        ...f.f.capability,
        actions: ['start_library_print'],
        admission_nonce: nonce,
      },
      f.f.issuer.privateKey,
    )
    const proof = await caps.signPauseAdmissionProof(
      { ...f.f.challenge, admission_nonce: nonce },
      f.f.pair.privateKey,
    )
    const proofs = {
      capabilityWire: caps.encodePauseCapability(capability),
      admissionProofWire: caps.encodePauseAdmissionProof(proof),
      browserProofWire: controls.encodeControlProof({
        v: 1,
        role: 'browser',
        binding: f.f.binding,
        signature: await controls.signControlSessionProof(
          f.f.binding,
          'browser',
          f.f.pair.privateKey,
        ),
      }),
      connectorProofWire: controls.encodeControlProof({
        v: 1,
        role: 'connector',
        binding: f.f.binding,
        signature: await controls.signControlSessionProof(
          f.f.binding,
          'connector',
          f.f.connector.privateKey,
        ),
      }),
    }
    const accepted = await dispatcher.admit(admission.token, proofs)
    assert.ok(accepted.ok)
    const result = await dispatcher.dispatch({
      wire: f.wire,
      capability: accepted.handle,
      printerBinding,
    })
    assert.equal(result.kind, 'not-sent')
    assert.equal(prepared, 1)
    assert.equal(
      readOriginalBrowserProvenance(f.journal, f.command.cmd_id)?.attempt
        .browser_thumbprint,
      f.f.binding.browser_thumbprint,
    )
    const otherPeer = dispatcher.createPeer(2)
    const other = dispatcher.beginAdmission({
      binding: f.f.binding,
      printerBinding,
      peer: otherPeer.peer,
    })
    const { signature: _signature, ...unsignedCapability } = capability
    const tampered = await caps.signPauseCapability(
      {
        ...unsignedCapability,
        admission_nonce: other.challenge.admissionNonce,
        origin: 'https://foreign.example',
      },
      f.f.issuer.privateKey,
    )
    const rejected = await dispatcher.admit(other.token, {
      ...proofs,
      capabilityWire: caps.encodePauseCapability(tampered),
    })
    assert.deepEqual(rejected, { ok: false, reason: 'scope-mismatch' })
    assert.equal(prepared, 1)
  } finally {
    dispatcher.close()
    await dispatcher.settled
    f.cleanup()
  }
})
