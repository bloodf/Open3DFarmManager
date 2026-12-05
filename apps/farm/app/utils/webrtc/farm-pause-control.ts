import type { FileListExtra } from '../../../../../packages/farm-protocol/src/file-list.ts'
import {
  controlRoleAllowed,
  ExtendedControlAction,
  type ControlResultCode,
} from '../../../../../packages/farm-protocol/src/control-actions.ts'
import type {
  PauseCommandOutcome,
  PauseProofsReady,
} from '../../../../../packages/connector/src/webrtc/pause-control-session.ts'
import { PauseBrowserSignallingClient } from './pause-signalling-client.ts'
import {
  createPauseCommandClient,
  type PauseResultDriverFamily,
  type PauseCommandIssuer,
  type BeforeCommandHandoff,
} from './pause-command-client.ts'
import { createPauseCommandIssuer } from './pause-command-issuer.ts'
import type { RecoveryTransport } from '../replay-recovery-controller'

/** A capability with less validity than this is never offered for a pause. */
export const PAUSE_CAPABILITY_MARGIN_MS = 3000

export type FarmPauseControlState =
  | { kind: 'connecting' }
  /** Admitted peer with a fresh signed capability, valid until `expiresAt` (wall). */
  | { kind: 'ready'; expiresAt: number }
  | { kind: 'sending' }
  | {
      kind: 'settled'
      outcome: PauseCommandOutcome
      code?: ControlResultCode
      message?: string
    }
  | { kind: 'failed'; reason: FarmPauseFailure }

/** `not-ready`: no fresh capability in time, often a wrong device clock. */
export type FarmPauseFailure =
  'unavailable' | 'not-ready' | 'expired' | 'closed'

/** A session that is not ready by then fails closed. */
export const PAUSE_READY_DEADLINE_MS = 15_000

/** Minimum gap between two re-admissions of one control session. */
export const PAUSE_READMIT_DEBOUNCE_MS = 5_000
/** A control session never re-admits more often than this in total. */
export const PAUSE_READMIT_MAX = 3
/**
 * The Connector serves one control session at a time and waits at least 1 s
 * before listening again. The margin covers its own disposal and reconnection.
 */
export const PAUSE_READMIT_RELISTEN_MS = 2_000

export type FarmPauseKey = Readonly<{
  publicKey: unknown
  privateKey: CryptoKey
  /** Pause metadata: same-origin HTTPS origin and pause audience. */
  origin: string
  audience: string
}>

type Signalling = Pick<
  PauseBrowserSignallingClient,
  'start' | 'close' | 'dispose' | 'sendPhase' | 'sendCommand'
> &
  Partial<
    Pick<
      PauseBrowserSignallingClient,
      'listFiles' | 'sendFile' | 'recoveryTransport'
    >
  >
type SignallingOptions = NonNullable<
  ConstructorParameters<typeof PauseBrowserSignallingClient>[1]
>

export type FarmPauseControlInput = Readonly<{
  accountId: string
  farmId: string
  keyId: string
  agentId: string
  assignmentId: string
  driverFamily?: PauseResultDriverFamily
  /** Resolves the approved local key and the pause metadata, or throws. */
  resolveKey(signal: AbortSignal): Promise<FarmPauseKey>
  onState(state: FarmPauseControlState): void
  now?: () => number
  /** Test seams; production uses the maintained clients. */
  createSignalling?: (
    scope: ConstructorParameters<typeof PauseBrowserSignallingClient>[0],
    options: SignallingOptions,
  ) => Signalling
  issuer?: PauseCommandIssuer
  beforeCommandHandoff?: BeforeCommandHandoff
  current?(): boolean
}>

/**
 * One pause control session for one assignment: authenticated pause RTC,
 * issued capability, then at most one signed command over the data channel.
 * Nothing is sent over HTTP except the capability issuance, and nothing is
 * ever retried. Closing ends the session; a new pause needs a new session.
 */
