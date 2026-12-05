import test from 'node:test'
import { AuthenticatedBrowserSignallingClient } from '../../apps/farm/app/utils/webrtc/authenticated-signalling-client.ts'
import { SpoolInventoryReadRequest } from '../../packages/farm-protocol/src/spool-inventory-read.ts'
import { AuthenticatedConnectorSignallingClient } from '../../packages/connector/src/cloud/authenticated-signalling-client.ts'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'
import { createConnectorInventoryMount } from '../../packages/connector/src/webrtc/inventory-mount.ts'
import { createInventoryServiceResponder } from '../../packages/connector/src/webrtc/inventory-service-responder.ts'
import { createInventoryPurposeKeySource } from '../../packages/connector/src/webrtc/inventory-purpose-key-source.ts'
import { createInventoryServiceObservationSource } from '../../packages/connector/src/runtime/inventory-service-observation.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import type { ConnectorInventoryMount } from '../../packages/connector/src/webrtc/readonly-peer.ts'
import { immutableAdmission } from '../../packages/connector/src/webrtc/readonly-session.ts'
import type { SocketPort } from '../../packages/connector/src/webrtc/signalling-client-channel.ts'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SignallingCoordinator,
  type SignallingAuthority,
  type SignallingEndpoint,
} from '../../apps/farm/server/services/signalling-coordinator.ts'
import { createInventoryIssuanceCarrier } from '../../apps/farm/server/utils/spool-read-issuer-runtime.ts'
import { connectorKeyBinding } from '../../apps/farm/server/utils/connector-credentials.ts'
import { signBrowserTransportProof } from '../../packages/farm-protocol/src/browser-transport-proof.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  CredentialProofChallenge,
  CredentialProofCompletion,
  CredentialProofRequest,
  credentialProofPayload,
} from '../../packages/farm-protocol/src/credential-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  encodeExpandedInventoryServerFrame,
  type ExpandedInventoryEndpointSupport,
} from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  decodeExpandedInventoryAttestation,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  EXPANDED_INVENTORY_SERVICE_PURPOSE,
  decodeExpandedInventoryServiceChallenge,
  signExpandedInventoryServiceProof,
} from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import {
  EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
  encodeExpandedInventoryKeyMetadata,
} from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import type { CredentialAcceptanceDecision } from '../../apps/farm/server/storage/postgres-connector-credential-acceptance.ts'
import type { RtcSessionBinding } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import type { SignallingScope } from '../../apps/farm/server/services/signalling-coordinator.ts'

const origin = 'https://farm.example'
const SUPPORT_HINT = 'expanded-inventory-current-service-v1'
const sdp = (hex: string) =>
  `v=0\r\na=fingerprint:sha-256 ${Array(32).fill(hex).join(':')}\r\n`
const optIn = (
  serviceSupportHeader: boolean,
): ExpandedInventoryEndpointSupport => ({
  selectedProtocol: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  serviceSupportHeader,
})

interface FakeEndpoint extends SignallingEndpoint {
  readonly wires: string[]
  readonly bindings: RtcSessionBinding[]
  closed: boolean
}

function endpoint(support?: ExpandedInventoryEndpointSupport): FakeEndpoint {
  const wires: string[] = [],
    bindings: RtcSessionBinding[] = []
  const value: FakeEndpoint = {
    wires,
    bindings,
    closed: false,
    armDeadline: () => () => {},
    send: (wire: string) => {
      wires.push(wire)
    },
    bindReadOnly: (binding: RtcSessionBinding) => {
      bindings.push(binding)
    },
    close: () => {
      value.closed = true
    },
  }
  if (support)
    Object.defineProperty(value, 'expandedInventory', { value: support })
  return value
}

/**
 * Drives one real admitted v2 transport through the real Coordinator with real
 * crypto, then returns the retained binding the expanded carrier must bind to.
 */
