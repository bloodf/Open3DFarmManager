import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { sendLibraryReplay } from '../../apps/farm/app/utils/replay-live.ts'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import {
  createPauseCommandClient,
  pauseCommandResultWaitMs,
  type PauseCommandIssuer,
  type PauseResultDriverFamily,
} from '../../apps/farm/app/utils/webrtc/pause-command-client.ts'
import { openFarmPauseControl } from '../../apps/farm/app/utils/webrtc/farm-pause-control.ts'
import {
  controlBindingHash,
  encodeControlProof,
  signControlSessionProof,
} from '../../packages/farm-protocol/src/control-session-binding.ts'
import { decodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import { signPauseCapability } from '../../packages/farm-protocol/src/pause-capability.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import type { ExtendedControlAction } from '../../packages/farm-protocol/src/control-actions.ts'
import type {
  PauseCommandMessage,
  PauseCommandOutcome,
  PausePhaseMessage,
  PauseResultMessage,
} from '../../packages/connector/src/webrtc/pause-control-session.ts'

const digest = () => randomBytes(32).toString('base64url')

/**
 * Synthetic browser enrollment with a real nonextractable P-256 key and a
 * local issuer double. No server, no network, no browser and no RTC.
 */
async function clientFixture(
  options: {
    holdIssuer?: boolean
    challengeGate?: Promise<void>
    onChallenge?: () => void
    monotonicNow?: () => number
    actions?: ExtendedControlAction[]
    driverFamily?: PauseResultDriverFamily
  } = {},
) {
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
  const now = Date.now()
  const transportId = randomUUID()
  const binding = {
    v: 1 as const,
    purpose: 'pause-rtc' as const,
    transport_id: transportId,
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'legacy_account',
    key_id: randomUUID(),
    assignment_id: randomUUID(),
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
  const bindingHash = await controlBindingHash(binding)
  const phases: PausePhaseMessage[] = []
  const commands: PauseCommandMessage[] = []
  const outcomes: string[] = []
  let commandAttempts = 0
  let refuseCommand = false
  let refusePhase = false
  let throwCommand = false
  let thenableCommand = false
  let reentrantAbort: (() => void) | undefined
  let throwObserver = false
  const nonce = digest()
  const commandIssuer: PauseCommandIssuer = {
    async challenge({ admissionNonce, signal }) {
      options.onChallenge?.()
      if (options.challengeGate) await options.challengeGate
      if (options.holdIssuer) {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        })
      }
      // One clock reading: two reads straddling a millisecond boundary give
      // an 8001 ms lifetime that the challenge schema rejects.
      const issuedAt = Date.now()
      return {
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
        issued_at: issuedAt,
        expires_at: issuedAt + 8000,
      }
    },
    async capability() {
      const issuedAt = Date.now()
      return signPauseCapability(
        {
          v: 1,
          purpose: 'pause-authority',
          capability_id: randomUUID(),
          kid: 'issuer-1',
          issuer: 'farm:issuer',
          audience: binding.audience,
          origin: binding.origin,
          issued_at: issuedAt,
          expires_at: Math.min(issuedAt + 30000, binding.expires_at),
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
          printer_key: 'printer-key',
          control_binding_sha256: bindingHash,
          admission_nonce: nonce,
          actions: options.actions ?? ['pause'],
        },
        issuer.privateKey,
      )
    },
  }
  const client = createPauseCommandClient({
    privateKey: browser.privateKey,
    ...(options.driverFamily ? { driverFamily: options.driverFamily } : {}),
    now: () => Date.now(),
    monotonicNow: options.monotonicNow ?? (() => performance.now()),
    onOutcome: (outcome) => {
      outcomes.push(outcome)
      if (throwObserver) throw new Error('Observer fault')
    },
    transport: {
      sendPhase: (message) => {
        if (refusePhase) return false
        phases.push(message)
        return true
      },
      sendCommand: (message) => {
        commandAttempts++
        if (reentrantAbort) {
          const abort = reentrantAbort
          reentrantAbort = undefined
          // The frame is already on its way when the session is aborted.
          commands.push(message)
          abort()
          return true
        }
        if (throwCommand) throw new Error('Transport fault')
        if (thenableCommand) return Promise.resolve(true) as unknown as boolean
        if (refuseCommand) return false
        commands.push(message)
        return true
      },
    },
    issuer: commandIssuer,
  })
  onTestFinished(() => client.abort())
  return {
    binding,
    client,
    phases,
    commands,
    outcomes,
    get commandAttempts() {
      return commandAttempts
    },
    browserProofWire,
    connectorProofWire,
    issuer,
    commandIssuer,
    privateKey: browser.privateKey,
    publicKey,
    setRefuseCommand(value: boolean) {
      refuseCommand = value
    },
    setRefusePhase(value: boolean) {
      refusePhase = value
    },
    setThrowCommand(value: boolean) {
      throwCommand = value
    },
    setThenableCommand(value: boolean) {
      thenableCommand = value
    },
    setThrowObserver(value: boolean) {
      throwObserver = value
    },
    abortOnCommand(abort: () => void) {
      reentrantAbort = abort
    },
    proofsReady() {
      client.proofsReady({
        binding,
        deadlineMonoMs: performance.now() + 30000,
        browserProofWire,
        connectorProofWire,
      })
    },
    nonceFrame() {
      const issuedAt = Date.now()
      return {
        v: 1 as const,
        transport_id: transportId,
        seq: 1,
        t: 'control.admission-nonce' as const,
        admission_nonce: nonce,
        issued_at: issuedAt,
        expires_at: issuedAt + 8000,
      }
    },
    resultFrame(
      commandId: string,
      outcome: PauseCommandOutcome,
      detail: Pick<PauseResultMessage, 'code' | 'message'> = {},
    ) {
      return {
        v: 1 as const,
        transport_id: transportId,
        seq: 4,
        t: 'control.result' as const,
        command_id: commandId,
        outcome,
        ...detail,
      }
    },
  }
}

