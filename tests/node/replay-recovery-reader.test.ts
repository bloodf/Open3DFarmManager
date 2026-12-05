import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  openCommandJournal,
  closeCommandJournal,
  claimCommand,
  claimApiCommand,
  readOriginalBrowserProvenance,
} from '../../packages/connector/src/control/command-journal.ts'
import {
  signCommandV2,
  encodeCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'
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

import { readReplayRecovery } from '../../packages/connector/src/control/replay-recovery-reader.ts'
import { encodeReplayRecoveryRequest } from '../../packages/farm-protocol/src/replay-recovery.ts'

test('reads only exact original browser evidence under current authority', async () => {
  const f = await fixture()
  try {
    assert.ok(claimCommand(f.journal, f.input).ok)
    const provenance = readOriginalBrowserProvenance(
      f.journal,
      f.command.cmd_id,
    )!
    const attempt = provenance.attempt
    const authority = {
      ...attempt,
      transport_id: randomUUID(),
      start_library_print: true,
    }
    const request = {
      v: 1 as const,
      t: 'control.recovery-read' as const,
      request_id: randomUUID(),
      transport_id: authority.transport_id,
      seq: 1,
      attempt,
    }
    const run = (wire: unknown, currentAuthority = () => authority) =>
      readReplayRecovery({ journal: f.journal, wire, currentAuthority })
    const wire = encodeReplayRecoveryRequest(request)
    assert.deepEqual(run(wire), {
      ...request,
      t: 'control.recovery-result',
      result: {
        status: 'evidence',
        evidence: {
          outcome: 'outcome-unknown',
          claimed_at: 1000,
          finished_at: null,
        },
        inspection: null,
      },
    })
    for (const field of [
      'account_id',
      'key_id',
      'browser_thumbprint',
      'origin',
      'farm_id',
      'agent_id',
      'assignment_id',
      'printer_key',
      'transport_id',
    ] as const) {
      assert.equal(
        run(wire, () => ({ ...authority, [field]: 'different' }))?.result
          .status,
        'unavailable',
      )
    }
    assert.equal(
      run(wire, () => ({ ...authority, start_library_print: false }))?.result
        .status,
      'unavailable',
    )
    const changed = encodeReplayRecoveryRequest({
      ...request,
      attempt: { ...attempt, command_wire_sha256: 'f'.repeat(64) },
    })
    assert.equal(run(changed)?.result.status, 'unavailable')
    assert.equal(run('{'), null)
    let calls = 0
    assert.equal(
      run(wire, () =>
        ++calls === 1
          ? authority
          : { ...authority, start_library_print: false },
      )?.result.status,
      'unavailable',
    )
  } finally {
    f.cleanup()
  }
})

test('legacy and missing evidence return the same unavailable result', async () => {
  const f = await fixture()
  try {
    const { originalBrowser, ...legacy } = f.input
    assert.ok(claimCommand(f.journal, legacy).ok)
    const attempt = {
      command_origin: 'browser-v2' as const,
      cmd_id: f.command.cmd_id,
      farm_id: f.command.farm_id,
      agent_id: f.command.agent_id,
      assignment_id: f.command.assignment_id,
      account_id: f.command.account_id,
      key_id: f.command.key_id,
      browser_thumbprint: originalBrowser.browser_thumbprint,
      origin: originalBrowser.origin,
      printer_key: f.input.printerKey,
      action: 'start_library_print' as const,
      command_wire_sha256: hash(f.wire),
    }
    const authority = {
      ...attempt,
      transport_id: randomUUID(),
      start_library_print: true,
    }
    const request = {
      v: 1 as const,
      t: 'control.recovery-read' as const,
      request_id: randomUUID(),
      transport_id: authority.transport_id,
      seq: 1,
      attempt,
    }
    const run = (r: typeof request) =>
      readReplayRecovery({
        journal: f.journal,
        wire: encodeReplayRecoveryRequest(r),
        currentAuthority: () => authority,
      })
    assert.deepEqual(run(request)?.result, { status: 'unavailable' })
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
      claimApiCommand(f.journal, {
        envelope,
        printerKey: 'api-printer',
        wireSha256: 'b'.repeat(64),
      }).ok,
    )
    assert.deepEqual(
      run({ ...request, attempt: { ...attempt, cmd_id: envelope.cmd_id } })
        ?.result,
      { status: 'unavailable' },
    )
    assert.deepEqual(
      run({ ...request, attempt: { ...attempt, cmd_id: randomUUID() } })
        ?.result,
      { status: 'unavailable' },
    )
  } finally {
    f.cleanup()
  }
})