async function transport(options: {
  browser: ExpandedInventoryEndpointSupport
  connector: ExpandedInventoryEndpointSupport
  clock?: { wall: number; mono: number }
  actualBrowser?: boolean
  actualConnector?: {
    identity: ConnectorIdentity
    mount(binding: {
      farmId: string
      agentId: string
      refs: { assignmentId: string; agentId: string; printerKey: string }[]
    }): ReturnType<typeof createConnectorInventoryMount>
  }
}) {
  const wall = options.clock?.wall ?? 1_000_000,
    mono = options.clock?.mono ?? 5_000
  const browserKey = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const connectorKey = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const publicJwk = await crypto.subtle.exportKey('jwk', browserKey.publicKey)
  const browser = await validateBrowserDevicePublicKey({
    kty: publicJwk.kty,
    crv: publicJwk.crv,
    x: publicJwk.x,
    y: publicJwk.y,
  })
  const spki =
    options.actualConnector?.identity.publicKeySpki ??
    base64url(
      new Uint8Array(
        await crypto.subtle.exportKey('spki', connectorKey.publicKey),
      ),
    )
  const connector = await connectorKeyBinding(spki)
  const agent = randomUUID(),
    farm = randomUUID(),
    keyId = randomUUID(),
    jti = randomUUID(),
    assignmentId = randomUUID()
  const refs = [{ assignmentId, agentId: agent, printerKey: 'fixture-printer' }]
  if (options.actualConnector)
    refs.push({
      assignmentId: randomUUID(),
      agentId: agent,
      printerKey: 'second-printer',
    })
  const assignments = await assignmentSetDigest(
    { farmId: farm, agentId: agent },
    refs,
  )
  const authority: SignallingAuthority = {
    assignment_count: assignments.count,
    assignment_digest: assignments.digest,
    farm_id: farm,
    agent_id: agent,
    key_id: keyId,
    account_id: 'account_text',
    browser_public_key: browser.publicKey,
    browser_thumbprint: browser.thumbprint,
    connector_public_key_spki: spki,
    connector_fingerprint: connector.fingerprint,
    credential_jti: jti,
    origin,
    audience: 'signalling-fixture',
    validUntil: wall + 100_000,
  }
  const budget = {
    observedAt: wall,
    validUntil: authority.validUntil,
    monotonicDeadline: mono + (authority.validUntil - wall),
  }
  const challenges = new Map<string, CredentialProofChallenge>()
  const consumed = new Set<string>()
  const credentials = {
    async issue(input: unknown): Promise<CredentialAcceptanceDecision> {
      const request = CredentialProofRequest.parse(input)
      if (request.agentId !== agent || request.farmId !== farm)
        return { ok: false, reason: 'denied' }
      const challenge = CredentialProofChallenge.parse({
        v: 1,
        agent_id: agent,
        farm_id: farm,
        jti,
        connection_id: request.connectionId,
        public_key_spki: spki,
        fingerprint: connector.fingerprint,
        thumbprint: connector.thumbprint,
        token_hash: base64url(
          new Uint8Array(
            await crypto.subtle.digest(
              'SHA-256',
              new TextEncoder().encode(request.token),
            ),
          ),
        ),
        origin,
        audience: authority.audience,
        purpose: 'signalling',
        generation: challenges.size + 1,
        nonce: base64url(randomBytes(32)),
        issued_at: wall,
        expires_at: wall + 8000,
      })
      challenges.set(request.connectionId, challenge)
      return { ok: true, kind: 'challenge', challenge }
    },
    async accept(input: unknown): Promise<CredentialAcceptanceDecision> {
      const request = CredentialProofCompletion.parse(input),
        challenge = challenges.get(request.connectionId)
      if (
        !challenge ||
        consumed.has(challenge.nonce) ||
        JSON.stringify(challenge) !== JSON.stringify(request.challenge)
      )
        return { ok: false, reason: 'denied' }
      const valid = await crypto.subtle.verify(
        'Ed25519',
        options.actualConnector
          ? await crypto.subtle.importKey(
              'spki',
              new Uint8Array(decodeBase64url(spki, 44)),
              'Ed25519',
              false,
              ['verify'],
            )
          : connectorKey.publicKey,
        new Uint8Array(decodeBase64url(request.signature, 64)),
        new Uint8Array(credentialProofPayload(challenge)),
      )
      if (!valid) return { ok: false, reason: 'denied' }
      consumed.add(challenge.nonce)
      return {
        ok: true,
        kind: 'accepted',
        agentId: agent,
        farmId: farm,
        jti,
        connectionId: request.connectionId,
        purpose: 'signalling',
        acceptedAt: wall,
        expiresAt: challenge.expires_at,
      }
    },
  }
  const coordinator = new SignallingCoordinator(
    {
      async read(scope: SignallingScope) {
        return scope.agentId === agent &&
          scope.farmId === farm &&
          scope.keyId === keyId &&
          scope.sessionRecordId === 'session_text'
          ? { authority: { ...authority }, budget: { ...budget } }
          : null
      },
    },
    credentials,
    { wall: () => wall, monotonic: () => mono },
    { after: () => () => {} },
  )
  let browserClient: AuthenticatedBrowserSignallingClient | undefined
  let socketHandlers: Parameters<SocketPort['bind']>[0] | undefined
  let browserProof: string | undefined
  let requestedInventory: Record<string, unknown> | undefined
  const readQueries: unknown[] = []
  let browserStart: Promise<void> | undefined
  const browserEndpoint = endpoint(options.browser),
    connectorEndpoint = endpoint(options.connector)
  if (options.actualBrowser) {
    const originalSend = browserEndpoint.send.bind(browserEndpoint)
    browserEndpoint.send = (wire) => {
      originalSend(wire)
      socketHandlers?.message(wire)
    }
    const originalBind = browserEndpoint.bindReadOnly.bind(browserEndpoint)
    browserEndpoint.bindReadOnly = (binding) => {
      originalBind(binding)
      socketHandlers?.message(
        JSON.stringify({ v: 1, t: 'rtc.binding', binding }),
      )
    }
    browserClient = new AuthenticatedBrowserSignallingClient(
      {
        farmId: farm,
        agentId: agent,
        keyId,
        accountId: authority.account_id,
        origin,
        audience: authority.audience,
        publicKey: browser.publicKey,
        privateKey: browserKey.privateKey,
      },
      {
        inventory: { onControl() {} },
        genuineStatus: { assignmentRefs: refs },
        peerFactory: (peerOptions) => {
          void peerOptions.admittedBinding.then((binding) => {
            peerOptions.onVerifiedAdmission?.(
              immutableAdmission(binding, performance.now() + 20_000),
            )
            peerOptions.onVerified?.()
          })
          return {
            answer: async () => sdp('CD'),
            close() {},
            closeInventory() {},
            requestInventoryRead(request) {
              readQueries.push(structuredClone(request))
              return true
            },
          }
        },
      },
    )
    browserStart = browserClient.start(({ protocol }) => ({
      selectedProtocol: () => protocol,
      isOpen: () => true,
      bufferedBytes: () => 0,
      send(wire, done) {
        const frame = JSON.parse(wire)
        if (frame.t === 'browser.proof') browserProof = frame.signature
        if (frame.t === 'browser.inventory-request') requestedInventory = frame
        if (frame.t === 'rtc.answer')
          void coordinator.receiveAndWait(opened!.handle, wire)
        done()
      },
      bind(handlers) {
        socketHandlers = handlers
        queueMicrotask(() => handlers.open())
        return () => {}
      },
      close() {},
      waitClosed: async () => {},
    }))
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const opened = await coordinator.open(
    {
      sessionRecordId: 'session_text',
      farmId: farm,
      agentId: agent,
      keyId,
    },
    browserEndpoint,
  )
  assert.ok(opened)
  if (browserClient) {
    socketHandlers!.message(
      JSON.stringify({
        v: 1,
        t: 'browser.challenge',
        challenge: opened.challenge,
      }),
    )
    for (let i = 0; i < 50 && !browserProof; i++)
      await new Promise<void>((resolve) => setImmediate(resolve))
    assert.ok(browserProof)
  }
  assert.equal(
    await coordinator.prove(
      opened.handle,
      browserProof ??
        (await signBrowserTransportProof(
          opened.challenge,
          browserKey.privateKey,
        )),
    ),
    true,
  )
  if (options.actualConnector) {
    const socket = options.actualConnector
    const mount = socket.mount({ farmId: farm, agentId: agent, refs })
    const transportId = coordinator.describe(opened.handle)!.transportId
    let connectorHandlers: Parameters<SocketPort['bind']>[0] | undefined
    let admittedSocket: Awaited<ReturnType<typeof coordinator.attachConnector>>
    let inventoryChannel: ConnectorInventoryMount | undefined
    let proofWire: string | undefined
    let closedInventory = 0
    const receive = (control: object) =>
      connectorHandlers?.message(JSON.stringify(control))
    const send = connectorEndpoint.send.bind(connectorEndpoint)
    connectorEndpoint.send = (wire) => {
      send(wire)
      connectorHandlers?.message(wire)
    }
    const bind = connectorEndpoint.bindReadOnly.bind(connectorEndpoint)
    connectorEndpoint.bindReadOnly = (binding) => {
      bind(binding)
      receive({ v: 1, t: 'rtc.binding', binding })
    }
    const token = 'fixture-token'
    const lease = {
      issued_at: wall,
      expires_at: wall + 30_000,
      commands_enabled: false,
    }
    const inboxId = randomUUID()
    const next = async (wire: string) => {
      const frame = JSON.parse(wire)
      switch (frame.t) {
        case 'connector.begin': {
          const issued = await credentials.issue({
            agentId: agent,
            farmId: farm,
            connectionId: inboxId,
            token,
          })
          assert.ok(issued.ok && issued.kind === 'challenge')
          receive({
            v: 1,
            t: 'connector.inbox-challenge',
            challenge: issued.challenge,
          })
          return
        }
        case 'connector.inbox-proof': {
          const accepted = await credentials.accept({
            connectionId: inboxId,
            agentId: agent,
            farmId: farm,
            token,
            challenge: challenges.get(inboxId),
            signature: frame.signature,
          })
          assert.ok(accepted.ok && accepted.kind === 'accepted')
          receive({
            v: 1,
            t: 'connector.inbox-ready',
            inbox_id: inboxId,
            ...lease,
          })
          receive({
            v: 1,
            t: 'connector.context-request',
            transport_id: transportId,
            ...lease,
          })
          return
        }
        case 'connector.attach': {
          admittedSocket = await coordinator.attachConnector(
            opened.handle,
            connectorEndpoint,
            frame.token,
            {
              expiresAt: wall + 50_000,
              monotonicDeadline: mono + 50_000,
            },
          )
          assert.ok(admittedSocket?.kind === 'challenge')
          receive({
            v: 1,
            t: 'connector.context-challenge',
            challenge: admittedSocket.challenge,
          })
          return
        }
        case 'connector.context-proof':
          assert.ok(admittedSocket?.kind === 'challenge')
          assert.equal(
            await coordinator.prove(admittedSocket.handle, frame.signature),
            true,
          )
          socketHandlers!.message(
            JSON.stringify({
              v: 1,
              t: 'rtc.ready',
              transport_id: transportId,
              ...lease,
            }),
          )
          receive({ v: 1, t: 'rtc.ready', transport_id: transportId, ...lease })
          return
        case 'rtc.offer':
          assert.ok(admittedSocket?.kind === 'challenge')
          assert.equal(
            await coordinator.receiveAndWait(admittedSocket.handle, wire),
            true,
          )
          return
        case 'connector.inventory-service-proof':
          assert.equal(frame.transport_id, transportId)
          assert.equal(proofWire, undefined)
          proofWire = frame.wire
          return
        default:
          assert.fail(`Unexpected connector frame ${frame.t}`)
      }
    }
    const client = new AuthenticatedConnectorSignallingClient(
      {
        url: 'wss://farm.example/api/signalling/connector',
        origin,
        audience: authority.audience,
        farmId: farm,
        agentId: agent,
        jti,
        identity: socket.identity,
        token,
      },
      {
        genuineStatus: {
          assignmentRefs: refs,
          detailSourceFor: () => undefined,
        },
        inventory: mount.adapter,
        inventoryMount: mount.mount,
        onApiCommand() {},
        onApiQuery() {},
        onVerifiedAdmission(admission) {
          assert.ok(admission.binding.v === 2)
          mount.admit({
            binding: admission.binding,
            assignments: refs,
            enrollment: {
              farmId: farm,
              agentId: agent,
              credentialJti: jti,
              fingerprint: socket.identity.fingerprint,
              publicKeySpki: socket.identity.publicKeySpki,
              expiresAt: wall + 50_000,
            },
            deadline: {
              wall: wall + 18_000,
              monotonic: admission.deadlineMonoMs,
            },
            signServiceStatement: (statement) =>
              socket.identity.signExpandedInventoryServiceProof({
                statement,
                expectedAgentId: agent,
              }),
          })
        },
        onTerminal() {
          mount.close()
        },
        peerFactory(options) {
          void options.admittedBinding.then((binding) => {
            options.onVerifiedAdmission?.(
              immutableAdmission(binding, performance.now() + 18_000),
            )
            options.onVerified?.()
          })
          return {
            offer: async () => sdp('AB'),
            answer() {},
            candidate() {},
            close() {},
            async dispose() {},
            mountInventory() {
              const candidate = options.inventory
              if (candidate?.supported() && candidate.eligible())
                inventoryChannel = candidate
            },
            closeInventory() {
              closedInventory++
            },
          }
        },
        socketFactory({ protocol }) {
          assert.equal(protocol, EXPANDED_INVENTORY_SIGNALLING_PROTOCOL)
          return {
            selectedProtocol: () => protocol,
            isOpen: () => true,
            bufferedBytes: () => 0,
            bind(handlers) {
              connectorHandlers = handlers
              queueMicrotask(() => handlers.open())
              return () => {}
            },
            send(wire, done) {
              void next(wire).then(() => done(), done)
            },
            close() {},
            waitClosed: async () => {},
          }
        },
      },
    )
    await Promise.all([client.start(), browserStart])
    return {
      coordinator,
      browserClient,
      readQueries,
      inventoryRequest: () => requestedInventory,
      browserEndpoint,
      connectorEndpoint,
      opened,
      transportId,
      authority,
      budget,
      refs,
      connectorKey,
      wall,
      mono,
      actual: {
        client,
        proof: () => proofWire,
        channel: () => inventoryChannel,
        closedInventory: () => closedInventory,
      },
    }
  }
  const attached = await coordinator.attachConnector(
    opened.handle,
    connectorEndpoint,
    'fixture-token',
    { expiresAt: wall + 50_000, monotonicDeadline: mono + 50_000 },
  )
  assert.ok(attached?.kind === 'challenge')
  assert.equal(
    await coordinator.prove(
      attached.handle,
      base64url(
        new Uint8Array(
          await crypto.subtle.sign(
            'Ed25519',
            connectorKey.privateKey,
            new Uint8Array(credentialProofPayload(attached.challenge)),
          ),
        ),
      ),
    ),
    true,
  )
  const before = coordinator.describe(opened.handle)
  assert.ok(before)
  const transportId = before.transportId
  if (browserClient) {
    socketHandlers!.message(
      JSON.stringify({
        v: 1,
        t: 'rtc.ready',
        commands_enabled: false,
        transport_id: transportId,
        issued_at: wall,
        expires_at: wall + 30_000,
      }),
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.equal(
    await coordinator.receiveAndWait(
      attached.handle,
      JSON.stringify({
        v: 1,
        t: 'rtc.offer',
        transport_id: transportId,
        seq: 0,
        p: { sdp: sdp('AB') },
      }),
    ),
    true,
  )
  if (browserClient) {
    await browserStart
  } else {
    assert.equal(
      await coordinator.receiveAndWait(
        opened.handle,
        JSON.stringify({
          v: 1,
          t: 'rtc.answer',
          transport_id: transportId,
          seq: 0,
          p: { sdp: sdp('CD') },
        }),
      ),
      true,
    )
  }
  return {
    coordinator,
    browserClient,
    readQueries,
    inventoryRequest: () => requestedInventory,
    browserEndpoint,
    connectorEndpoint,
    opened,
    transportId,
    authority,
    budget,
    refs,
    connectorKey,
    wall,
    mono,
  }
}

/** An explicit, dedicated purpose configuration with a real Ed25519 purpose key. */
async function purposeKey(directory: string, wall: number, recent = false) {
  const key = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey)),
  )
  const fingerprint =
    'SHA256:' +
    base64url(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new Uint8Array(decodeBase64url(spki, 44)),
        ),
      ),
    )
  const path = join(directory, 'purpose-key.json')
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: 'issuer_text',
      kid: 'kid_text',
      privateKeyPkcs8: base64url(
        new Uint8Array(await crypto.subtle.exportKey('pkcs8', key.privateKey)),
      ),
    }),
    { mode: 0o600 },
  )
  chmodSync(path, 0o600)
  const keyConfig = {
    enabled: true,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    path,
    issuer: 'issuer_text',
    keyId: 'kid_text',
    publicKeySpki: spki,
    publicFingerprint: fingerprint,
  }
  // The configuration carries the metadata object; the canonical wire is derived.
  const metadata = {
    schema: EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
    v: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'issuer_text',
    key_id: 'kid_text',
    public_key_spki: spki,
    not_before: recent ? Math.max(0, wall - 1000) : 0,
    not_after: wall + 100_000,
  }
  assert.ok(encodeExpandedInventoryKeyMetadata(metadata).length > 0)
  return {
    purpose: { enabled: true, keyConfig, metadata },
    keyConfig,
  }
}