export function openFarmPauseControl(input: FarmPauseControlInput) {
  const now = input.now ?? Date.now
  const controller = new AbortController()
  let state: FarmPauseControlState = { kind: 'connecting' }
  let signalling: Signalling | undefined
  let command: ReturnType<typeof createPauseCommandClient> | undefined
  let capabilityExpiresAt: number | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let resultCode: ControlResultCode | undefined
  let disposed: Promise<void> | undefined
  // The actions the current capability was issued with, from the issuer.
  let admittedActions: readonly ExtendedControlAction[] = []
  // The role the issuer signed into that capability.
  let admittedRole: string | undefined
  // Disposal of the transport replaced by the latest re-admission.
  let replaced: Promise<unknown> = Promise.resolve()
  // Bumped on every re-admission: callbacks of an older session are ignored.
  let generation = 0
  let readmissions = 0
  let lastReadmitAt = Number.NEGATIVE_INFINITY
  let lastReadmitKey = ''
  function set(next: FarmPauseControlState) {
    // A settled outcome or failure is final for this session.
    if (state.kind === 'settled' || state.kind === 'failed') return
    state = next
    try {
      input.onState(next)
    } catch {
      // Rendering never changes the command path.
    }
  }
  function fail(reason: FarmPauseFailure) {
    if (state.kind === 'sending') return
    set({ kind: 'failed', reason })
    close()
  }
  let readyDeadline: ReturnType<typeof setTimeout>
  function armReadyDeadline() {
    clearTimeout(readyDeadline)
    readyDeadline = setTimeout(() => {
      if (state.kind === 'connecting') fail('not-ready')
    }, PAUSE_READY_DEADLINE_MS)
  }
  armReadyDeadline()
  function close() {
    clearTimeout(readyDeadline)
    clearTimeout(expiry)
    controller.abort()
    command?.abort()
    signalling?.close()
  }
  const baseIssuer = input.issuer ?? createPauseCommandIssuer()
  const issuer: PauseCommandIssuer = Object.freeze({
    challenge: (value) => baseIssuer.challenge(value),
    async capability(value) {
      const issued = await baseIssuer.capability(value)
      capabilityExpiresAt = issued.expires_at
      admittedActions = [...issued.actions]
      admittedRole = issued.role
      return issued
    },
  })
  async function start() {
    const mine = generation
    let key: FarmPauseKey
    try {
      key = await input.resolveKey(controller.signal)
    } catch {
      if (mine === generation) fail('unavailable')
      return
    }
    if (controller.signal.aborted || mine !== generation) return
    const current = () => mine === generation
    command = createPauseCommandClient({
      privateKey: key.privateKey,
      issuer,
      ...(input.driverFamily ? { driverFamily: input.driverFamily } : {}),
      signal: controller.signal,
      ...(input.beforeCommandHandoff
        ? { beforeCommandHandoff: input.beforeCommandHandoff }
        : {}),
      current: () => current() && (input.current?.() ?? true),
      transport: {
        sendPhase(message) {
          if (!current()) return false
          const sent = signalling?.sendPhase(message) ?? false
          if (sent && message.t === 'control.admission-proof') admitted()
          return sent
        },
        sendCommand: (message) =>
          current() ? (signalling?.sendCommand(message) ?? false) : false,
      },
      onOutcome: (outcome, code, message) => {
        if (!current()) return
        resultCode = code
        set({
          kind: 'settled',
          outcome,
          ...(code ? { code } : {}),
          ...(message ? { message } : {}),
        })
      },
    })
    const create =
      input.createSignalling ??
      ((scope, options) => new PauseBrowserSignallingClient(scope, options))
    try {
      signalling = create(
        {
          accountId: input.accountId,
          farmId: input.farmId,
          origin: key.origin,
          audience: key.audience,
          keyId: input.keyId,
          agentId: input.agentId,
          assignmentId: input.assignmentId,
          publicKey: key.publicKey,
          privateKey: key.privateKey,
        },
        {
          signal: controller.signal,
          onProofsReady: (ready: PauseProofsReady) =>
            current() && command?.proofsReady(ready),
          onPhase: (frame) => current() && command?.phase(frame),
          onData: (frame) => current() && command?.data(frame),
          onTerminal: () => current() && fail('closed'),
        },
      )
    } catch {
      fail('unavailable')
      return
    }
    void signalling.start().catch(() => current() && fail('unavailable'))
  }
  /** Resolves after the Connector's re-listen delay, or at once when closed. */
  function relistenDelay(): Promise<void> {
    return new Promise((resolve) => {
      if (controller.signal.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, PAUSE_READMIT_RELISTEN_MS)
      controller.signal.addEventListener('abort', done, { once: true })
    })
  }
  /** Admits again only after the old transport ended on both sides. */
  async function restart() {
    await replaced
    await relistenDelay()
    if (controller.signal.aborted) return
    armReadyDeadline()
    await start()
  }
  /**
   * Fresh advertised controls the current capability does not cover. Admission
   * is one-shot per transport, so a capability issued while a collection hold
   * hid start actions never grows by itself: the session is admitted again.
   */
  function controlsChanged(
    controls: readonly unknown[] | undefined,
    fresh: boolean,
  ): boolean {
    if (
      !fresh ||
      !Array.isArray(controls) ||
      state.kind !== 'ready' ||
      controller.signal.aborted
    )
      return false
    const advertised = new Set<unknown>(controls)
    // The issuer never grants an action the role lacks: not a reason to ask.
    const missing = ExtendedControlAction.options.filter(
      (action) =>
        advertised.has(action) &&
        !admittedActions.includes(action) &&
        admittedRole !== undefined &&
        controlRoleAllowed(admittedRole, action),
    )
    if (!missing.length) return false
    const key = missing.join(',')
    const at = now()
    // Debounced and bounded: the same missing set is asked for only once.
    if (
      key === lastReadmitKey ||
      at - lastReadmitAt < PAUSE_READMIT_DEBOUNCE_MS ||
      readmissions >= PAUSE_READMIT_MAX
    )
      return false
    lastReadmitKey = key
    lastReadmitAt = at
    readmissions++
    // Only the transport is replaced. No command is ever sent again.
    generation++
    clearTimeout(expiry)
    const previous = { command, signalling }
    command = undefined
    signalling = undefined
    capabilityExpiresAt = undefined
    admittedActions = []
    admittedRole = undefined
    previous.command?.abort()
    previous.signalling?.close()
    // A failed disposal still ends here; a busy Connector then fails closed.
    replaced = Promise.resolve(previous.signalling?.dispose(3000)).catch(
      () => {},
    )
    set({ kind: 'connecting' })
    armReadyDeadline()
    void restart()
    return true
  }
  function admitted() {
    const expiresAt = capabilityExpiresAt
    const remaining =
      expiresAt === undefined
        ? 0
        : expiresAt - PAUSE_CAPABILITY_MARGIN_MS - now()
    if (remaining <= 0) {
      // A capability already expired by this device's clock was never usable.
      fail('not-ready')
      return
    }
    // Defer: this runs inside the transport callback of the command client.
    queueMicrotask(() => {
      if (state.kind !== 'connecting') return
      clearTimeout(readyDeadline)
      set({ kind: 'ready', expiresAt: expiresAt! })
      expiry = setTimeout(() => {
        if (state.kind === 'ready') fail('expired')
      }, remaining)
    })
  }
  async function issueControlCommand(
    action: ExtendedControlAction,
    args: Record<string, unknown> = {},
  ): Promise<PauseCommandOutcome | undefined> {
    if (state.kind !== 'ready' || !command) return undefined
    if (now() >= state.expiresAt - PAUSE_CAPABILITY_MARGIN_MS) {
      fail('expired')
      return undefined
    }
    clearTimeout(expiry)
    set({ kind: 'sending' })
    const outcome = await command.issueControlCommand(action, args)
    set({
      kind: 'settled',
      outcome,
      ...(resultCode ? { code: resultCode } : {}),
    })
    close()
    return outcome
  }
  void start()
  return Object.freeze({
    /** Sends the single signed pause. Only valid in the `ready` state. */
    issueControlCommand,
    /**
     * Reports the printer's advertised controls. Re-admits the session once
     * when fresh controls include an action the capability lacks.
     */
    controlsChanged,
    /** Actions of the current capability; empty until admitted. */
    get admittedActions(): readonly ExtendedControlAction[] {
      return admittedActions
    },
    async listFiles(
      printerKey: string,
      directory?: string,
      download?: string,
      config?: FileListExtra,
    ) {
      if (
        state.kind !== 'ready' ||
        controller.signal.aborted ||
        !signalling?.listFiles
      )
        throw Error('File list unavailable')
      return signalling.listFiles(printerKey, directory, download, config)
    },
    async sendFile(
      ...args: Parameters<PauseBrowserSignallingClient['sendFile']>
    ) {
      if (
        state.kind !== 'ready' ||
        controller.signal.aborted ||
        !signalling?.sendFile
      )
        throw Error('File transfer unavailable')
      return signalling.sendFile(...args)
    },
    /**
     * The recovery transport of the current ready session, or `undefined` when
     * the peer never opted in. Exposing it mounts no UI, activates no
     * persistence and sends nothing on its own.
     */
    recoveryTransport(): RecoveryTransport | undefined {
      if (
        state.kind !== 'ready' ||
        controller.signal.aborted ||
        !signalling?.recoveryTransport
      )
        return undefined
      return signalling.recoveryTransport()
    },
    pause: () => issueControlCommand('pause'),
    close() {
      if (state.kind === 'connecting' || state.kind === 'ready') fail('closed')
      else close()
    },
    /** Resolves once the transport and the command client actually settled. */
    dispose(): Promise<void> {
      close()
      disposed ??= Promise.allSettled([
        replaced,
        command?.settled,
        signalling?.dispose(3000),
      ]).then(() => {})
      return disposed
    },
  })
}
export type FarmPauseControl = ReturnType<typeof openFarmPauseControl>
