import assert from 'node:assert/strict'
import { describe, it, expect, vi, onTestFinished } from 'vitest'
import {
  ControlArguments,
  ExtendedControlAction,
} from '../../packages/farm-protocol/src/control-actions.ts'
import {
  PauseCapabilityV1,
  SignedPauseCapabilityV1,
} from '../../packages/farm-protocol/src/pause-capability.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  openCommandJournal,
  closeCommandJournal,
} from '../../packages/connector/src/control/command-journal.ts'
import {
  createPauseDispatcher,
  type PreparedPauseDriver,
  controlEffectMatches,
  type ControlObservation,
} from '../../packages/connector/src/control/pause-dispatcher.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import {
  signCommandV2,
  encodeCommandV2,
  SignedCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'

let monotonic = 0
const monotonicNow = () => (monotonic += 0.001)
async function commandFixture(action: ExtendedControlAction) {
  const now = Date.now()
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
    purpose: 'printer-control' as const,
    cmd_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'legacy_account',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: randomUUID(),
    action,
    args: action === 'run_macro' ? { name: 'PARK' } : {},
    issued_at: now,
    expires_at: now + 5000,
    nonce: randomBytes(16).toString('base64url'),
  }
  return { pair, publicKey, command }
}

async function authorityFixture(action: ExtendedControlAction) {
  const { pair, publicKey, command } = await commandFixture(action)
  const now = command.issued_at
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
    issued_at: now,
    expires_at: now + 30000,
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
    issued_at: now,
    expires_at: now + 30000,
    account_id: command.account_id,
    role: 'owner' as const,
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
    actions: ['pause', 'resume', 'cancel', 'set_temperature'],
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
    issued_at: now,
    expires_at: now + 8000,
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

async function fixture(
  effect: Record<string, unknown>,
  context: Record<string, unknown> = {},
) {
  const f = await authorityFixture('load_filament')
  f.command.args = { cfs_target: 'targetA' }
  const directory = mkdtempSync(join(tmpdir(), 'cfs-exact-'))
  const journal = openCommandJournal({ directory, clock: Date.now })
  const registry = createPrinterBindingRegistry({
    allowedOrigins: ['http://127.0.0.1:7125'],
  })
  const printerBinding = registry.provision({
    assignment_id: f.binding.assignment_id,
    farm_id: f.binding.farm_id,
    agent_id: f.binding.agent_id,
    printer_key: f.capability.printer_key,
    moonraker_origin: 'http://127.0.0.1:7125',
  })
  let active: ReturnType<typeof createPauseDispatcher>
  let sequence = 0
  const observation = () => {
    const now = monotonicNow()
    return {
      assignmentId: f.binding.assignment_id,
      printerKey: f.capability.printer_key,
      connectionGeneration: 1,
      sequence: ++sequence,
      ready: true,
      printState: 'idle' as const,
      readyObservedMono: now,
      printStateObservedMono: now,
      receivedMono: now,
    }
  }
  const driver = {
    controls: () => ['load_filament'] as const,
    prepare: async () => {
      active.observe(printerBinding, observation())
      return { connectionGeneration: 1 }
    },
    closeAttempt: async () => {},
    execute: vi.fn<NonNullable<PreparedPauseDriver['execute']>>(
      async (_action, _args, input) => {
        expect(input.beforeSend()).toBe(true)
        return { acknowledged: true }
      },
    ),
    pauseOnce: async () => ({ acknowledged: true }),
    waitForPaused: vi.fn(async () => {
      const value = observation()
      return {
        ...value,
        effect: { observedMono: value.receivedMono, ...effect },
        ...context,
      } as ControlObservation
    }),
  }
  let dispatcher: ReturnType<typeof createPauseDispatcher> | undefined
  dispatcher = createPauseDispatcher({
    authority: {
      issuers: [
        {
          issuer: f.capability.issuer,
          kid: f.capability.kid,
          publicKey: f.issuer.publicKey,
        },
      ],
    },
    clock: { wallNow: () => Date.now(), monotonicNow },
    journal,
    driver,
    resultTimeoutMs: 50,
  })
  active = dispatcher
  onTestFinished(() => {
    active.close()
    closeCommandJournal(journal)
    rmSync(directory, { recursive: true, force: true })
  })
  const controls =
    await import('../../packages/farm-protocol/src/control-session-binding.ts')
  const caps =
    await import('../../packages/farm-protocol/src/pause-capability.ts')
  const admission = active.beginAdmission({
    binding: f.binding,
    printerBinding,
    peer: active.createPeer(1).peer,
  })
  const nonce = admission.challenge.admissionNonce
  const admittedAt = Date.now()
  const capability = await caps.signPauseCapability(
    {
      ...f.capability,
      actions: ['load_filament'],
      issued_at: admittedAt,
      admission_nonce: nonce,
    },
    f.issuer.privateKey,
  )
  const proof = await caps.signPauseAdmissionProof(
    {
      ...f.challenge,
      issued_at: admittedAt,
      expires_at: admittedAt + 8000,
      admission_nonce: nonce,
    },
    f.pair.privateKey,
  )
  const accepted = await active.admit(admission.token, {
    capabilityWire: caps.encodePauseCapability(capability),
    admissionProofWire: caps.encodePauseAdmissionProof(proof),
    browserProofWire: controls.encodeControlProof({
      v: 1,
      role: 'browser',
      binding: f.binding,
      signature: await controls.signControlSessionProof(
        f.binding,
        'browser',
        f.pair.privateKey,
      ),
    }),
    connectorProofWire: controls.encodeControlProof({
      v: 1,
      role: 'connector',
      binding: f.binding,
      signature: await controls.signControlSessionProof(
        f.binding,
        'connector',
        f.connector.privateKey,
      ),
    }),
  })
  assert.ok(accepted.ok, accepted.ok ? 'admitted' : accepted.reason)
  const commandAt = Date.now()
  const signed = await signCommandV2(
    { ...f.command, issued_at: commandAt, expires_at: commandAt + 5000 },
    f.pair.privateKey,
  )
  const input = {
    wire: encodeCommandV2(signed),
    capability: accepted.handle,
    printerBinding,
  }
  return { active, driver, input, signed, f }
}

describe('CFS exact target signed contract', () => {
  it('keeps numeric loads and unloads on legacy effects', () => {
    const observation: ControlObservation = {
      assignmentId: randomUUID(),
      printerKey: 'printer',
      connectionGeneration: 1,
      sequence: 2,
      ready: true,
      printState: 'idle',
      readyObservedMono: 2,
      printStateObservedMono: 2,
      receivedMono: 2,
      effect: { kind: 'filament', tray: 5, observedMono: 2 },
    }
    expect(
      controlEffectMatches('load_filament', { tray: 5 }, observation, 1),
    ).toBe(true)
    expect(
      controlEffectMatches('load_filament', { tray: 3 }, observation, 1),
    ).toBe(false)
    expect(
      controlEffectMatches(
        'load_filament',
        { cfs_target: 'targetA' },
        observation,
        1,
      ),
    ).toBe(false)
    expect(
      controlEffectMatches(
        'unload_filament',
        {},
        {
          ...observation,
          effect: { kind: 'filament', tray: null, observedMono: 2 },
        },
        1,
      ),
    ).toBe(true)
    expect(
      controlEffectMatches(
        'load_filament',
        { tray: 5 },
        {
          ...observation,
          effect: {
            kind: 'filament-exact-target',
            target: 'targetA',
            tray: 5,
            observedMono: 2,
          },
        },
        1,
      ),
    ).toBe(false)
  })

  it.each([
    {},
    { tray: 0 },
    { tray: 15 },
    { tray: 128 },
    { tray: 135 },
    { cfs_target: 'targetA' },
  ])('accepts exclusive arguments %j', (args) => {
    expect(
      ControlArguments.safeParse({ action: 'load_filament', args }).success,
    ).toBe(true)
  })
  it.each([
    { cfs_target: '' },
    { cfs_target: 'x'.repeat(65) },
    { cfs_target: 'a b' },
    { cfs_target: 'á' },
    { cfs_target: 'a\n' },
    { cfs_target: 'targetA', tray: 5 },
    { cfs_target: 'targetA', extra: true },
  ])('rejects malformed arguments %j', (args) => {
    expect(
      ControlArguments.safeParse({ action: 'load_filament', args }).success,
    ).toBe(false)
  })
  it('completes targetA at resolved tray 5 and preserves signed args', async () => {
    const f = await fixture({
      kind: 'filament-exact-target',
      target: 'targetA',
      tray: 5,
    })
    const result = await f.active.dispatch(f.input)
    expect(result).toMatchObject({ kind: 'applied', reason: 'applied' })
    expect(f.signed.args).toEqual({ cfs_target: 'targetA' })
    expect(SignedCommandV2.safeParse(f.signed).success).toBe(true)
    expect(
      SignedCommandV2.safeParse({
        ...f.signed,
        args: { cfs_target: 'targetA', tray: 5 },
      }).success,
    ).toBe(false)
    expect(
      SignedCommandV2.safeParse({ ...f.signed, args: { cfs_target: '' } })
        .success,
    ).toBe(false)
    expect(f.driver.execute).toHaveBeenCalledWith(
      'load_filament',
      { cfs_target: 'targetA' },
      expect.anything(),
    )
  })
  it.each([
    {},
    {
      kind: 'filament-exact-target',
      target: 'targetA',
      tray: 5,
      observedMono: Number.MAX_SAFE_INTEGER,
    },
    { kind: 'filament-exact-target', target: 'targetB', tray: 3 },
    { kind: 'filament', tray: 5 },
    { kind: 'filament-exact-target', tray: 5 },
    { kind: 'filament-exact-target', target: 'targetA' },
    { kind: 'filament-exact-target', target: 'targetA', tray: 16 },
    { kind: 'filament-exact-target', target: 'targetA', tray: 5, extra: true },
    { kind: 'filament', target: 'targetA', tray: 5 },
    {
      kind: 'filament-exact-target',
      target: 'targetA',
      tray: 5,
      observedMono: 0,
    },
  ])(
    'leaves mismatched or invalid effects unknown without retry: %j',
    async (effect) => {
      const f = await fixture(effect)
      expect(await f.active.dispatch(f.input)).toMatchObject({
        kind: 'outcome-unknown',
        reason: 'state-unconfirmed',
      })
      expect(f.driver.execute).toHaveBeenCalledTimes(1)
    },
  )
  it.each([
    { assignmentId: randomUUID() },
    { printerKey: 'other' },
    { connectionGeneration: 2 },
    { sequence: 0 },
    { receivedMono: 0 },
    { printStateObservedMono: 0 },
  ])('rejects wrong context %j', async (context) => {
    const f = await fixture(
      { kind: 'filament-exact-target', target: 'targetA', tray: 5 },
      context,
    )
    expect(await f.active.dispatch(f.input)).toMatchObject({
      kind: 'outcome-unknown',
      reason: 'state-unconfirmed',
    })
    expect(f.driver.execute).toHaveBeenCalledTimes(1)
  })
})