type Observation = {
  ok: true
  farmRole: 'operator' | 'admin' | 'owner'
  scope: SignallingScope
  assignments: { assignmentId: string; agentId: string; printerKey: string }[]
  selectedAssignment: {
    assignmentId: string
    agentId: string
    printerKey: string
  }
  authority: SignallingAuthority
  finalObservedAt: number
  aggregateAuthorityBudget: {
    observedAt: number
    validUntil: number
    monotonicDeadline: number
  }
}

/** The controlled SQL reader boundary. It returns only locked rows. */
function reader(
  observed: (input?: {
    selectedAssignment?: { assignmentId: string; printerKey: string }
  }) => Observation | { ok: false; reason: 'denied' },
) {
  return {
    async observeInventoryIssuance(input: unknown) {
      return observed(input as never)
    },
  }
}

async function carrierInput(
  t: Awaited<ReturnType<typeof transport>>,
  purpose: unknown,
  overrides: {
    supportHint?: unknown
    transportId?: string
    observe: () => Observation | { ok: false; reason: 'denied' }
    clock?: { sample(): { wall: number; monotonic: number } | null }
    loadKey?: never
  },
) {
  return createInventoryIssuanceCarrier({
    purpose,
    reader: reader(overrides.observe) as never,
    clock: overrides.clock ?? {
      sample: () => ({ wall: t.wall, monotonic: t.mono }),
    },
    supportHint:
      overrides.supportHint === undefined
        ? SUPPORT_HINT
        : overrides.supportHint,
    transport: () =>
      t.coordinator.inventoryTransport(overrides.transportId ?? t.transportId),
    selectedAssignment: t.refs[0]!,
  })
}

