import {
  API_DISPATCH_QUERY_SUPPORT_HEADER,
  API_QUERY_SUPPORT_HEADER,
  API_SPOOL_QUERY_SUPPORT_HEADER,
  type ApiQueryInput,
  MAX_API_QUERY_ITEMS,
  MAX_API_QUERY_RESULT_BYTES,
  ApiQueryResult,
  type ApiQueryReply,
  type ApiQueryRequest,
} from '../../../../packages/farm-protocol/src/api-query.ts'
import { API_REFUSAL_MESSAGE_SUPPORT_HEADER } from '../../../../packages/farm-protocol/src/api-envelope.ts'
import type {
  EnvelopeInbox,
  IntegrationDeliveryService,
} from './integration-delivery.ts'
import type { IncomingMessage } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createLogger } from '../../../../packages/shared/src/log.ts'
import type { SessionConfig } from 'nuxt/server'
import {
  decodeSignallingClientFrame,
  encodeSignallingServerFrame,
  SignallingServerFrame,
  SIGNALLING_RATE_LIMIT_CLOSE_CODE,
} from '../../../../packages/farm-protocol/src/signalling-socket.ts'
import {
  EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  ExpandedInventoryClientControl,
  decodeNegotiatedSignallingClientFrame,
  encodeExpandedInventoryServerFrame,
  expandedInventoryCarrierDecision,
  type ExpandedInventoryEndpointSupport,
} from '../../../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  decodePauseSignallingClientFrame,
  encodePauseSignallingServerFrame,
  type PauseSignallingServerFrame,
} from '../../../../packages/farm-protocol/src/pause-signalling.ts'
import { PauseSignallingCoordinator } from './pause-signalling-coordinator.ts'
import {
  DISABLED_SIGNALLING_METADATA,
  validatedSignallingMetadata,
  type SignallingMetadata,
} from './signalling-metadata.ts'
import type { PauseNegotiationRuntime } from '../utils/pause-authority/runtime.ts'
import {
  openPauseNegotiation,
  openReadOnlyNegotiation,
  type NegotiationContext,
  type NegotiationPeer,
  type NegotiationDescription,
  type SignallingMetadataPort,
  type SignallingMode,
} from './signalling-negotiation-adapter.ts'
import { canonicalize } from '../../../../packages/farm-protocol/src/canonical.ts'
import type {
  CredentialProofChallenge,
  CredentialProofRequest,
} from '../../../../packages/farm-protocol/src/credential-proof.ts'
import type { PostgresConnectorCredentialAcceptance } from '../storage/postgres-connector-credential-acceptance.ts'
import type {
  PostgresSignallingAuthorization,
  ConnectorCurrentSnapshot,
} from '../storage/postgres-signalling-authorization.ts'
import { acceptSignallingProof } from './signalling-proof-acceptance.ts'
import { SignallingCoordinator } from './signalling-coordinator.ts'
import {
  signallingClockSample,
  signallingRemaining,
  type SignallingClock,
  type SignallingClockSample,
} from './signalling-clock.ts'
import {
  inspectSignallingUpgrade,
  signallingBrowserSession,
  signallingNodeUpgrade,
  type SignallingSocketRole,
} from './signalling-websocket-boundary.ts'
import {
  SignallingWebSocketResources,
  type SignallingResourceHandle,
  type SignallingSocketPort,
  acceptSignallingMessage,
  type SignallingMessageBucket,
} from './signalling-websocket-limits.ts'
import {
  destroySignallingUpgrade,
  signallingNativeSocket,
  signallingMessageText,
} from './signalling-socket.ts'
import {
  createInventoryIssuanceCarrier,
  type InventoryIssuerTransport,
} from '../utils/spool-read-issuer-runtime.ts'
import type { ExpandedInventoryClock } from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { RtcAssignmentRef } from '../../../../packages/farm-protocol/src/rtc-assignment-set.ts'

class AuthorityUnavailable extends Error {}
const signallingLog = createLogger('farm-server')

/**
 * Parser-compatibility hint for the qualified service-challenge manager. It is
 * the exact literal that manager re-parses, and it grants no support or
 * authority: the manager still requires the purpose configuration, the retained
 * admitted transport and the dedicated SQL observation.
 */
const INVENTORY_SERVICE_SUPPORT_HINT =
  'expanded-inventory-current-service-v1' as const

type Reader = Pick<
  PostgresSignallingAuthorization,
  'read' | 'readConnectorCurrent'
>
type Credentials = Pick<
  PostgresConnectorCredentialAcceptance,
  'issue' | 'accept'
>
type Identity = ConnectorCurrentSnapshot
type Link = {
  browser: Connection
  connector: Connection
  browserHandle: NegotiationContext
  connectorHandle: NegotiationPeer | null
  lifetime: { expiresAt: number; monotonicDeadline: number }
}
type State =
  | { kind: 'browser.begin'; sessionId: string }
  | { kind: 'browser.proof'; handle: NegotiationContext }
  | { kind: 'browser.wait'; link: Link }
  | { kind: 'browser.active'; link: Link }
  | { kind: 'connector.begin' }
  | {
      kind: 'connector.issue'
      request: CredentialProofRequest
      identity: Identity
      retryAt: number
    }
  | {
      kind: 'connector.proof'
      request: CredentialProofRequest
      identity: Identity
      challenge: CredentialProofChallenge
    }
  | { kind: 'connector.ready'; identity: Identity }
  | { kind: 'connector.request'; identity: Identity; link: Link }
  | {
      kind: 'connector.attach'
      identity: Identity
      link: Link
      token: string
      retryAt: number
    }
  | {
      kind: 'connector.context-proof'
      identity: Identity
      link: Link
      handle: NegotiationPeer
    }
  | {
      kind: 'connector.active'
      identity: Identity
      link: Link
      handle: NegotiationPeer
    }