const args = { sha256: 'a'.repeat(64) }

type Fixture = Awaited<ReturnType<typeof clientFixture>>

/** The browser client alone, shaped as the control the replay send uses. */
function clientControl(f: Fixture) {
  return {
    issueControlCommand: (action: 'start_library_print', input: typeof args) =>
      f.client.issueControlCommand(action, input),
    close: () => f.client.abort(),
    dispose: async () => {
      await f.client.settled
    },
  }
}

/** Starts a replay and resolves once the command reached the mock transport. */
async function replayUntilHandoff(f: Fixture) {
  f.proofsReady()
  f.client.phase(f.nonceFrame())
  const handed = new Promise<void>((resolve) => f.abortOnCommand(resolve))
  const connect = vi.fn(async () => clientControl(f))
  const settled = vi.fn()
  const result = sendLibraryReplay(connect, args)
  void result.then(settled)
  await handed
  return { connect, result, settled }
}

/**
 * The real session wrapper over a mock signalling transport. Resolving on
 * `ready` and rejecting on `failed` or `settled` follows `connectFiles`, which
 * lives in a Vue composable and cannot be called here.
 */
async function openSession(
  f: Fixture,
  onState: Parameters<Parameters<typeof sendLibraryReplay>[0]>[0],
  onCommand: (
    message: PauseCommandMessage,
    reply: (frame: ReturnType<Fixture['resultFrame']>) => void,
  ) => void,
) {
  let control!: ReturnType<typeof openFarmPauseControl>
  await new Promise<void>((resolve, reject) => {
    control = openFarmPauseControl({
      accountId: f.binding.account_id,
      farmId: f.binding.farm_id,
      keyId: f.binding.key_id,
      agentId: f.binding.agent_id,
      assignmentId: f.binding.assignment_id,
      resolveKey: async () => ({
        publicKey: f.publicKey,
        privateKey: f.privateKey,
        origin: f.binding.origin,
        audience: f.binding.audience,
      }),
      issuer: f.commandIssuer,
      onState: (state) => {
        onState(state)
        if (state.kind === 'ready') resolve()
        if (state.kind === 'failed' || state.kind === 'settled')
          reject(new Error('File session closed'))
      },
      createSignalling: (_scope, options) => ({
        start: async () => {
          options.onProofsReady?.({
            binding: f.binding,
            deadlineMonoMs: performance.now() + 30000,
            browserProofWire: f.browserProofWire,
            connectorProofWire: f.connectorProofWire,
          })
          options.onPhase?.(f.nonceFrame())
        },
        close: () => {},
        dispose: async () => {},
        sendPhase: () => true,
        sendCommand: (message) => {
          onCommand(message, (frame) => options.onData?.(frame))
          return true
        },
      }),
    })
    onTestFinished(() => control.close())
  })
  return control
}