function observation(
  t: Awaited<ReturnType<typeof transport>>,
  farmRole: 'operator' | 'admin' | 'owner' = 'operator',
): Observation {
  return {
    ok: true,
    farmRole,
    scope: {
      sessionRecordId: 'session_text',
      farmId: t.authority.farm_id,
      agentId: t.authority.agent_id,
      keyId: t.authority.key_id,
    },
    assignments: t.refs,
    selectedAssignment: t.refs[0]!,
    authority: { ...t.authority },
    finalObservedAt: t.wall,
    aggregateAuthorityBudget: {
      observedAt: t.wall,
      validUntil: t.authority.validUntil,
      monotonicDeadline: t.mono + (t.authority.validUntil - t.wall),
    },
  }
}

async function statement(
  t: Awaited<ReturnType<typeof transport>>,
  challengeWire: string,
  overrides: Record<string, unknown> = {},
  key: CryptoKey = t.connectorKey.privateKey,
) {
  const challenge = decodeExpandedInventoryServiceChallenge(challengeWire)
  return signExpandedInventoryServiceProof(
    {
      ...challenge,
      current_service_id: randomUUID(),
      service_epoch: randomUUID(),
      configuration_revision: 7,
      ...overrides,
    },
    key,
  )
}

test('the ordinary read-only session survives every expected expanded refusal', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  assert.equal(t.browserEndpoint.bindings.length, 1)
  assert.equal(t.connectorEndpoint.bindings.length, 1)
  assert.equal(t.browserEndpoint.bindings[0]?.commands_enabled, false)
  const description = t.coordinator.describe(t.opened.handle)
  assert.ok(description)
  assert.equal(description.expandedInventorySupport, true)
  // The retained transport the carrier binds to is the delivered v2 binding.
  const retained = t.coordinator.inventoryTransport(t.transportId)
  assert.ok(retained)
  assert.equal(retained.binding.v, 2)
  assert.equal(retained.binding.transport_id, t.transportId)
  assert.equal(retained.inventorySupport, true)
  // An unnegotiated or unknown transport id never yields retained facts.
  assert.equal(t.coordinator.inventoryTransport(randomUUID()), null)
})

