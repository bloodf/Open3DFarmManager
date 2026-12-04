// Boundary regression coverage for the pause command relay: the authority
// epoch, the command target, the command correlation and a late uncertain
// reply.
//
// Pure in-process doubles only. The command journal, the driver, the clock and
// the transport are local fakes: no database, no SQL, no HTTP server, no RTC,
// no printer, no simulator and no file system are involved, and no real pause
// is ever sent.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CommandJournalHandle } from '../../packages/connector/src/control/command-journal.ts'
import {
  createPauseCommandRelay,
  type PauseCommandRelay,
} from '../../packages/connector/src/control/pause-command-relay.ts'
import type { PreparedPauseDriver } from '../../packages/connector/src/control/pause-dispatcher.ts'
import {
  createPrinterBindingRegistry,
  readPrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import {
  encodeCommandV2,
  signCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'
import {
  controlBindingHash,
  encodeControlProof,
  signControlSessionProof,
} from '../../packages/farm-protocol/src/control-session-binding.ts'
import {
  encodePauseAdmissionProof,
  encodePauseCapability,
  signPauseAdmissionProof,
  signPauseCapability,
} from '../../packages/farm-protocol/src/pause-capability.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'

type JournalRow = {
  cmdId: string
  action: string
  assignmentId: string
  status:
    'claimed' | 'write-started' | 'not-sent' | 'applied' | 'outcome-unknown'
  reason: string | null
}

/**
 * In-process journal double. It mirrors the durable contract the dispatcher
 * relies on: one claim per command id, a write start before an applied row, a
 * single terminal row per claim, an unconfirmed pause that stays unknown and
 * the printer hold of an unfinished or unconfirmed row. The real module is
 * never loaded, so `node:sqlite` never runs SQL.
 */
const journal = vi.hoisted(() => {
  const rows = new Map<string, JournalRow>()
  const claims: string[] = []
  const finishes: Array<{ cmdId: string; outcome: string; reason: string }> = []
  const holdsPrinter = new Set([
    'pause',
    'resume',
    'cancel',
    'emergency_stop',
    'firmware_restart',
  ])
  const reset = () => {
    rows.clear()
    claims.length = 0
    finishes.length = 0
  }
  const finish = (
    receipt: { cmdId: string },
    outcome: string,
    reason: string,
  ): boolean => {
    const row = rows.get(receipt.cmdId)
    if (!row) return false
    if (outcome === 'applied' && row.status !== 'write-started') return false
    const released =
      outcome === 'outcome-unknown' &&
      reason === 'state-unconfirmed' &&
      !holdsPrinter.has(row.action)
    row.status = (released ? 'applied' : outcome) as JournalRow['status']
    row.reason = reason
    finishes.push({ cmdId: receipt.cmdId, outcome, reason })
    return true
  }
  return { rows, claims, finishes, reset, finish }
})

vi.mock('../../packages/connector/src/control/command-journal.ts', () => ({
  claimCommand: (
    _handle: unknown,
    input: {
      command: {
        cmd_id: string
        action: string
        key_id: string
        nonce: string
        assignment_id: string
        farm_id: string
      }
      printerKey: string
    },
  ) => {
    const command = input.command
    const cmdId = command.cmd_id
    // The same command id, or the same key and nonce, is a replay.
    for (const row of journal.rows.values()) {
      if (row.cmdId === cmdId) return { ok: false, reason: 'replay' }
    }
    // An unfinished or unconfirmed row of this printer excludes the claim.
    const excluding =
      command.action === 'clear_hold'
        ? new Set(['claimed', 'write-started'])
        : new Set(['claimed', 'write-started', 'outcome-unknown'])
    if (command.action !== 'emergency_stop') {
      for (const row of journal.rows.values()) {
        if (!excluding.has(row.status)) continue
        if (row.assignmentId === command.assignment_id) {
          return { ok: false, reason: 'assignment-busy' }
        }
      }
    }
    journal.claims.push(cmdId)
    journal.rows.set(cmdId, {
      cmdId,
      action: command.action,
      assignmentId: command.assignment_id,
      status: 'claimed',
      reason: null,
    })
    return { ok: true, receipt: { cmdId } }
  },
  markWriteStarted: (_handle: unknown, receipt: { cmdId: string }) => {
    const row = journal.rows.get(receipt.cmdId)
    if (!row || row.status !== 'claimed') return false
    row.status = 'write-started'
    return true
  },
  finishCommand: (
    _handle: unknown,
    receipt: { cmdId: string },
    outcome: string,
    reason: string,
  ) => journal.finish(receipt, outcome, reason),
  finishCommandAt: (
    _handle: unknown,
    receipt: { cmdId: string },
    outcome: string,
    reason: string,
  ) => journal.finish(receipt, outcome, reason),
  hasReadyReleasableHold: () => false,
  releaseHoldsOnReady: () => {},
  clearUncertainHolds: () => true,
}))

const ORIGIN = 'https://farm.example'
const WALL_START = 1_760_000_000_000
const MONO_START = 50_000
const digest = () => randomBytes(32).toString('base64url')

type ResultFrame = {
  t: string
  command_id: string
  outcome: string
  code?: string
}

const openRelays: PauseCommandRelay[] = []

beforeEach(() => {
  journal.reset()
})

afterEach(async () => {
  const relays = openRelays.splice(0, openRelays.length)
  for (const relay of relays) relay.close()
  for (const relay of relays) await relay.settled
})

/**
 * One authenticated control peer, a local printer mapping and a fake driver.
 * The clock is explicit so every deadline of the relay and of the dispatcher
 * is a real bound on the sampled values instead of on wall time.
 */
async function relayFixture(options: { confirmState?: boolean } = {}) {
  const clock = {
    wall: WALL_START,
    mono: MONO_START,
    wallNow: () => clock.wall,
    monotonicNow: () => clock.mono,
    advance(ms: number) {
      clock.wall += ms
      clock.mono += ms
    },
  }
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const issuer = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const connector = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const jwk = await crypto.subtle.exportKey('jwk', browser.publicKey)
  const { publicKey, thumbprint } = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  const farmId = randomUUID()
  const agentId = randomUUID()
  const assignmentId = randomUUID()
  const printerKey = 'relay-boundary-printer'
  // Every peer of this fixture shares the assignment, the farm, the agent and
  // the printer; only the transport id and the authority epoch differ.
  const identity = {
    v: 1 as const,
    purpose: 'pause-rtc' as const,
    transport_id: randomUUID(),
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'boundary_account',
    key_id: randomUUID(),
    assignment_id: assignmentId,
    browser_public_key: publicKey,
    browser_thumbprint: thumbprint,
    connector_public_key_spki: spki.toString('base64url'),
    connector_fingerprint:
      'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
    credential_jti: randomUUID(),
    origin: ORIGIN,
    audience: 'open3dfarmmanager:pause',
    browser_nonce: digest(),
    connector_nonce: digest(),
    issued_at: clock.wall,
    expires_at: clock.wall + 30_000,
    offer_sha256: digest(),
    answer_sha256: digest(),
    browser_dtls: Array(32).fill('AA').join(':'),
    connector_dtls: Array(32).fill('BB').join(':'),
  }
  const registry = createPrinterBindingRegistry({ allowedOrigins: [ORIGIN] })
  const printerBinding = registry.provision({
    assignment_id: assignmentId,
    farm_id: farmId,
    agent_id: agentId,
    printer_key: printerKey,
    moonraker_origin: ORIGIN,
  })
  const phases: Array<{ admission_nonce?: string }> = []
  const results: ResultFrame[] = []
  let pauseCalls = 0
  let prepareCalls = 0
  const driver: PreparedPauseDriver = {
    prepare: async ({ binding: peerBinding }) => {
      prepareCalls++
      const mapping = readPrinterBinding(peerBinding)
      const observed = clock.mono
      relay.observe(peerBinding, {
        assignmentId: mapping?.assignment_id ?? '',
        printerKey: mapping?.printer_key ?? '',
        connectionGeneration: 1,
        sequence: 1,
        ready: true,
        printState: 'printing',
        readyObservedMono: observed,
        printStateObservedMono: observed,
        receivedMono: observed,
      })
      return { connectionGeneration: 1 }
    },
    closeAttempt: async () => {},
    pauseOnce: async ({ beforeSend }) => {
      if (!beforeSend()) return { acknowledged: false }
      pauseCalls++
      return { acknowledged: true }
    },
    waitForPaused: async ({ binding: peerBinding, after }) => {
      if (options.confirmState === false) return null
      clock.advance(10)
      const mapping = readPrinterBinding(peerBinding)
      const observed = clock.mono
      return {
        assignmentId: mapping?.assignment_id ?? '',
        printerKey: mapping?.printer_key ?? '',
        connectionGeneration: after.connectionGeneration,
        sequence: after.sequence + 1,
        ready: true,
        printState: 'paused',
        readyObservedMono: observed,
        printStateObservedMono: observed,
        receivedMono: observed,
      }
    },
  }
  const relay = createPauseCommandRelay({
    authority: {
      // Always-fresh stub: these boundaries exercise the relay, not the
      // offline lifetime of cached server authority.
      freshness: { freshAt: () => true },
      issuers: [
        { issuer: 'farm:issuer', kid: 'issuer-1', publicKey: issuer.publicKey },
      ],
    },
    clock: { wallNow: clock.wallNow, monotonicNow: clock.monotonicNow },
    journal: {} as unknown as CommandJournalHandle,
    driver,
    bindingFor: (id) => (id === assignmentId ? printerBinding : undefined),
  })
  openRelays.push(relay)

  /** One control peer of the shared assignment, with its own transport id. */
  async function makePeer(transportId = randomUUID()) {
    const binding = { ...identity, transport_id: transportId }
    const bindingHash = await controlBindingHash(binding)
    const peer = {
      transportId,
      binding,
      async open(): Promise<boolean> {
        const browserProofWire = encodeControlProof({
          v: 1,
          role: 'browser',
          binding,
          signature: await signControlSessionProof(
            binding,
            'browser',
            browser.privateKey,
          ),
        })
        const connectorProofWire = encodeControlProof({
          v: 1,
          role: 'connector',
          binding,
          signature: await signControlSessionProof(
            binding,
            'connector',
            connector.privateKey,
          ),
        })
        return relay.openPeer({
          binding,
          browserProofWire,
          connectorProofWire,
          sendPhase: (message) => {
            phases.push(message as { admission_nonce?: string })
            return true
          },
          sendResult: (result) => {
            results.push(result as ResultFrame)
            return true
          },
        })
      },
      lastNonce(): string {
        const phase = phases[phases.length - 1]
        const nonce = phase?.admission_nonce
        if (typeof nonce !== 'string')
          throw new Error('No admission nonce was sent')
        return nonce
      },
      async issueCapability(
        admissionNonce: string,
        capabilityId = randomUUID(),
      ) {
        const issuedAt = clock.wall
        const capability = await signPauseCapability(
          {
            v: 1,
            purpose: 'pause-authority',
            capability_id: capabilityId,
            kid: 'issuer-1',
            issuer: 'farm:issuer',
            audience: binding.audience,
            origin: binding.origin,
            issued_at: issuedAt,
            expires_at: Math.min(issuedAt + 30_000, binding.expires_at),
            account_id: binding.account_id,
            role: 'operator',
            farm_id: binding.farm_id,
            agent_id: binding.agent_id,
            key_id: binding.key_id,
            assignment_id: binding.assignment_id,
            transport_id: binding.transport_id,
            browser_public_key: publicKey,
            browser_thumbprint: thumbprint,
            connector_fingerprint: binding.connector_fingerprint,
            credential_jti: binding.credential_jti,
            printer_key: printerKey,
            control_binding_sha256: bindingHash,
            admission_nonce: admissionNonce,
            actions: ['pause'],
          },
          issuer.privateKey,
        )
        const proof = await signPauseAdmissionProof(
          {
            v: 1,
            purpose: 'pause-admission',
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
            issued_at: issuedAt,
            expires_at: issuedAt + 8_000,
          },
          browser.privateKey,
        )
        return {
          capabilityId,
          capabilityWire: encodePauseCapability(capability),
          admissionProofWire: encodePauseAdmissionProof(proof),
        }
      },
      async signCommand(
        overrides: { capabilityId?: string; assignmentId?: string } = {},
      ) {
        const issuedAt = clock.wall
        return signCommandV2(
          {
            v: 2,
            purpose: 'printer-pause',
            cmd_id: randomUUID(),
            farm_id: binding.farm_id,
            agent_id: binding.agent_id,
            account_id: binding.account_id,
            key_id: binding.key_id,
            transport_id: binding.transport_id,
            capability_id: overrides.capabilityId ?? randomUUID(),
            assignment_id: overrides.assignmentId ?? binding.assignment_id,
            action: 'pause',
            args: {},
            issued_at: issuedAt,
            expires_at: issuedAt + 5_000,
            nonce: randomBytes(16).toString('base64url'),
          },
          browser.privateKey,
        )
      },
      admit(
        capabilityWire: string,
        admissionProofWire: string,
      ): Promise<unknown> {
        return relay.admitPeer({
          transportId,
          capabilityWire,
          admissionProofWire,
        })
      },
      command(wire: string): Promise<string> {
        return relay.commandPeer({ transportId, wire })
      },
    }
    return peer
  }

  return {
    relay,
    assignmentId,
    phases,
    results,
    makePeer,
    pauseCalls: () => pauseCalls,
    prepareCalls: () => prepareCalls,
  }
}

describe('pause command relay boundaries', () => {
  test('a command signed for a superseded authority epoch never reaches the printer', async () => {
    const f = await relayFixture()
    const peer = await f.makePeer()
    expect(await peer.open()).toBe(true)
    const first = await peer.issueCapability(peer.lastNonce())
    expect(
      await peer.admit(first.capabilityWire, first.admissionProofWire),
    ).toEqual({ ok: true })

    // The epoch is superseded: the peer is sealed and a new one takes the same
    // transport id with a capability of its own.
    f.relay.closePeer(peer.transportId)
    const successor = await f.makePeer(peer.transportId)
    expect(await successor.open()).toBe(true)
    const second = await successor.issueCapability(successor.lastNonce())
    expect(
      await successor.admit(second.capabilityWire, second.admissionProofWire),
    ).toEqual({ ok: true })
    expect(second.capabilityId).not.toBe(first.capabilityId)

    // The late command of the superseded epoch arrives on the live peer.
    const stale = await successor.signCommand({
      capabilityId: first.capabilityId,
    })
    expect(await successor.command(encodeCommandV2(stale))).toBe('rejected')
    expect(f.pauseCalls()).toBe(0)
    expect(f.prepareCalls()).toBe(0)
    expect(f.relay.diagnostics().applied).toBe(0)
    expect(f.relay.diagnostics().lastReason).toBe('scope')
    // The refusal is correlated with the command that was refused.
    expect(f.results).toEqual([
      { t: 'control.result', command_id: stale.cmd_id, outcome: 'rejected' },
    ])
    // The superseded epoch never reached the durable journal.
    expect(journal.claims).toEqual([])
  })

  test('a command that targets another assignment never pauses the local printer', async () => {
    const f = await relayFixture()
    const peer = await f.makePeer()
    expect(await peer.open()).toBe(true)
    const epoch = await peer.issueCapability(peer.lastNonce())
    expect(
      await peer.admit(epoch.capabilityWire, epoch.admissionProofWire),
    ).toEqual({ ok: true })

    // The capability is the admitted one, but the command names another
    // assignment: the target of the pause is not the local printer.
    const foreign = await peer.signCommand({
      capabilityId: epoch.capabilityId,
      assignmentId: randomUUID(),
    })
    expect(await peer.command(encodeCommandV2(foreign))).toBe('rejected')
    expect(f.pauseCalls()).toBe(0)
    expect(f.prepareCalls()).toBe(0)
    expect(f.relay.diagnostics().applied).toBe(0)
    expect(f.results).toEqual([
      { t: 'control.result', command_id: foreign.cmd_id, outcome: 'rejected' },
    ])
    expect(journal.claims).toEqual([])
  })

  test('an undecodable command wire is refused without a result frame and keeps the peer command slot', async () => {
    const f = await relayFixture()
    const peer = await f.makePeer()
    expect(await peer.open()).toBe(true)
    const epoch = await peer.issueCapability(peer.lastNonce())
    expect(
      await peer.admit(epoch.capabilityWire, epoch.admissionProofWire),
    ).toEqual({ ok: true })

    // Without a decoded command id there is no correlation for a result frame.
    expect(await peer.command('not-a-signed-command')).toBe('rejected')
    expect(f.results).toHaveLength(0)
    expect(f.relay.diagnostics().lastReason).toBe('invalid-command')
    expect(f.pauseCalls()).toBe(0)

    // The refused wire never became a command: the single command slot of the
    // peer is intact and the next signed command still runs.
    const signed = await peer.signCommand({ capabilityId: epoch.capabilityId })
    expect(await peer.command(encodeCommandV2(signed))).toBe('applied')
    expect(f.pauseCalls()).toBe(1)
    expect(f.results).toEqual([
      { t: 'control.result', command_id: signed.cmd_id, outcome: 'applied' },
    ])
  })

  test('an uncertain outcome is never retried, never re-dispatched and stays unknown', async () => {
    const f = await relayFixture({ confirmState: false })
    const peer = await f.makePeer()
    expect(await peer.open()).toBe(true)
    const epoch = await peer.issueCapability(peer.lastNonce())
    expect(
      await peer.admit(epoch.capabilityWire, epoch.admissionProofWire),
    ).toEqual({ ok: true })

    // The pause was handed to the printer, but the paused state never came
    // back: the outcome is uncertain, never a clean rejection.
    const signed = await peer.signCommand({ capabilityId: epoch.capabilityId })
    expect(await peer.command(encodeCommandV2(signed))).toBe('outcome-unknown')
    expect(f.pauseCalls()).toBe(1)
    expect(f.results).toEqual([
      {
        t: 'control.result',
        command_id: signed.cmd_id,
        outcome: 'outcome-unknown',
      },
    ])
    // The uncertain row stays durable and unknown: it is never rewritten as
    // applied and never silently dropped.
    expect(journal.rows.get(signed.cmd_id)?.status).toBe('outcome-unknown')

    // A later command of the same peer releases nothing and resends nothing.
    const later = await peer.signCommand({ capabilityId: epoch.capabilityId })
    expect(await peer.command(encodeCommandV2(later))).toBe('outcome-unknown')
    expect(f.pauseCalls()).toBe(1)
    expect(f.results).toHaveLength(1)
    expect(journal.claims).toEqual([signed.cmd_id])
  })

  test('an uncertain pause holds the printer and never lets a second peer pause it again', async () => {
    const f = await relayFixture({ confirmState: false })
    const first = await f.makePeer()
    expect(await first.open()).toBe(true)
    const firstEpoch = await first.issueCapability(first.lastNonce())
    expect(
      await first.admit(
        firstEpoch.capabilityWire,
        firstEpoch.admissionProofWire,
      ),
    ).toEqual({ ok: true })
    const signed = await first.signCommand({
      capabilityId: firstEpoch.capabilityId,
    })
    expect(await first.command(encodeCommandV2(signed))).toBe('outcome-unknown')
    expect(f.pauseCalls()).toBe(1)

    // A second peer of the same assignment arrives with its own epoch and its
    // own signed command: the unconfirmed pause still holds the printer.
    const second = await f.makePeer()
    expect(await second.open()).toBe(true)
    const secondEpoch = await second.issueCapability(second.lastNonce())
    expect(
      await second.admit(
        secondEpoch.capabilityWire,
        secondEpoch.admissionProofWire,
      ),
    ).toEqual({ ok: true })
    const other = await second.signCommand({
      capabilityId: secondEpoch.capabilityId,
    })
    expect(await second.command(encodeCommandV2(other))).toBe('rejected')
    expect(f.relay.diagnostics().lastReason).toBe('busy')
    // The printer was never paused a second time.
    expect(f.pauseCalls()).toBe(1)
    expect(f.prepareCalls()).toBe(1)
    expect(f.results).toEqual([
      {
        t: 'control.result',
        command_id: signed.cmd_id,
        outcome: 'outcome-unknown',
      },
      { t: 'control.result', command_id: other.cmd_id, outcome: 'rejected' },
    ])
    expect(journal.claims).toEqual([signed.cmd_id])
  })

  test('a second capability after a successful admission is refused and revokes the admitted authority', async () => {
    const f = await relayFixture()
    const peer = await f.makePeer()
    expect(await peer.open()).toBe(true)
    const first = await peer.issueCapability(peer.lastNonce())
    expect(
      await peer.admit(first.capabilityWire, first.admissionProofWire),
    ).toEqual({ ok: true })
    expect(f.relay.admittedHandle(peer.transportId)).toBeDefined()

    // A capability of another epoch never replaces the admitted authority.
    const second = await peer.issueCapability(peer.lastNonce())
    expect(
      await f.relay.admitPeer({
        transportId: peer.transportId,
        capabilityWire: second.capabilityWire,
      }),
    ).toEqual({ ok: false, reason: 'invalid-admission' })
    expect(f.relay.admittedHandle(peer.transportId)).toBeUndefined()
    expect(f.relay.diagnostics().peers).toBe(0)

    // The revoked authority releases no command at all.
    const signed = await peer.signCommand({ capabilityId: first.capabilityId })
    expect(await peer.command(encodeCommandV2(signed))).toBe('rejected')
    expect(f.pauseCalls()).toBe(0)
    expect(f.results).toHaveLength(0)
  })

  test('a command for an unknown transport id is refused and sends nothing', async () => {
    const f = await relayFixture()
    const peer = await f.makePeer()
    const signed = await peer.signCommand()
    expect(
      await f.relay.commandPeer({
        transportId: randomUUID(),
        wire: encodeCommandV2(signed),
      }),
    ).toBe('rejected')
    expect(f.pauseCalls()).toBe(0)
    expect(f.results).toHaveLength(0)
    expect(journal.claims).toEqual([])
  })
})
