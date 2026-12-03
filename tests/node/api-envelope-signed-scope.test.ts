import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  API_ENVELOPE_ISSUER,
  encodeApiEnvelopeFrame,
  newApiEnvelopeNonce,
  signApiEnvelope,
  verifyApiEnvelope,
  ApiReplayGrantProof,
  ApiReplayGrantConfirmation,
} from '../../packages/farm-protocol/src/api-envelope.ts'
import { createOfflineAuthority } from '../../packages/connector/src/auth/offline-authority.ts'
import { receiveApiCommand } from '../../packages/connector/src/runtime/api-command.ts'

test('signed scope cannot be widened by the inbox frame', async () => {
  const key = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const now = Date.now()
  const farm = randomUUID(),
    agent = randomUUID()
  const envelope = await signApiEnvelope(
    {
      v: 1,
      purpose: 'api-envelope',
      issuer: API_ENVELOPE_ISSUER,
      kid: 'test',
      app_id: randomUUID(),
      grant_id: randomUUID(),
      farm_id: farm,
      agent_id: agent,
      assignment_id: randomUUID(),
      resource_id: randomUUID(),
      cmd_id: randomUUID(),
      nonce: newApiEnvelopeNonce(),
      issued_at: now,
      expires_at: now + 60000,
      scope: 'control:basic',
      grant_epoch: now,
      kind: 'action',
      action: {
        action: 'set_temperature',
        args: { heater: 'bed', target_c: 60 },
      },
    },
    key.privateKey,
  )
  const wire = encodeApiEnvelopeFrame({
    v: 1,
    t: 'api-envelope.command',
    envelope,
  })
  const authority = createOfflineAuthority()
  authority.confirm({ wall: now, mono: 1 }, 1)
  let sent = false
  const result = await receiveApiCommand(
    {
      farmId: farm,
      agentId: agent,
      keys: { issuer: () => key.publicKey },
      journal: null as never,
      printer: () => undefined,
      observe: () => null,
      driver: {
        execute: async () => {
          sent = true
          return { acknowledged: true }
        },
      },
      clock: { wallNow: () => now, monotonicNow: () => 1 },
    },
    {
      v: 1,
      t: 'connector.api-command',
      wire,
      scope: 'control:extended',
      confirmed_at: now,
    },
    {
      signal: new AbortController().signal,
      report: () => {},
      freshness: authority.freshness,
    },
  )
  assert.equal(result.kind, 'refused')
  assert.equal(result.kind === 'refused' && result.code, 'grant-revoked')
  assert.match(result.kind === 'refused' ? (result.detail ?? '') : '', /scope/)
  assert.equal(sent, false)
})

test('replay proof is strict, versioned and covered by the command signature', async () => {
  const key = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const now = Date.now()
  const farm = randomUUID()
  const agent = randomUUID()
  const claims = {
    v: 1,
    purpose: 'api-envelope',
    issuer: API_ENVELOPE_ISSUER,
    kid: 'test',
    app_id: randomUUID(),
    grant_id: randomUUID(),
    farm_id: farm,
    agent_id: agent,
    assignment_id: randomUUID(),
    resource_id: randomUUID(),
    cmd_id: randomUUID(),
    nonce: newApiEnvelopeNonce(),
    issued_at: now,
    expires_at: now + 60000,
    scope: 'jobs:write',
    grant_epoch: now,
    kind: 'action',
    action: {
      action: 'start_library_print',
      args: {
        sha256: 'ab'.repeat(32),
        versionId: randomUUID(),
        filename: 'part.pm7m',
        profile: 'anycubic:photon-mono-m7',
        plate: 1,
      },
    },
  }
  const legacy = await signApiEnvelope(claims, key.privateKey)
  const proof = { v: 1, scopes: ['jobs:write', 'jobs:start'] }
  const signed = await signApiEnvelope(
    { ...claims, grant_proof: proof },
    key.privateKey,
  )
  const pin = { farmId: farm, agentId: agent, now }
  assert.equal((await verifyApiEnvelope(signed, key.publicKey, pin)).ok, true)
  // Adding permission to an old signed command cannot preserve its signature.
  assert.deepEqual(
    await verifyApiEnvelope(
      { ...legacy, grant_proof: proof },
      key.publicKey,
      pin,
    ),
    { ok: false, reason: 'invalid' },
  )
  const { grant_proof: _proof, ...stripped } = signed
  assert.deepEqual(await verifyApiEnvelope(stripped, key.publicKey, pin), {
    ok: false,
    reason: 'invalid',
  })
  for (const invalid of [
    { v: 1, scopes: ['jobs:write'] },
    { v: 1, scopes: ['jobs:start'] },
    { v: 1, scopes: ['jobs:write', 'jobs:write'] },
    { v: 1, scopes: ['jobs:write', 'jobs:start', 'control:basic'] },
    { v: 0, scopes: ['jobs:write', 'jobs:start'] },
    { ...proof, sandbox: true },
  ]) {
    assert.equal(ApiReplayGrantProof.safeParse(invalid).success, false)
  }
  const confirmation = {
    ...proof,
    app_id: claims.app_id,
    grant_id: claims.grant_id,
    farm_id: farm,
    agent_id: agent,
    assignment_id: claims.assignment_id,
    cmd_id: claims.cmd_id,
    nonce: claims.nonce,
    grant_epoch: now,
  }
  assert.equal(ApiReplayGrantConfirmation.safeParse(confirmation).success, true)
  assert.equal(
    ApiReplayGrantConfirmation.safeParse({
      ...confirmation,
      scopes: ['jobs:write'],
    }).success,
    false,
  )
  assert.equal(
    ApiReplayGrantConfirmation.safeParse({ ...confirmation, v: 0 }).success,
    false,
  )
  const { grant_epoch: _epoch, ...withoutEpoch } = confirmation
  assert.equal(
    ApiReplayGrantConfirmation.safeParse(withoutEpoch).success,
    false,
  )
})