test('a missing purpose configuration performs no key I/O and issues nothing', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  let keyReads = 0
  const carrier = await createInventoryIssuanceCarrier({
    purpose: undefined,
    reader: reader(() => observation(t)) as never,
    clock: { sample: () => ({ wall: t.wall, monotonic: t.mono }) },
    supportHint: SUPPORT_HINT,
    transport: () => t.coordinator.inventoryTransport(t.transportId),
    selectedAssignment: t.refs[0]!,
    loadKey: (async () => {
      keyReads++
      throw Error('unreachable')
    }) as never,
  })
  assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
  assert.deepEqual(await carrier.proof('x'), { status: 'unavailable' })
  assert.equal(keyReads, 0)
  // The ordinary read-only session is untouched.
  assert.ok(t.coordinator.describe(t.opened.handle))
})

test('a legacy Connector without the support hint performs no key I/O', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    let keyReads = 0
    const carrier = await carrierInput(t, purpose, {
      supportHint: null,
      observe: () => observation(t),
      loadKey: (async () => {
        keyReads++
        throw Error('unreachable')
      }) as never,
    })
    assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
    assert.equal(keyReads, 0)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an admitted operator issuance delivers a strict purpose observation', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => observation(t, 'admin'),
    })
    const issued = await carrier.challenge()
    assert.equal(issued.status, 'challenge')
    assert.ok(issued.status === 'challenge')
    const challenge = decodeExpandedInventoryServiceChallenge(issued.wire)
    assert.equal(challenge.purpose, EXPANDED_INVENTORY_SERVICE_PURPOSE)
    assert.equal(challenge.transport_id, t.transportId)
    assert.equal(challenge.assignment_id, t.refs[0]!.assignmentId)
    assert.equal(challenge.printer_key, t.refs[0]!.printerKey)
    assert.equal(challenge.credential_jti, t.authority.credential_jti)
    assert.ok(challenge.expires_at - challenge.issued_at <= 10_000)

    const wire = await statement(t, issued.wire)
    const delivered = await carrier.proof(wire)
    assert.ok(delivered.status === 'observation')
    const envelope = decodeExpandedInventoryAttestation(delivered.wire)
    assert.equal(envelope.claims.purpose, EXPANDED_INVENTORY_PURPOSE)
    assert.equal(envelope.claims.farm_role, 'admin')
    assert.equal(envelope.claims.commands_enabled, false)
    assert.equal(envelope.claims.transport_id, t.transportId)
    assert.equal(envelope.claims.binding_digest, challenge.binding_digest)
    assert.equal(envelope.claims.assignment_id, t.refs[0]!.assignmentId)
    // The observation generation is the challenge id, not the provider epoch.
    assert.equal(envelope.claims.observation_generation, challenge.challenge_id)
    assert.notEqual(envelope.claims.observation_generation, undefined)
    assert.ok(envelope.claims.expires_at - envelope.claims.issued_at <= 30_000)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a viewer role is a bounded refusal and the ordinary read stays valid', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => ({ ok: false, reason: 'denied' }),
    })
    assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
    assert.deepEqual(await carrier.proof('x'), { status: 'unavailable' })
    assert.ok(t.coordinator.describe(t.opened.handle))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a wrong transport context yields no retained authority', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      transportId: randomUUID(),
      observe: () => observation(t),
    })
    assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a statement signed by another source is refused', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => observation(t),
    })
    const issued = await carrier.challenge()
    assert.ok(issued.status === 'challenge')
    const foreign = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    const wire = await statement(t, issued.wire, {}, foreign.privateKey)
    assert.deepEqual(await carrier.proof(wire), { status: 'unavailable' })
    assert.ok(t.coordinator.describe(t.opened.handle))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a statement that changes the echoed credential jti is refused', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => observation(t),
    })
    const issued = await carrier.challenge()
    assert.ok(issued.status === 'challenge')
    const wire = await statement(t, issued.wire, {
      credential_jti: randomUUID(),
    })
    assert.deepEqual(await carrier.proof(wire), { status: 'unavailable' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a replayed proof cannot authorize a second issuance', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => observation(t),
    })
    const issued = await carrier.challenge()
    assert.ok(issued.status === 'challenge')
    const wire = await statement(t, issued.wire)
    const first = await carrier.proof(wire)
    assert.equal(first.status, 'observation')
    // No retry and no renewal: the same wire and any second attempt are refused.
    assert.deepEqual(await carrier.proof(wire), { status: 'unavailable' })
    // A second challenge is refused too.
    assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('expiry observed after an await refuses issuance', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await carrierInput(t, purpose, {
      observe: () => observation(t),
    })
    const issued = await carrier.challenge()
    assert.ok(issued.status === 'challenge')
    const wire = await statement(t, issued.wire)
    // The proof arrives after the challenge window has already elapsed.
    const late = await carrierInput(t, purpose, {
      observe: () => observation(t),
      clock: {
        sample: () => ({ wall: t.wall + 60_000, monotonic: t.mono + 60_000 }),
      },
    })
    assert.deepEqual(await late.proof(wire), { status: 'unavailable' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a role revoked before the final observation refuses issuance', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    let reads = 0
    const carrier = await carrierInput(t, purpose, {
      observe: () =>
        // The challenge-time observation succeeds; the final one is revoked.
        ++reads === 1 ? observation(t) : { ok: false, reason: 'denied' },
    })
    const issued = await carrier.challenge()
    assert.ok(issued.status === 'challenge')
    const wire = await statement(t, issued.wire)
    assert.deepEqual(await carrier.proof(wire), { status: 'unavailable' })
    // The ordinary read-only session is still valid after the refusal.
    assert.ok(t.coordinator.describe(t.opened.handle))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an assignment outside the locked set is refused', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const directory = mkdtempSync(join(process.env.ORQ_TMP ?? '.', 'purpose-'))
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    const carrier = await createInventoryIssuanceCarrier({
      purpose,
      // The locked set does not contain the browser's selector, so the dedicated
      // observation denies it. A selector alone is never authority.
      reader: reader((input) =>
        t.refs.some(
          (ref) =>
            ref.assignmentId === input?.selectedAssignment?.assignmentId &&
            ref.printerKey === input?.selectedAssignment?.printerKey,
        )
          ? observation(t)
          : { ok: false, reason: 'denied' },
      ) as never,
      clock: { sample: () => ({ wall: t.wall, monotonic: t.mono }) },
      supportHint: SUPPORT_HINT,
      transport: () => t.coordinator.inventoryTransport(t.transportId),
      selectedAssignment: {
        assignmentId: randomUUID(),
        agentId: t.authority.agent_id,
        printerKey: 'foreign-printer',
      },
    })
    assert.deepEqual(await carrier.challenge(), { status: 'unavailable' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the retained binding is the exact delivered canonical binding', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
  })
  const retained = t.coordinator.inventoryTransport(t.transportId)
  assert.ok(retained)
  assert.equal(
    canonicalize(retained.binding),
    canonicalize(t.browserEndpoint.bindings[0]),
  )
  assert.equal(
    canonicalize(retained.binding),
    canonicalize(t.connectorEndpoint.bindings[0]),
  )
})

test('real coordinator and browser carrier deliver one final operator observation to both current sides and forward a two-row query', async () => {
  const t = await transport({
    browser: optIn(false),
    connector: optIn(true),
    actualBrowser: true,
    clock: { wall: Date.now(), mono: performance.now() },
  })
  const directory = mkdtempSync(
    join(process.env.ORQ_TMP ?? '.', 'browser-purpose-'),
  )
  try {
    const client = t.browserClient!
    const serviceId = randomUUID()
    assert.equal(client.inventoryGrant(), null)
    assert.equal(client.requestInventoryRead({}), false)
    assert.equal(
      client.requestInventory({
        assignmentId: t.refs[0]!.assignmentId,
        printerKey: t.refs[0]!.printerKey,
        serviceId,
      }),
      true,
    )
    const request = t.inventoryRequest()!
    assert.equal(request.t, 'browser.inventory-request')
    assert.equal(request.transport_id, t.transportId)
    const { purpose } = await purposeKey(directory, t.wall, true)
    let reads = 0
    const carrier = await createInventoryIssuanceCarrier({
      purpose,
      reader: reader(() => {
        reads++
        return observation(t)
      }) as never,
      clock: { sample: () => ({ wall: t.wall, monotonic: t.mono }) },
      supportHint: SUPPORT_HINT,
      transport: () => t.coordinator.inventoryTransport(t.transportId),
      selectedAssignment: t.refs[0]!,
      selectedServiceId: serviceId,
    })
    const challenge = await carrier.challenge()
    assert.ok(challenge.status === 'challenge')
    const result = await carrier.proof(
      await statement(t, challenge.wire, { current_service_id: serviceId }),
    )
    assert.ok(result.status === 'observation')
    assert.equal(
      reads,
      2,
      'final authoritative observation follows verified proof',
    )
    assert.equal(
      t.coordinator.deliverInventoryObservation({
        v: 1,
        t: 'browser.inventory-role-observation',
        transport_id: t.transportId,
        wire: result.wire,
        context: result.context,
      }),
      true,
    )
    for (let i = 0; i < 50 && !client.inventoryGrant(); i++)
      await new Promise<void>((resolve) => setImmediate(resolve))
    const grant = client.inventoryGrant()
    assert.ok(grant)
    assert.equal(grant.claims.farm_role, 'operator')
    assert.equal(grant.context.provenance, 'connector-assertion')
    assert.equal(grant.context.statement.current_service_id, serviceId)
    const connectorFrames = t.connectorEndpoint.wires.map((wire) =>
      JSON.parse(wire),
    )
    const browserFrames = t.browserEndpoint.wires.map((wire) =>
      JSON.parse(wire),
    )
    assert.equal(
      connectorFrames.filter(
        (frame) => frame.t === 'connector.inventory-role-observation',
      ).length,
      1,
    )
    assert.equal(
      browserFrames.filter(
        (frame) => frame.t === 'browser.inventory-role-observation',
      ).length,
      1,
    )
    assert.equal(
      connectorFrames.find(
        (frame) => frame.t === 'connector.inventory-role-observation',
      ).wire,
      grant.wire,
    )
    const query = {
      v: 1,
      t: 'spool.read',
      requestId: randomUUID(),
      farmId: t.authority.farm_id,
      agentId: t.authority.agent_id,
      assignmentId: t.refs[0]!.assignmentId,
      printerKey: t.refs[0]!.printerKey,
      serviceId,
      kind: 'page',
      search: '',
      cursor: null,
      limit: 2,
    }
    assert.equal(SpoolInventoryReadRequest.safeParse(query).success, true)
    assert.equal(client.requestInventoryRead(query), true)
    assert.deepEqual(t.readQueries, [query])
    client.close()
    assert.equal(client.inventoryGrant(), null)
    assert.equal(client.requestInventoryRead(query), false)
  } finally {
    t.browserClient?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('authenticated Connector mounts only its signed observation and reads the exact second assignment', async () => {
  const clock = {
    sample: () => ({ wall: Date.now(), monotonic: performance.now() }),
  }
  const now = clock.sample()
  const directory = mkdtempSync(
    join(process.env.ORQ_TMP ?? '.', 'connector-purpose-'),
  )
  let t: Awaited<ReturnType<typeof transport>> | undefined
  let provider: ReturnType<typeof createSpoolmanProvider> | undefined
  let keys: ReturnType<typeof createInventoryPurposeKeySource> | undefined
  let dispatcher: Awaited<ReturnType<ConnectorInventoryMount['open']>> = null
  const serviceId = randomUUID()
  const matching = async <T>(read: () => T | undefined | false): Promise<T> => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = read()
      if (value) return value
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    }
    throw Error('Expected inventory state was never reached')
  }
  try {
    const { purpose } = await purposeKey(directory, now.wall, true)
    let metadataReads = 0
    const identity = new ConnectorIdentity(
      generateKeyPairSync('ed25519').privateKey,
    )
    t = await transport({
      browser: optIn(false),
      connector: optIn(true),
      actualBrowser: true,
      clock: { wall: now.wall, mono: now.monotonic },
      actualConnector: {
        identity,
        mount({ farmId, agentId, refs }) {
          const spoolman = {
            farmId,
            serviceId,
            origin: 'http://spoolman.local:8000',
            limit: 200,
          }
          class SpoolmanSocket extends EventEmitter {
            constructor() {
              super()
              queueMicrotask(() => this.emit('open'))
            }
            ping() {}
            terminate() {
              this.emit('close')
            }
          }
          provider = createSpoolmanProvider({
            config: spoolman,
            signal: new AbortController().signal,
            transport: {
              fetch: async () =>
                new Response(
                  JSON.stringify(
                    [1, 2, 3].map((id) => ({
                      id,
                      filament: { id: 1 },
                      archived: false,
                    })),
                  ),
                  { headers: { 'content-type': 'application/json' } },
                ),
              socket: () => new SpoolmanSocket() as never,
              now: Date.now,
            },
          })
          const runtime = {
            farmId,
            agentId,
            configurationRevision: 1,
            collection: { spoolman },
            assignments: refs.map(({ assignmentId, printerKey }) => ({
              farm_id: farmId,
              agent_id: agentId,
              assignment_id: assignmentId,
              printer_key: printerKey,
            })),
            provider,
          }
          const source = createInventoryServiceObservationSource({
            scope: { farmId, agentId },
            currentRuntime: () => runtime,
            readDurableRevision: () => 1,
          })
          keys = createInventoryPurposeKeySource({
            metadataPath: '/inventory-purpose-key',
            fetch: async (url) => {
              assert.equal(url, origin + '/inventory-purpose-key')
              metadataReads++
              const response = new Response(
                encodeExpandedInventoryKeyMetadata(purpose.metadata),
                {
                  headers: { 'content-type': 'application/json' },
                },
              )
              Object.defineProperty(response, 'url', { value: url })
              return response
            },
            clock,
          })
          assert.equal(
            keys.update({
              enrollment: {
                authenticated: true,
                enabled: true,
                origin,
                issuer: purpose.metadata.issuer,
                revision: 1,
                expiresAt: now.wall + 30_000,
              },
              configuration: {
                enabled: true,
                purpose: EXPANDED_INVENTORY_PURPOSE,
                issuer: purpose.metadata.issuer,
                key_id: purpose.metadata.key_id,
                revision: 1,
                expiresAt: now.wall + 30_000,
                ttlMs: 30_000,
              },
              bindingExpiresAt: now.wall + 30_000,
            }),
            true,
          )
          return createConnectorInventoryMount({
            responder: createInventoryServiceResponder({ source, clock }),
            keys,
            source,
            provider: () => provider ?? null,
            clock,
          })
        },
      },
    })
    const { actual, coordinator, transportId, connectorEndpoint } = t
    assert.ok(actual)
    await matching(
      () => provider?.snapshot().qualification.kind === 'observed-exhaustive',
    )
    const selected = t.refs[1]!
    const browser = t.browserClient!
    assert.equal(browser.requestInventory({ ...selected, serviceId }), true)
    const carrier = await createInventoryIssuanceCarrier({
      purpose,
      reader: reader(() => ({
        ...observation(t!),
        selectedAssignment: selected,
      })) as never,
      clock: { sample: () => ({ wall: t!.wall, monotonic: t!.mono }) },
      supportHint: SUPPORT_HINT,
      transport: () => coordinator.inventoryTransport(transportId),
      selectedAssignment: selected,
      selectedServiceId: serviceId,
    })
    const challenge = await carrier.challenge()
    assert.ok(challenge.status === 'challenge')
    assert.equal(actual.channel(), undefined)
    connectorEndpoint.send(
      encodeExpandedInventoryServerFrame({
        v: 1,
        t: 'connector.inventory-service-challenge',
        transport_id: transportId,
        wire: challenge.wire,
      }),
    )
    const proof = await matching(actual.proof)
    assert.equal(actual.channel(), undefined)
    assert.equal(actual.closedInventory(), 0)
    assert.equal(metadataReads, 1)
    const grant = await carrier.proof(proof)
    assert.ok(grant.status === 'observation')
    assert.equal(grant.context.statement.assignment_id, selected.assignmentId)
    assert.equal(
      coordinator.deliverInventoryObservation({
        v: 1,
        t: 'browser.inventory-role-observation',
        transport_id: transportId,
        wire: grant.wire,
        context: grant.context,
      }),
      true,
    )
    const channel = await matching(actual.channel)
    assert.equal(channel.supported(), true)
    const replies: string[] = []
    const peer = {}
    const port = { emit: (wire: string) => replies.push(wire), close() {} }
    const currentPeer = () => peer
    assert.equal(
      await channel.open({ attestation: challenge.wire, port, currentPeer }),
      null,
    )
    dispatcher = await channel.open({
      attestation: grant.wire,
      port,
      currentPeer,
    })
    assert.ok(dispatcher)
    assert.equal(
      await channel.open({ attestation: grant.wire, port, currentPeer }),
      null,
    )
    await dispatcher.dispatch(
      JSON.stringify({
        v: 1,
        t: 'spool.read',
        requestId: randomUUID(),
        farmId: t.authority.farm_id,
        agentId: selected.agentId,
        assignmentId: selected.assignmentId,
        printerKey: selected.printerKey,
        serviceId,
        kind: 'page',
        search: '',
        cursor: null,
        limit: 2,
      }),
    )
    assert.equal(replies.length, 1)
    assert.deepEqual(
      JSON.parse(replies[0]!).result.rows.map(
        (row: { spoolId: number }) => row.spoolId,
      ),
      [1, 2],
    )
    assert.ok(browser.inventoryGrant())
    connectorEndpoint.send(
      encodeExpandedInventoryServerFrame({
        v: 1,
        t: 'rtc.inventory-unavailable',
        transport_id: transportId,
        reason: 'expired',
      }),
    )
    await matching(() => actual.closedInventory() === 1)
    assert.equal(channel.eligible(), false)
  } finally {
    dispatcher?.close()
    t?.browserClient?.close()
    await t?.actual?.client.dispose(1000)
    keys?.close()
    provider?.close()
    await provider?.done
    rmSync(directory, { recursive: true, force: true })
  }
})

test('verified service identity mismatch refuses issuance before the final role read', async () => {
  const t = await transport({ browser: optIn(false), connector: optIn(true) })
  const directory = mkdtempSync(
    join(process.env.ORQ_TMP ?? '.', 'service-mismatch-'),
  )
  try {
    const { purpose } = await purposeKey(directory, t.wall)
    let reads = 0
    const carrier = await createInventoryIssuanceCarrier({
      purpose,
      reader: reader(() => {
        reads++
        return observation(t)
      }) as never,
      clock: { sample: () => ({ wall: t.wall, monotonic: t.mono }) },
      supportHint: SUPPORT_HINT,
      transport: () => t.coordinator.inventoryTransport(t.transportId),
      selectedAssignment: t.refs[0]!,
      selectedServiceId: randomUUID(),
    })
    const challenge = await carrier.challenge()
    assert.ok(challenge.status === 'challenge')
    assert.deepEqual(await carrier.proof(await statement(t, challenge.wire)), {
      status: 'unavailable',
    })
    assert.equal(reads, 1)
    assert.equal(
      t.browserEndpoint.wires.some((wire) => wire.includes('role-observation')),
      false,
    )
    assert.equal(
      t.connectorEndpoint.wires.some((wire) =>
        wire.includes('role-observation'),
      ),
      false,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