interface Connection {
  readonly request: IncomingMessage
  readonly mode: SignallingMode
  /** The single token this upgrade request offered. Never a list. */
  readonly offeredProtocol: string
  /** The token the native socket actually selected. Null until `open` proves it. */
  selectedProtocol: string | null
  /** Exact `1` on a read-only Connector upgrade request only. */
  readonly serviceSupportHeader: boolean
  /** Latched when an expanded carrier is refused; the base session stays valid. */
  expandedInventoryRefused: boolean
  readonly pause: PauseOwner | undefined
  resource: SignallingResourceHandle
  resources: SignallingWebSocketResources
  releaseAdmission: () => void
  cancelPromotedLifetime: () => void
  makePort: (active: () => boolean) => SignallingSocketPort
  readonly start: SignallingClockSample
  lastSample: SignallingClockSample
  readonly supportsApiQueries: boolean
  readonly supportsDispatchQueries: boolean
  readonly acceptsRefusalMessage: boolean
  readonly supportsSpoolQueries: boolean
  readonly inboxId: string
  inboxGeneration: number
  state: State
  native: SignallingSocketPort | null
  messageBucket: SignallingMessageBucket
  closed: boolean
  readonly abort: AbortController
  inboxDeadline: number
  inboxExpiresAt: number
  authorityCancel: (() => void) | null
  revalidationCancel: (() => void) | null
  removeSocketClose: () => void
}
type PauseOwner = Readonly<{
  facade: PauseNegotiationRuntime
  coordinator: PauseSignallingCoordinator
  detach(): void
}>
type PauseConfiguration = Readonly<{
  current(): PauseNegotiationRuntime | undefined
  databaseIdentity: PauseNegotiationRuntime['databaseIdentity']
  credentialIssuer: string
  credentialAudience: string
}>
function inboxKey(connection: Connection, agentId: string): string {
  return connection.mode + ':' + agentId
}
function pauseScope(description: NegotiationDescription) {
  if (description.mode !== 'pause') throw Error('Pause context required')
  return {
    transport_id: description.transportId,
    farm_id: description.farmId,
    agent_id: description.agentId,
    assignment_id: description.assignmentId,
  }
}
const defaultClock: SignallingClock = {
  wall: Date.now,
  monotonic: () => performance.now(),
}
const after = (ms: number, callback: () => void) => {
  const timer = setTimeout(callback, Math.max(0, ms))
  timer.unref()
  return () => clearTimeout(timer)
}
function identityPins(value: Identity): string {
  const { validUntil: _, ...identity } = value.identity
  return canonicalize(identity)
}
/** The token the native WebSocket actually selected during the handshake. */
function selectedSignallingProtocol(peer: unknown): string | null {
  if (!peer || typeof peer !== 'object' || !('_internal' in peer)) return null
  const internal: unknown = peer._internal
  if (!internal || typeof internal !== 'object' || !('ws' in internal))
    return null
  const socket: unknown = internal.ws
  if (!socket || typeof socket !== 'object' || !('protocol' in socket))
    return null
  const protocol: unknown = socket.protocol
  return typeof protocol === 'string' ? protocol : null
}
/** A server-owned ephemeral rendezvous. Neither a JWT nor an in-memory receipt
 * admits a later operation: relay authorization is reread through the coordinator.
 * All authority disappears on restart or socket loss. No command/media relay. */
export class SignallingRuntime {
  readonly #reader: Reader
  readonly #credentials: Credentials
  readonly #origin: string
  readonly #cookie: SessionConfig
  readonly #clock: SignallingClock
  readonly #resources: SignallingWebSocketResources
  readonly #connectorResources: SignallingWebSocketResources
  readonly #connectorSources = new Map<string, number>()
  #connectorPending = 0
  readonly #coordinator: SignallingCoordinator
  readonly #connections = new Map<IncomingMessage, Connection>()
  /** Strictly increasing confirmation sequence, anchored to database time. */
  #authoritySeq = 0
  readonly #inboxes = new Map<string, Connection>()
  readonly #apiQueries = new Map<
    string,
    {
      connection: Connection
      query: ApiQueryRequest
      finish(
        result: ApiQueryResult | { kind: 'error'; error: 'connector-timeout' },
      ): void
    }
  >()
  #closed = false
  /**
   * At most one mounted carrier per admitted transport. A refused or completed
   * issuance is removed, so no transport can retry or renew an issuance.
   */
  readonly #inventoryCarriers = new Map<
    string,
    Awaited<ReturnType<typeof createInventoryIssuanceCarrier>>
  >()
  readonly #inventoryPurpose:
    | {
        readonly config: unknown
        readonly reader: Pick<
          PostgresSignallingAuthorization,
          'observeInventoryIssuance'
        >
      }
    | undefined
  /** Mirrors the retained Coordinator clock; no carrier supplies its own time. */
  readonly #inventoryClock: ExpandedInventoryClock = {
    sample: () => {
      try {
        const sample = signallingClockSample(this.#clock)
        return { wall: sample.wall, monotonic: sample.monotonic }
      } catch {
        return null
      }
    },
  }
  #apiDelivery?: Pick<
    IntegrationDeliveryService,
    'deliverPending' | 'recordResult'
  >

  /** The integration runtime owns the signer, database role, and delivery lifecycle. */
  bindApiDelivery(
    delivery: Pick<
      IntegrationDeliveryService,
      'deliverPending' | 'recordResult'
    >,
  ): void {
    if (this.#closed || this.#apiDelivery)
      throw Error('API delivery unavailable')
    this.#apiDelivery = delivery
    for (const connection of this.#inboxes.values()) {
      const identity = this.#apiIdentity(connection)
      if (identity) this.#deliverApiPending(identity)
    }
  }

  #apiIdentity(connection: Connection) {
    const state = connection.state
    if (
      connection.mode !== 'read-only' ||
      connection.closed ||
      this.#clock.monotonic() >= connection.inboxDeadline ||
      (state.kind !== 'connector.ready' &&
        state.kind !== 'connector.request' &&
        state.kind !== 'connector.attach' &&
        state.kind !== 'connector.context-proof' &&
        state.kind !== 'connector.active')
    )
      return undefined
    return state.identity.identity
  }