describe('replay command certainty', () => {
  it.each(['disconnect', 'refused', 'faulted'] as const)(
    'never retries after command handoff: %s',
    async (mode) => {
      const f = await clientFixture({ actions: ['start_library_print'] })
      f.proofsReady()
      f.client.phase(f.nonceFrame())
      if (mode === 'disconnect') f.abortOnCommand(() => f.client.abort())
      if (mode === 'refused') f.setRefuseCommand(true)
      if (mode === 'faulted') f.setThrowCommand(true)
      const connect = vi.fn(async () => clientControl(f))
      expect(await sendLibraryReplay(connect, args)).toEqual({
        outcome: 'outcome-unknown',
      })
      expect(connect).toHaveBeenCalledTimes(1)
      expect(f.client.state.commandSent).toBe(true)
      expect(f.commandAttempts).toBe(1)
      expect(f.commands.length).toBe(mode === 'disconnect' ? 1 : 0)
      if (mode === 'disconnect')
        expect(decodeCommandV2(f.commands[0]!.wire).action).toBe(
          'start_library_print',
        )
    },
  )

  it('stays unknown after the result wait ends, whatever arrives late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    const f = await clientFixture({ actions: ['start_library_print'] })
    const { connect, result, settled } = await replayUntilHandoff(f)
    const commandId = decodeCommandV2(f.commands[0]!.wire).cmd_id
    const wait = pauseCommandResultWaitMs(
      'unknown',
      'start_library_print',
      args,
    )
    await vi.advanceTimersByTimeAsync(wait - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    // The race lost by one tick: a codeless `not-sent` after the timeout.
    f.client.data(f.resultFrame(commandId, 'not-sent'))
    // Well past both retry delays of the replay send.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await result).toEqual({ outcome: 'outcome-unknown' })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(f.commandAttempts).toBe(1)
    expect(f.commands.length).toBe(1)
  })

  it('keeps a reasoned result that arrives one tick before the wait ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    const f = await clientFixture({ actions: ['start_library_print'] })
    const { connect, result } = await replayUntilHandoff(f)
    const commandId = decodeCommandV2(f.commands[0]!.wire).cmd_id
    await vi.advanceTimersByTimeAsync(
      pauseCommandResultWaitMs('unknown', 'start_library_print', args) - 1,
    )
    f.client.data(f.resultFrame(commandId, 'applied'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await result).toEqual({ outcome: 'applied' })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(f.commandAttempts).toBe(1)
  })

  it.each([
    { outcome: 'not-sent', code: 'guard-denied' },
    { outcome: 'not-sent', message: 'A impressora está ocupada.' },
    { outcome: 'outcome-unknown', code: 'state' },
  ] as const)(
    'passes a Connector result on with its reason and sends once: %o',
    async ({ outcome, ...detail }) => {
      const f = await clientFixture({ actions: ['start_library_print'] })
      const sent: PauseCommandMessage[] = []
      const connect = vi.fn((onState: Parameters<typeof openSession>[1]) =>
        openSession(f, onState, (message, reply) => {
          sent.push(message)
          const { cmd_id } = decodeCommandV2(message.wire)
          queueMicrotask(() => reply(f.resultFrame(cmd_id, outcome, detail)))
        }),
      )
      expect(await sendLibraryReplay(connect, args)).toEqual({
        outcome,
        ...detail,
      })
      expect(connect).toHaveBeenCalledTimes(1)
      expect(sent.length).toBe(1)
    },
  )
})