  #deliverApiPending(identity: Identity['identity']) {
    void this.#apiDelivery
      ?.deliverPending(identity.farm_id, identity.agent_id)
      .catch(() => {})
  }

  sendToAgentInbox(
    ...[farmId, agentId, wire, authority]: Parameters<
      EnvelopeInbox['sendToAgentInbox']
    >
  ): 'sent' | 'no-inbox' {
    const connection = this.#inboxes.get('read-only:' + agentId)
    if (!connection || this.#apiIdentity(connection)?.farm_id !== farmId)
      return 'no-inbox'
    this.#send(connection, {
      v: 1,
      t: 'connector.api-command',
      wire,
      scope: authority.scope,
      confirmed_at: authority.confirmedAt,
      ...(authority.grantConfirmation
        ? { grant_confirmation: authority.grantConfirmation }
        : {}),
      ...(connection.acceptsRefusalMessage ? { refusal_message: true } : {}),
    })
    return 'sent'
  }
  querySpoolMembership(
    farmId: string,
    agentId: string,
    binding: { serviceId: string; spoolId: number },
    signal?: AbortSignal,
  ) {
    const connection = this.#inboxes.get('read-only:' + agentId)
    if (
      !connection?.supportsSpoolQueries ||
      !this.#canQueryInbox(connection, farmId, signal)
    )
      return undefined
    return this.queryAgentInbox(
      farmId,
      agentId,
      { kind: 'spool-membership', farmId, ...binding },
      signal,
    )
  }

  #canQueryInbox(connection: Connection, farmId: string, signal?: AbortSignal) {
    return (
      connection.supportsApiQueries &&
      this.#apiIdentity(connection)?.farm_id === farmId &&
      !signal?.aborted &&
      this.#apiQueries.size < 32 &&
      [...this.#apiQueries.values()].filter(
        (pending) => pending.connection === connection,
      ).length < 4
    )
  }

  async queryAgentInbox(
    farmId: string,
    agentId: string,
    input: ApiQueryInput,
    signal?: AbortSignal,
  ): Promise<ApiQueryResult | { kind: 'error'; error: 'connector-timeout' }> {
    const connection = this.#inboxes.get('read-only:' + agentId)
    const unavailable = {
      kind: 'error',
      error: 'connector-unavailable',
    } as const
    if (
      !connection ||
      !this.#canQueryInbox(connection, farmId, signal) ||
      (input.kind === 'dispatch' && !connection.supportsDispatchQueries) ||
      (input.kind === 'spool-membership' &&
        (!connection.supportsSpoolQueries || input.farmId !== farmId))
    )
      return unavailable

    const requestId = randomUUID()
    const query = {
      v: 1,
      t: 'connector.api-query',
      request_id: requestId,
      ...input,
    } as const
    return new Promise((resolve) => {
      const cancel = () => finish(unavailable)
      const timeout = setTimeout(
        () => finish({ kind: 'error', error: 'connector-timeout' }),
        input.kind === 'spool-membership' ? 2_000 : 10_000,
      )
      const finish = (
        result: ApiQueryResult | { kind: 'error'; error: 'connector-timeout' },
      ) => {
        if (!this.#apiQueries.delete(requestId)) return
        clearTimeout(timeout)
        connection.abort.signal.removeEventListener('abort', cancel)
        signal?.removeEventListener('abort', cancel)
        resolve(result)
      }
      this.#apiQueries.set(requestId, { connection, query, finish })
      connection.abort.signal.addEventListener('abort', cancel, { once: true })
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        this.#send(connection, query)
      } catch {
        cancel()
      }
    })
  }

  #receiveApiQuery(connection: Connection, reply: ApiQueryReply) {
    if (!this.#apiIdentity(connection)) throw Error('API query result denied')
    const pending = this.#apiQueries.get(reply.request_id)
    if (!pending || pending.connection !== connection) return
    try {
      if (Buffer.byteLength(reply.wire) > MAX_API_QUERY_RESULT_BYTES)
        throw Error('Oversized API query result')
      const result = ApiQueryResult.parse(JSON.parse(reply.wire))
      const query = pending.query
      if (result.kind !== 'error') {
        if (result.kind !== query.kind)
          throw Error('Mismatched API query result')
        if (query.kind === 'spool-membership') {
          if (
            result.kind !== 'spool-membership' ||
            result.serviceId !== query.serviceId ||
            result.spoolId !== query.spoolId
          )
            throw Error('Mismatched spool membership result')
        } else if (
          result.kind === 'spool-membership' ||
          result.data.length > query.limit ||
          query.offset + result.data.length > MAX_API_QUERY_ITEMS ||
          (result.nextOffset !== null &&
            (!result.data.length ||
              result.nextOffset !== query.offset + result.data.length))
        )
          throw Error('Mismatched API query page')
      }
      pending.finish(result)
    } catch {
      pending.finish({ kind: 'error', error: 'connector-unavailable' })
    }
  }

  readonly #pauseConfig: PauseConfiguration | undefined
  #pauseOwner: PauseOwner | undefined
  constructor(input: {
    reader: Reader
    credentials: Credentials
    origin: string
    cookie: SessionConfig
    clock?: SignallingClock
    pause?: PauseConfiguration
    /** Explicit dedicated purpose configuration. Omitted means no key I/O and
     * no expanded issuance at all; the ordinary read-only session is unaffected. */
    inventoryPurpose?: {
      readonly config: unknown
      readonly reader: Pick<
        PostgresSignallingAuthorization,
        'observeInventoryIssuance'
      >
    }
  }) {
    this.#inventoryPurpose = input.inventoryPurpose
      ? Object.freeze({
          config: input.inventoryPurpose.config,
          reader: input.inventoryPurpose.reader,
        })
      : undefined
    this.#pauseConfig = input.pause
      ? Object.freeze({
          ...input.pause,
          databaseIdentity: Object.freeze({ ...input.pause.databaseIdentity }),
        })
      : undefined
    this.#reader = input.reader
    this.#credentials = input.credentials
    this.#origin = input.origin
    this.#cookie = input.cookie
    this.#clock = input.clock ?? defaultClock
    this.#resources = new SignallingWebSocketResources({
      now: () => this.#clock.monotonic(),
      after,
    })
    this.#connectorResources = new SignallingWebSocketResources({
      now: () => this.#clock.monotonic(),
      after,
    })
    this.#coordinator = new SignallingCoordinator(
      input.reader,
      input.credentials,
      this.#clock,
      { after },
    )
  }
  async upgrade(
    input: unknown,
    role: SignallingSocketRole,
    mode: SignallingMode = 'read-only',
  ): Promise<Response | void> {
    let connection: Connection | undefined
    try {
      if (this.#closed) throw new Error('Closed')
      const pause = mode === 'pause' ? this.#pauseAdmission() : undefined
      const inspected = inspectSignallingUpgrade(
        input,
        role,
        this.#origin,
        mode,
      )
      const request = inspected.request
      const start = signallingClockSample(this.#clock)
      const source = request.socket.remoteAddress ?? 'unknown'
      let releaseAdmission = () => {}
      if (role === 'connector') {
        const count = this.#connectorSources.get(source) ?? 0
        if (this.#connectorPending >= 8 || count >= 2)
          throw new Error('Capacity')
        this.#connectorPending++
        this.#connectorSources.set(source, count + 1)
        let released = false
        releaseAdmission = () => {
          if (released) return
          released = true
          this.#connectorPending--
          const remaining = (this.#connectorSources.get(source) ?? 1) - 1
          if (remaining) this.#connectorSources.set(source, remaining)
          else this.#connectorSources.delete(source)
        }
      }
      const resources =
        role === 'connector' ? this.#connectorResources : this.#resources
      const makePort = (active: () => boolean): SignallingSocketPort => ({
        bufferedAmount: () => connection?.native?.bufferedAmount() ?? 0,
        send: (text) => {
          if (
            !connection?.native ||
            connection.closed ||
            request.socket.destroyed
          )
            throw new Error('Socket unavailable')
          connection.native.send(text)
        },
        terminate: () => {
          if (!active()) return
          if (connection) this.#close(connection)
          else request.socket.destroy()
        },
        close: (code, reason) => {
          if (active()) connection?.native?.close?.(code, reason)
        },
      })
      const resource = resources.reserve(
        makePort(() => !connection || connection.resources === resources),
      )
      if (!resource || request.socket.destroyed) {
        releaseAdmission()
        throw new Error('Capacity')
      }
      connection = {
        request,
        mode,
        offeredProtocol: inspected.protocol,
        selectedProtocol: null,
        serviceSupportHeader:
          role === 'connector' &&
          mode === 'read-only' &&
          inspected.headers.get(EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER) ===
            EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
        expandedInventoryRefused: false,
        pause,
        resource,
        resources,
        releaseAdmission,
        cancelPromotedLifetime: () => {},
        makePort,
        start,
        lastSample: start,
        // Older Connectors reject unfamiliar frames. This hint carries no authority.
        supportsApiQueries:
          role === 'connector' &&
          mode === 'read-only' &&
          inspected.headers.get(API_QUERY_SUPPORT_HEADER) === '1',
        acceptsRefusalMessage:
          role === 'connector' &&
          inspected.headers.get(API_REFUSAL_MESSAGE_SUPPORT_HEADER) === '1',
        supportsSpoolQueries:
          inspected.headers.get(API_SPOOL_QUERY_SUPPORT_HEADER) === '1',
        supportsDispatchQueries:
          inspected.headers.get(API_DISPATCH_QUERY_SUPPORT_HEADER) === '1',
        inboxId: randomUUID(),
        inboxGeneration: 0,
        state:
          role === 'browser'
            ? { kind: 'browser.begin', sessionId: '' }
            : { kind: 'connector.begin' },
        native: null,
        messageBucket: { tokens: 60, updatedAt: start.monotonic },
        closed: false,
        abort: new AbortController(),
        inboxDeadline: start.monotonic + 30_000,
        inboxExpiresAt: Number.MAX_SAFE_INTEGER,
        authorityCancel: null,
        revalidationCancel: null,
        removeSocketClose: () => {},
      }
      const owned = connection
      this.#connections.set(request, owned)
      const close = () => this.#close(owned)
      request.socket.once('close', close)
      owned.removeSocketClose = () =>
        request.socket.removeListener('close', close)
      if (role === 'browser') {
        const result = await this.#resources.work(resource, () =>
          signallingBrowserSession(input, this.#origin, this.#cookie, mode),
        )
        if (!result.ok || owned.closed || !this.#owned(owned))
          throw new Error('Session denied')
        owned.state = {
          kind: 'browser.begin',
          sessionId: result.value.sessionRecordId,
        }
      }
    } catch {
      if (connection) this.#close(connection)
      destroySignallingUpgrade(input)
      return new Response(null, { status: 403 })
    }
  }
  open(peer: unknown): void {
    let connection: Connection | undefined
    try {
      // Guard and native ping/binary policy run synchronously before any await.
      const native = signallingNativeSocket(peer, () => {
        if (connection) this.#close(connection)
      })
      connection = this.#connections.get(native.request)
      if (
        !connection ||
        connection.closed ||
        native.request.socket.destroyed ||
        this.#closed ||
        !this.#owned(connection)
      ) {
        native.port.terminate()
        return
      }
      // An opt-in attempt must be the token the native upgrade actually
      // selected and echoed. Never accept a GET, a header boolean or another
      // socket. Legacy attempts keep their unchanged strict boundary behaviour.
      const selected = selectedSignallingProtocol(peer)
      if (
        connection.offeredProtocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL &&
        selected !== EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
      ) {
        native.port.terminate()
        this.#close(connection)
        return
      }
      connection.selectedProtocol = selected
      connection.native = native.port
    } catch {
      if (connection) this.#close(connection)
      this.disconnected(peer)
    }
  }
  message(peer: unknown, message: unknown): void {
    const connection = this.#connection(peer)
    if (!connection || connection.closed) return
    if (connection.request.socket.destroyed) {
      this.#close(connection)
      return
    }
    if (
      !acceptSignallingMessage(
        connection.messageBucket,
        this.#clock.monotonic(),
        connection.native!,
        () => {
          signallingLog.warn('signalling-socket-closed', {
            reason: 'message-rate-limit',
            closeCode: SIGNALLING_RATE_LIMIT_CLOSE_CODE,
          })
          this.#close(connection, {
            code: SIGNALLING_RATE_LIMIT_CLOSE_CODE,
            reason: 'Signalling message rate limit exceeded',
          })
        },
      )
    )
      return
    try {
      const text = signallingMessageText(message)
      connection.resources.receive(connection.resource, text, async (wire) => {
        this.#observeClock(connection)
        await this.#process(connection, wire)
        if (!connection.closed) this.#observeClock(connection)
      })
    } catch {
      this.#close(connection)
    }
  }
  disconnected(peer: unknown): void {
    const connection = this.#connection(peer)
    if (connection) this.#close(connection)
  }
  /** Local terminal state only; exposes neither authority nor connection details. */
  get isClosed(): boolean {
    return this.#closed
  }
  /** Advisory public fields only. This does not allocate or admit a peer. */
  pauseMetadata(): SignallingMetadata {
    try {
      const facade = this.#matchingPauseFacade()
      if (!facade) return DISABLED_SIGNALLING_METADATA
      const metadata = validatedSignallingMetadata(facade)
      return this.#matchingPauseFacade() === facade
        ? metadata
        : DISABLED_SIGNALLING_METADATA
    } catch {
      return DISABLED_SIGNALLING_METADATA
    }
  }
  close(): void {
    this.#closed = true
    this.#coordinator.dispose()
    this.#pauseOwner?.detach()
    this.#pauseOwner?.coordinator.dispose()
    this.#pauseOwner = undefined
    for (const connection of this.#connections.values()) this.#close(connection)
    this.#resources.dispose()
    this.#connectorResources.dispose()
    this.#inboxes.clear()
  }
  #connection(peer: unknown): Connection | undefined {
    try {
      if (!peer || typeof peer !== 'object' || !('request' in peer))
        return undefined
      return this.#connections.get(signallingNodeUpgrade(peer.request))
    } catch {
      return undefined
    }
  }
  #matchingPauseFacade(): PauseNegotiationRuntime | undefined {
    const config = this.#pauseConfig,
      facade = config?.current()
    if (
      this.#closed ||
      !config ||
      !facade ||
      facade.signal.aborted ||
      facade.origin !== this.#origin ||
      facade.credentialIssuer !== config.credentialIssuer ||
      facade.credentialAudience !== config.credentialAudience ||
      facade.databaseIdentity.database !== config.databaseIdentity.database ||
      facade.databaseIdentity.address !== config.databaseIdentity.address ||
      facade.databaseIdentity.port !== config.databaseIdentity.port
    )
      return undefined
    return facade
  }
  #pauseAdmission(): PauseOwner {
    const facade = this.#matchingPauseFacade()
    const config = this.#pauseConfig
    if (!facade || !config) throw Error('Pause runtime unavailable')
    if (this.#pauseOwner?.facade === facade) return this.#pauseOwner
    if (this.#pauseOwner) this.#retirePause(this.#pauseOwner)
    const coordinator = new PauseSignallingCoordinator({
      authority: facade.reader,
      credentials: this.#credentials,
      credentialAudience: config.credentialAudience,
      clock: this.#clock,
      timers: { after },
    })
    const abort = () => this.#retirePause(owner)
    const owner: PauseOwner = Object.freeze({
      facade,
      coordinator,
      detach: () => facade.signal.removeEventListener('abort', abort),
    })
    this.#pauseOwner = owner
    facade.signal.addEventListener('abort', abort, { once: true })
    if (facade.signal.aborted || config.current() !== facade) {
      this.#retirePause(owner)
      throw Error('Pause runtime changed')
    }
    return owner
  }
  #retirePause(owner: PauseOwner): void {
    owner.detach()
    if (this.#pauseOwner === owner) this.#pauseOwner = undefined
    owner.coordinator.dispose()
    for (const connection of this.#connections.values())
      if (connection.pause === owner) this.#close(connection)
  }
  #owned(connection: Connection): boolean {
    if (this.#closed || connection.closed) return false
    if (connection.mode === 'read-only') return true
    const owner = connection.pause
    if (
      !owner ||
      owner.facade.signal.aborted ||
      this.#pauseConfig?.current() !== owner.facade ||
      this.#pauseOwner !== owner
    ) {
      this.#close(connection)
      return false
    }
    return true
  }
  #wire(connection: Connection, wire: string): void {
    if (
      !this.#owned(connection) ||
      !connection.resources.send(connection.resource, wire)
    )
      throw Error('Closed signalling send')
  }
  #send(
    connection: Connection,
    frame: SignallingServerFrame | PauseSignallingServerFrame,
  ): void {
    this.#wire(
      connection,
      connection.mode === 'pause'
        ? encodePauseSignallingServerFrame(frame)
        : encodeSignallingServerFrame(SignallingServerFrame.parse(frame)),
    )
  }
  #endpoint(connection: Connection): SignallingMetadataPort & {
    readonly expandedInventory?: ExpandedInventoryEndpointSupport
  } {
    return {
      armDeadline: (remaining, expired) => {
        if (!this.#owned(connection)) throw Error('Closed endpoint')
        return after(remaining, () => {
          expired()
          this.#close(connection)
        })
      },
      send: (wire) => this.#wire(connection, wire),
      close: () => this.#close(connection),
      // Read from this socket's own verified selection, never from a request field.
      ...(connection.mode === 'read-only' && connection.selectedProtocol
        ? {
            expandedInventory: Object.freeze({
              selectedProtocol: connection.selectedProtocol,
              serviceSupportHeader: connection.serviceSupportHeader,
            }),
          }
        : {}),
    }
  }
  /** An opted-in read-only socket may parse the extension; nothing else may. */
  #negotiated(connection: Connection): boolean {
    return (
      connection.mode === 'read-only' &&
      connection.selectedProtocol === EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
    )
  }
  /**
   * Expanded carriers are permitted only after this transport's mutual support
   * control. A recognized carrier either mounts the qualified challenge manager
   * and issuer for this transport, or is an expected bounded expanded refusal.
   * Either way it latches expanded state closed and leaves the ordinary session
   * valid; no refusal discloses a foreign role, service or transport.
   */
  #receiveExpandedInventory(
    connection: Connection,
    control: ExpandedInventoryClientControl,
  ): void {
    const state = connection.state
    const handle =
      state.kind === 'browser.active'
        ? state.link.browserHandle
        : state.kind === 'connector.active'
          ? state.handle
          : null
    const description = handle?.describe() ?? null
    const decision = expandedInventoryCarrierDecision({
      role: state.kind === 'browser.active' ? 'browser' : 'connector',
      support:
        description?.mode === 'read-only' &&
        description.expandedInventorySupport
          ? 'support-known'
          : 'unsupported',
      transportId: description?.transportId ?? null,
      control,
      latched: connection.expandedInventoryRefused,
    })
    // Out-of-state and duplicate carriers are refused without any new bytes.
    connection.expandedInventoryRefused = true
    if (decision !== 'unavailable' || !description) return
    if (!('link' in state)) return
    const transportId = description.transportId
    if (control.t === 'browser.inventory-request')
      void this.#beginInventoryIssuance(
        connection,
        state.link,
        transportId,
        control,
      ).catch(() => {})
    else
      void this.#completeInventoryIssuance(
        connection,
        transportId,
        control,
      ).catch(() => {})
  }
  /** Bounded generic refusal. It never names a role, service, row or peer. */
  #inventoryUnavailable(connection: Connection, transportId: string): void {
    this.#wire(
      connection,
      encodeExpandedInventoryServerFrame({
        v: 1,
        t: 'rtc.inventory-unavailable',
        transport_id: transportId,
        reason: 'unavailable',
      }),
    )
  }
  #inventoryRefuseCurrentSides(
    connection: Connection,
    transportId: string,
  ): void {
    const state = connection.state
    if (
      state.kind !== 'connector.active' ||
      !this.#inventoryTransport(transportId)
    )
      return
    const link = state.link
    this.#inventoryUnavailable(connection, transportId)
    if (
      link.connector === connection &&
      this.#owned(link.browser) &&
      link.browser.state.kind === 'browser.active' &&
      link.browser.state.link === link
    )
      this.#inventoryUnavailable(link.browser, transportId)
  }
  #inventoryTransport(transportId: string): InventoryIssuerTransport | null {
    return this.#coordinator.inventoryTransport(transportId)
  }
  /**
   * The browser states an inventory intent: it selects one assignment and printer
   * and optionally a service identity, never authority. Everything else comes from the retained
   * binding, the dedicated SQL observation and the Connector's own statement.
   */
  async #beginInventoryIssuance(
    connection: Connection,
    link: Link,
    transportId: string,
    control: Extract<
      ExpandedInventoryClientControl,
      { t: 'browser.inventory-request' }
    >,
  ): Promise<void> {
    control = structuredClone(control)
    const purpose = this.#inventoryPurpose
    // No purpose configuration: no key I/O, no challenge, no role wire.
    if (
      !purpose ||
      !link.connector.serviceSupportHeader ||
      this.#inventoryCarriers.has(transportId) ||
      !this.#owned(connection)
    )
      return this.#inventoryUnavailable(connection, transportId)
    const transport = this.#inventoryTransport(transportId)
    const selector = transport
      ? RtcAssignmentRef.safeParse({
          assignmentId: control.assignment_id,
          agentId: transport.scope.agentId,
          printerKey: control.printer_key,
        })
      : null
    if (!selector?.success)
      return this.#inventoryUnavailable(connection, transportId)
    const carrier = await createInventoryIssuanceCarrier({
      purpose: purpose.config,
      reader: purpose.reader,
      clock: this.#inventoryClock,
      supportHint: link.connector.serviceSupportHeader
        ? INVENTORY_SERVICE_SUPPORT_HINT
        : null,
      transport: () => this.#inventoryTransport(transportId),
      selectedAssignment: selector.data,
      ...(control.service_id ? { selectedServiceId: control.service_id } : {}),
    })
    if (
      !this.#owned(connection) ||
      connection.state.kind !== 'browser.active' ||
      connection.state.link !== link ||
      !this.#owned(link.connector) ||
      !this.#inventoryTransport(transportId) ||
      this.#inventoryCarriers.has(transportId)
    ) {
      carrier.close()
      return this.#inventoryUnavailable(connection, transportId)
    }
    this.#inventoryCarriers.set(transportId, carrier)
    const issued = await carrier.challenge()
    if (
      issued.status !== 'challenge' ||
      !this.#owned(connection) ||
      connection.state.kind !== 'browser.active' ||
      connection.state.link !== link ||
      !this.#inventoryTransport(transportId) ||
      !this.#owned(link.connector)
    ) {
      // No retry and no renewal: this transport's issuance attempt is over.
      this.#inventoryCarriers.delete(transportId)
      carrier.close()
      return this.#inventoryUnavailable(connection, transportId)
    }
    // Exactly one bounded current-service challenge, to the bound Connector.
    this.#wire(
      link.connector,
      encodeExpandedInventoryServerFrame({
        v: 1,
        t: 'connector.inventory-service-challenge',
        transport_id: transportId,
        wire: issued.wire,
      }),
    )
  }
  /**
   * The Connector answers the single outstanding challenge. The manager consumes
   * that challenge before parsing and before every await, and the issuer consumes
   * the verified token before storage and signing.
   */
  async #completeInventoryIssuance(
    connection: Connection,
    transportId: string,
    control: Extract<
      ExpandedInventoryClientControl,
      { t: 'connector.inventory-service-proof' }
    >,
  ): Promise<void> {
    const carrier = this.#inventoryCarriers.get(transportId)
    if (!carrier)
      return this.#inventoryRefuseCurrentSides(connection, transportId)
    this.#inventoryCarriers.delete(transportId)
    const issued = await carrier.proof(control.wire)
    const state = connection.state
    const link = state.kind === 'connector.active' ? state.link : null
    if (
      issued.status !== 'observation' ||
      !this.#owned(connection) ||
      !link ||
      link.connector !== connection ||
      !this.#owned(link.browser) ||
      link.browser.state.kind !== 'browser.active' ||
      link.browser.state.link !== link ||
      !this.#inventoryTransport(transportId)
    )
      return this.#inventoryRefuseCurrentSides(connection, transportId)
    // Coordinator owns exact endpoint identity and current admission at delivery.
    if (
      !this.#coordinator.deliverInventoryObservation({
        v: 1,
        t: 'browser.inventory-role-observation',
        transport_id: transportId,
        wire: issued.wire,
        context: issued.context,
      })
    )
      this.#inventoryRefuseCurrentSides(connection, transportId)
  }
  async #process(connection: Connection, wire: string): Promise<void> {
    if (!this.#owned(connection)) return
    const negotiated = this.#negotiated(connection)
    const frame =
      connection.mode === 'pause'
        ? decodePauseSignallingClientFrame(wire)
        : negotiated
          ? decodeNegotiatedSignallingClientFrame(wire)
          : decodeSignallingClientFrame(wire)
    if (frame.t.startsWith('rtc.')) {
      const state = connection.state
      const handle =
        state.kind === 'browser.active'
          ? state.link.browserHandle
          : state.kind === 'connector.active'
            ? state.handle
            : null
      if (!handle || !(await handle.relay(wire)))
        throw new Error('Relay denied')
      return
    }
    if (connection.mode === 'read-only') {
      const expanded = ExpandedInventoryClientControl.safeParse(frame)
      if (expanded.success) {
        this.#receiveExpandedInventory(connection, expanded.data)
        return
      }
    }
    // The switch is explicit: an authenticated machine cannot act as a browser.
    const control = frame
    switch (control.t) {
      case 'connector.api-query-result':
        this.#receiveApiQuery(connection, control)
        return
      case 'connector.api-result': {
        const identity = this.#apiIdentity(connection)
        if (!identity || !this.#apiDelivery) throw Error('API result denied')
        await this.#apiDelivery.recordResult(
          identity.farm_id,
          identity.agent_id,
          control.wire,
        )
        return
      }
      case 'pause.begin':
      case 'browser.begin': {
        if (connection.state.kind !== 'browser.begin')
          throw new Error('Admission order')
        const scope = {
          sessionRecordId: connection.state.sessionId,
          farmId: control.farm_id,
          agentId: control.agent_id,
          keyId: control.key_id,
        }
        const opened =
          control.t === 'pause.begin'
            ? await openPauseNegotiation(
                connection.pause!.coordinator,
                { ...scope, assignmentId: control.assignment_id },
                this.#endpoint(connection),
              )
            : await openReadOnlyNegotiation(
                this.#coordinator,
                {
                  ...scope,
                  ...(control.camera_printer_id
                    ? { cameraPrinterId: control.camera_printer_id }
                    : {}),
                },
                this.#endpoint(connection),
              )
        if (!opened || !this.#owned(connection)) {
          opened?.context.close()
          throw Error('Browser denied')
        }
        connection.state = { kind: 'browser.proof', handle: opened.context }
        this.#wire(connection, opened.challengeWire)
        break
      }
      case 'pause.browser-proof':
      case 'browser.proof': {
        if (connection.state.kind !== 'browser.proof')
          throw new Error('Proof order')
        const handle = connection.state.handle
        if (!(await handle.prove(control.signature)) || connection.closed)
          throw new Error('Browser proof denied')
        const description = handle.describe()
        if (!description || description.mode !== connection.mode)
          throw new Error('Expired')
        const inbox = this.#inboxes.get(
          inboxKey(connection, description.agentId),
        )
        if (!inbox || inbox.closed || inbox.state.kind !== 'connector.ready')
          throw new Error('Connector unavailable')
        const current = await this.#current(inbox, inbox.state.identity)
        if (
          !current ||
          !this.#owned(connection) ||
          !this.#owned(inbox) ||
          inbox.pause !== connection.pause ||
          inbox.state.kind !== 'connector.ready' ||
          current.identity.credential_jti !== description.jti ||
          current.identity.farm_id !== description.farmId
        )
          throw new Error('Connector unavailable')
        const link: Link = {
          browser: connection,
          connector: inbox,
          browserHandle: handle,
          connectorHandle: null,
          lifetime: {
            expiresAt: Math.min(description.expiresAt, inbox.inboxExpiresAt),
            monotonicDeadline: inbox.inboxDeadline,
          },
        }
        connection.state = { kind: 'browser.wait', link }
        inbox.state = { kind: 'connector.request', identity: current, link }
        this.#send(inbox, {
          v: 1,
          ...(description.mode === 'pause'
            ? {
                t: 'pause.context-request' as const,
                ...pauseScope(description),
              }
            : {
                t: 'connector.context-request' as const,
                transport_id: description.transportId,
              }),
          issued_at: description.issuedAt,
          expires_at: Math.min(
            description.admissionExpiresAt,
            inbox.inboxExpiresAt,
          ),
          commands_enabled: false,
        })
        break
      }
      case 'pause.connector-begin':
      case 'connector.begin': {
        if (
          connection.state.kind !== 'connector.begin' ||
          this.#inboxes.size >= 16
        )
          throw new Error('Inbox unavailable')
        const current = await this.#reader.readConnectorCurrent({
          agentId: control.agent_id,
          farmId: control.farm_id,
          jti: control.jti,
        })
        if (current.kind !== 'authorized' || connection.closed)
          throw new Error('Connector denied')
        const identity = await this.#current(connection, current.snapshot)
        if (!identity) throw new Error('Connector denied')
        connection.state = {
          kind: 'connector.issue',
          request: {
            token: control.token,
            agentId: control.agent_id,
            farmId: control.farm_id,
            connectionId: connection.inboxId,
          },
          identity,
          retryAt: 0,
        }
        await this.#issueInbox(connection)
        break
      }
      case 'pause.connector-inbox-proof':
      case 'connector.inbox-proof': {
        const state = connection.state
        if (state.kind !== 'connector.proof')
          throw new Error('Inbox proof order')
        const result = await acceptSignallingProof({
          credentials: this.#credentials,
          clock: this.#clock,
          timers: { after },
          deadline: Math.min(
            connection.start.monotonic + 8000,
            connection.inboxDeadline,
          ),
          signal: connection.abort.signal,
          request: {
            ...state.request,
            challenge: state.challenge,
            signature: control.signature,
          },
        })
        if (
          !result.ok ||
          result.kind !== 'accepted' ||
          result.connectionId !== connection.inboxId ||
          result.jti !== state.identity.identity.credential_jti ||
          result.agentId !== state.request.agentId ||
          result.farmId !== state.request.farmId ||
          result.purpose !== 'signalling'
        )
          throw new Error('Inbox proof denied')
        const current = await this.#current(connection, state.identity)
        if (
          !current ||
          current.budget.observedAt >= state.challenge.expires_at ||
          current.budget.observedAt >= result.expiresAt ||
          connection.closed ||
          this.#inboxes.size >= 16 ||
          this.#inboxes.has(inboxKey(connection, current.identity.agent_id))
        )
          throw new Error('Inbox proof expired')
        const oldResources = connection.resources
        const oldResource = connection.resource
        const promoted = this.#resources.reserve(
          connection.makePort(() => connection.resources === this.#resources),
        )
        if (!promoted) throw new Error('Capacity')
        connection.resources = this.#resources
        connection.resource = promoted
        oldResources.close(oldResource)
        connection.releaseAdmission()
        const remaining =
          30_000 - (this.#clock.monotonic() - connection.start.monotonic)
        if (!Number.isFinite(remaining) || remaining <= 0)
          throw new Error('Expired')
        connection.cancelPromotedLifetime = after(remaining, () =>
          this.#close(connection),
        )
        connection.state = { kind: 'connector.ready', identity: current }
        this.#inboxes.set(
          inboxKey(connection, current.identity.agent_id),
          connection,
        )
        if (!this.#resources.finishPreauth(connection.resource))
          throw new Error('Expired inbox admission')
        this.#send(connection, {
          v: 1,
          t:
            connection.mode === 'pause'
              ? 'pause.connector-inbox-ready'
              : 'connector.inbox-ready',
          inbox_id: connection.inboxId,
          issued_at: current.budget.observedAt,
          expires_at: connection.inboxExpiresAt,
          commands_enabled: false,
        })
        this.#confirmAuthority(connection, current)
        this.#revalidation(connection)
        if (connection.mode === 'read-only')
          this.#deliverApiPending(current.identity)
        break
      }
      case 'pause.connector-attach':
      case 'connector.attach': {
        const state = connection.state
        if (state.kind !== 'connector.request') throw new Error('Context order')
        if (control.t === 'pause.connector-attach') {
          const description = state.link.browserHandle.describe()
          if (
            !description ||
            description.mode !== 'pause' ||
            control.transport_id !== description.transportId ||
            control.farm_id !== description.farmId ||
            control.agent_id !== description.agentId ||
            control.assignment_id !== description.assignmentId
          )
            throw Error('Pause attach scope')
        }
        connection.state = {
          kind: 'connector.attach',
          identity: state.identity,
          link: state.link,
          token: control.token,
          retryAt: 0,
        }
        await this.#attach(connection)
        break
      }
      case 'pause.connector-context-proof':
      case 'connector.context-proof': {
        const state = connection.state
        if (state.kind !== 'connector.context-proof')
          throw new Error('Context proof order')
        if (
          !(await state.handle.prove(control.signature)) ||
          connection.closed ||
          state.link.browser.closed
        )
          throw new Error('Context denied')
        const description = state.handle.describe()
        if (
          !description ||
          !this.#resources.finishPreauth(state.link.browser.resource)
        )
          throw new Error('Context expired')
        connection.state = {
          kind: 'connector.active',
          identity: state.identity,
          link: state.link,
          handle: state.handle,
        }
        state.link.browser.state = { kind: 'browser.active', link: state.link }
        const ready = {
          v: 1,
          ...(description.mode === 'pause'
            ? { t: 'pause.ready' as const, ...pauseScope(description) }
            : {
                t: 'rtc.ready' as const,
                transport_id: description.transportId,
              }),
          issued_at: description.issuedAt,
          expires_at: description.expiresAt,
          commands_enabled: false,
        } satisfies SignallingServerFrame | PauseSignallingServerFrame
        this.#send(state.link.browser, ready)
        this.#send(connection, ready)
        break
      }
      case 'pause.connector-retry':
      case 'connector.retry': {
        if (connection.state.kind === 'connector.issue') {
          if (this.#clock.monotonic() < connection.state.retryAt)
            throw new Error('Early retry')
          await this.#issueInbox(connection)
        } else if (connection.state.kind === 'connector.attach') {
          if (this.#clock.monotonic() < connection.state.retryAt)
            throw new Error('Early retry')
          await this.#attach(connection)
        } else throw new Error('Retry order')
        break
      }
    }
  }
  async #issueInbox(connection: Connection): Promise<void> {
    const state = connection.state
    if (state.kind !== 'connector.issue') throw new Error('Issue order')
    const result = await this.#credentials.issue(state.request)
    if (connection.closed) return
    if (!result.ok && result.reason === 'busy') {
      state.retryAt = this.#clock.monotonic() + result.retryAfterMs
      this.#send(connection, {
        v: 1,
        t: connection.mode === 'pause' ? 'pause.retry' : 'retry',
        phase: 'inbox',
        retry_after_ms: result.retryAfterMs,
      })
      return
    }
    if (!result.ok || result.kind !== 'challenge')
      throw new Error('Inbox denied')
    const challenge = result.challenge
    const current = await this.#current(connection, state.identity)
    if (
      !current ||
      challenge.connection_id !== connection.inboxId ||
      challenge.agent_id !== current.identity.agent_id ||
      challenge.farm_id !== current.identity.farm_id ||
      challenge.jti !== current.identity.credential_jti ||
      challenge.public_key_spki !==
        current.identity.connector_public_key_spki ||
      challenge.fingerprint !== current.identity.connector_fingerprint ||
      challenge.origin !== this.#origin ||
      challenge.audience !== current.identity.audience ||
      challenge.purpose !== 'signalling' ||
      current.budget.observedAt >= challenge.expires_at
    )
      throw new Error('Inbox challenge denied')
    connection.inboxGeneration = challenge.generation
    connection.state = {
      kind: 'connector.proof',
      request: state.request,
      identity: current,
      challenge,
    }
    this.#send(connection, {
      v: 1,
      t:
        connection.mode === 'pause'
          ? 'pause.connector-inbox-challenge'
          : 'connector.inbox-challenge',
      challenge,
    })
  }
  async #attach(connection: Connection): Promise<void> {
    const state = connection.state
    if (state.kind !== 'connector.attach') throw new Error('Attach order')
    const attached = await state.link.browserHandle.attach(
      this.#endpoint(connection),
      state.token,
      state.link.lifetime,
    )
    if (connection.closed) return
    if (attached?.kind === 'busy') {
      state.retryAt = this.#clock.monotonic() + attached.retryAfterMs
      this.#send(connection, {
        v: 1,
        t: connection.mode === 'pause' ? 'pause.retry' : 'retry',
        phase: 'context',
        retry_after_ms: attached.retryAfterMs,
      })
      return
    }
    if (
      !attached ||
      attached.kind !== 'challenge' ||
      attached.challenge.generation <= connection.inboxGeneration
    )
      throw new Error('Context attach denied')
    state.link.connectorHandle = attached.peer
    connection.state = {
      kind: 'connector.context-proof',
      identity: state.identity,
      link: state.link,
      handle: attached.peer,
    }
    const description = attached.peer.describe()
    if (!description || description.mode !== connection.mode)
      throw Error('Context expired')
    this.#send(connection, {
      v: 1,
      ...(description.mode === 'pause'
        ? { t: 'pause.context-challenge' as const, ...pauseScope(description) }
        : { t: 'connector.context-challenge' as const }),
      challenge: attached.challenge,
    })
  }
  #observeClock(connection: Connection): SignallingClockSample {
    if (!this.#owned(connection)) throw Error('Runtime owner changed')
    const now = signallingClockSample(this.#clock),
      previous = connection.lastSample
    if (
      now.wall < previous.wall ||
      now.monotonic < previous.monotonic ||
      Math.abs(
        now.wall - previous.wall - (now.monotonic - previous.monotonic),
      ) > 250
    )
      throw new Error('Signalling clock discontinuity')
    connection.lastSample = now
    return now
  }
  async #current(
    connection: Connection,
    previous: Identity,
  ): Promise<Identity | null> {
    this.#observeClock(connection)
    const decision = await this.#reader.readConnectorCurrent({
      agentId: previous.identity.agent_id,
      farmId: previous.identity.farm_id,
      jti: previous.identity.credential_jti,
    })
    if (decision.kind === 'unavailable') throw new AuthorityUnavailable()
    if (decision.kind === 'denied') return null
    const current = decision.snapshot
    if (
      connection.closed ||
      identityPins(current) !== identityPins(previous) ||
      current.budget.observedAt < previous.budget.observedAt
    )
      return null
    const remaining = signallingRemaining({
      anchor: connection.start,
      now: this.#observeClock(connection),
      authorization: current.budget,
      previousDeadline: connection.inboxDeadline,
    })
    connection.inboxDeadline = remaining.monotonicDeadline
    connection.inboxExpiresAt = Math.min(
      connection.inboxExpiresAt,
      current.identity.validUntil,
      current.budget.observedAt + remaining.remaining,
    )
    if (connection.inboxExpiresAt <= current.budget.observedAt) return null
    connection.authorityCancel?.()
    connection.authorityCancel = after(remaining.remaining, () =>
      this.#close(connection),
    )
    return current
  }
  #revalidation(connection: Connection): void {
    connection.revalidationCancel = after(5000, () => {
      connection.revalidationCancel = null
      const state = connection.state
      if (!('identity' in state) || connection.closed) return
      void connection.resources.work(connection.resource, async () => {
        let current: Identity | null
        try {
          current = await this.#current(connection, state.identity)
        } catch (error) {
          if (!(error instanceof AuthorityUnavailable)) throw error
          if (!connection.closed) this.#revalidation(connection)
          return
        }
        if (!current || connection.closed) {
          this.#revokeAuthority(connection)
          this.#close(connection)
          return
        }
        // Never overwrite a later state established by a concurrently awaited proof.
        if (connection.state === state) state.identity = current
        this.#confirmAuthority(connection, current)
        this.#revalidation(connection)
      })
    })
  }
  #nextAuthoritySeq(observedAt: number): number {
    // Database time keeps the floor across restarts and instances. A database
    // clock step backwards only makes the Connector refuse confirms (stale).
    this.#authoritySeq = Math.max(this.#authoritySeq + 1, observedAt * 1000)
    return this.#authoritySeq
  }
  /** Connector inbox only: the current-authority reread just succeeded. */
  #confirmAuthority(connection: Connection, current: Identity): void {
    if (connection.mode !== 'read-only' || connection.closed) return
    this.#send(connection, {
      v: 1,
      t: 'connector.authority-confirm',
      server_seq: this.#nextAuthoritySeq(current.budget.observedAt),
      farm_id: current.identity.farm_id,
      agent_id: current.identity.agent_id,
      credential_jti: current.identity.credential_jti,
    })
  }
  /** A definitive denial revokes the Connector's cached authority before closing. */
  #revokeAuthority(connection: Connection): void {
    if (connection.mode !== 'read-only' || connection.closed) return
    try {
      this.#send(connection, {
        v: 1,
        t: 'connector.authority-revoked',
        // prev + 1 only: an app-server wall clock ahead of database time
        // must never lift the Connector floor above other instances' confirms.
        server_seq: this.#nextAuthoritySeq(0),
      })
    } catch {
      // Closing still ends the session; the offline lifetime bounds the rest.
    }
  }
  #close(
    connection: Connection,
    closeCode?: { code: number; reason: string },
  ): void {
    if (connection.closed) return
    connection.closed = true
    connection.abort.abort()
    this.#connections.delete(connection.request)
    // Drop any carrier whose transport no longer exists with the Coordinator.
    for (const [transportId, carrier] of this.#inventoryCarriers) {
      if (!this.#inventoryTransport(transportId)) {
        this.#inventoryCarriers.delete(transportId)
        carrier.close()
      }
    }
    connection.removeSocketClose()
    connection.authorityCancel?.()
    connection.revalidationCancel?.()
    const state = connection.state
    if (
      'identity' in state &&
      this.#inboxes.get(
        inboxKey(connection, state.identity.identity.agent_id),
      ) === connection
    )
      this.#inboxes.delete(
        inboxKey(connection, state.identity.identity.agent_id),
      )
    if (state.kind === 'browser.proof') state.handle.close()
    if ('link' in state) {
      state.link.browserHandle.close()
      this.#close(state.link.browser)
      this.#close(state.link.connector)
    }
    // Drop any retained JWT from preauthentication/retry state before termination.
    connection.state = { kind: 'connector.begin' }
    connection.releaseAdmission()
    connection.cancelPromotedLifetime()
    connection.resources.close(connection.resource, closeCode)
    if (!closeCode) {
      connection.native?.terminate()
      connection.request.socket.destroy()
    }
  }
}
