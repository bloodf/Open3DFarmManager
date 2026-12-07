import test from 'node:test'
import assert from 'node:assert/strict'
import { IncomingMessage, createServer, request } from 'node:http'
import { Socket } from 'node:net'
import { createRequire } from 'node:module'
import { realpathSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  decodeSignallingClientFrame,
  MAX_SIGNALLING_SOCKET_BYTES,
} from '../../packages/farm-protocol/src/signalling-socket.ts'
import {
  EXPANDED_INVENTORY_ACCEPT_WIRE,
  EXPANDED_INVENTORY_CHANNEL_LABEL,
  EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
  EXPANDED_INVENTORY_NEGOTIATION_STATES,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  EXPANDED_INVENTORY_UNAVAILABLE_REASONS,
  ExpandedInventoryClientControl,
  ExpandedInventoryServerControl,
  decodeNegotiatedSignallingClientFrame,
  decodeNegotiatedSignallingServerFrame,
  encodeExpandedInventoryServerFrame,
  expandedInventoryCarrierDecision,
  expandedInventoryMutualSupport,
  type ExpandedInventoryEndpointSupport,
} from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  PAUSE_SIGNALLING_SUBPROTOCOL,
  SIGNALLING_SUBPROTOCOL,
  inspectSignallingUpgrade,
  installSignallingWebSocketBounds,
} from '../../apps/farm/server/services/signalling-websocket-boundary.ts'
import {
  SignallingCoordinator,
  type SignallingAuthority,
  type SignallingEndpoint,
} from '../../apps/farm/server/services/signalling-coordinator.ts'
import { signBrowserTransportProof } from '../../packages/farm-protocol/src/browser-transport-proof.ts'
import {
  CredentialProofChallenge,
  CredentialProofCompletion,
  CredentialProofRequest,
  credentialProofPayload,
} from '../../packages/farm-protocol/src/credential-proof.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import { connectorKeyBinding } from '../../apps/farm/server/utils/connector-credentials.ts'
import type { CredentialAcceptanceDecision } from '../../apps/farm/server/storage/postgres-connector-credential-acceptance.ts'
import type { RtcSessionBinding } from '../../packages/farm-protocol/src/rtc-session-binding.ts'

const origin = 'https://farm.example'
const id = randomUUID()
const otherId = randomUUID()
const sdp = (hex: string) =>
  `v=0\r\na=fingerprint:sha-256 ${Array(32).fill(hex).join(':')}\r\n`

test('qualified constants and state names are exact', () => {
  assert.equal(
    EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
    'open3dfarm.inventory-signalling.v1',
  )
  assert.equal(SIGNALLING_SUBPROTOCOL, 'open3dfarm.signalling.v1')
  assert.equal(
    EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
    'open3dfarm-expanded-inventory-service',
  )
  assert.equal(EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE, '1')
  assert.equal(EXPANDED_INVENTORY_CHANNEL_LABEL, 'readonly-inventory-v1')
  assert.equal(
    EXPANDED_INVENTORY_CHANNEL_PROTOCOL,
    'open3dfarm.inventory-read.v1',
  )
  assert.equal(
    EXPANDED_INVENTORY_ACCEPT_WIRE,
    '{"t":"inventory.read.accept","v":1}',
  )
  assert.deepEqual(EXPANDED_INVENTORY_NEGOTIATION_STATES, [
    'unsupported',
    'support-known',
    'unavailable',
  ])
  assert.deepEqual(EXPANDED_INVENTORY_UNAVAILABLE_REASONS, [
    'unsupported',
    'unavailable',
    'expired',
  ])
})

test('mutual support needs both actual opt-in selections and the exact header', () => {
  const optIn = {
    selectedProtocol: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
    serviceSupportHeader: false,
  }
  const optInConnector = { ...optIn, serviceSupportHeader: true }
  const legacy = {
    selectedProtocol: SIGNALLING_SUBPROTOCOL,
    serviceSupportHeader: true,
  }
  assert.equal(
    expandedInventoryMutualSupport({
      browser: optIn,
      connector: optInConnector,
    }),
    true,
  )
  // A legacy selection on either socket never establishes it.
  assert.equal(
    expandedInventoryMutualSupport({
      browser: legacy,
      connector: optInConnector,
    }),
    false,
  )
  assert.equal(
    expandedInventoryMutualSupport({ browser: optIn, connector: legacy }),
    false,
  )
  // A missing header, or a browser that claims the Connector hint, never does.
  assert.equal(
    expandedInventoryMutualSupport({ browser: optIn, connector: optIn }),
    false,
  )
  assert.equal(
    expandedInventoryMutualSupport({
      browser: { ...optIn, serviceSupportHeader: true },
      connector: optIn,
    }),
    false,
  )
})

test('support control is the exact literal and every carrier stays strict', () => {
  assert.equal(
    encodeExpandedInventoryServerFrame({
      v: 1,
      t: 'rtc.inventory-support',
      transport_id: id,
    }),
    `{"v":1,"t":"rtc.inventory-support","transport_id":"${id}"}`,
  )
  const challenge = {
    v: 1,
    t: 'connector.inventory-service-challenge',
    transport_id: id,
    wire: 'a'.repeat(2048),
  }
  const observation = {
    v: 1,
    t: 'connector.inventory-role-observation',
    transport_id: id,
    wire: 'b'.repeat(2048),
  }
  const unavailable = {
    v: 1,
    t: 'rtc.inventory-unavailable',
    transport_id: id,
    reason: 'unavailable',
  }
  for (const frame of [challenge, observation, unavailable])
    assert.deepEqual(
      decodeNegotiatedSignallingServerFrame(JSON.stringify(frame)),
      frame,
    )
  for (const extra of [
    { role: 'owner' },
    { service_id: 'service_text' },
    { commands_enabled: true },
    { assignment_id: id },
  ])
    for (const frame of [challenge, observation, unavailable])
      assert.throws(() =>
        decodeNegotiatedSignallingServerFrame(
          JSON.stringify({ ...frame, ...extra }),
        ),
      )
  const proof = {
    v: 1,
    t: 'connector.inventory-service-proof',
    transport_id: id,
    wire: 'c'.repeat(2048),
  }
  const browserRequest = {
    v: 1,
    t: 'browser.inventory-request',
    transport_id: id,
    assignment_id: otherId,
    printer_key: 'printer-1',
  }
  for (const frame of [proof, browserRequest])
    assert.deepEqual(
      decodeNegotiatedSignallingClientFrame(JSON.stringify(frame)),
      frame,
    )
  for (const extra of [{ role: 'owner' }, { service_id: 'x' }, { wire: 'c' }])
    assert.throws(() =>
      decodeNegotiatedSignallingClientFrame(
        JSON.stringify({ ...browserRequest, ...extra }),
      ),
    )
  assert.throws(() =>
    decodeNegotiatedSignallingServerFrame(
      JSON.stringify({ ...unavailable, reason: 'foreign-record' }),
    ),
  )
})

test('inventory request requires both bounded selectors and rejects duplicate fields', () => {
  const request = {
    v: 1,
    t: 'browser.inventory-request',
    transport_id: id,
    assignment_id: otherId,
    printer_key: 'impressora-日本',
  }
  const wire = JSON.stringify(request)
  assert.deepEqual(decodeNegotiatedSignallingClientFrame(wire), request)
  for (const selectors of [
    { assignment_id: undefined },
    { printer_key: undefined },
    { assignment_id: 'foreign' },
    { printer_key: '' },
    { printer_key: 'a'.repeat(129) },
    { printer_key: 'printer\0' },
    { agent_id: id },
  ])
    assert.throws(() =>
      decodeNegotiatedSignallingClientFrame(
        JSON.stringify({ ...request, ...selectors }),
      ),
    )
  assert.throws(() =>
    decodeNegotiatedSignallingClientFrame(
      wire.replace(/}$/, ',"printer_key":"duplicate"}'),
    ),
  )
})

test('inner wires stay within 2 KiB and the outer budget applies before parsing', () => {
  for (const bytes of [2049, 4096]) {
    assert.throws(() =>
      decodeNegotiatedSignallingClientFrame(
        JSON.stringify({
          v: 1,
          t: 'connector.inventory-service-proof',
          transport_id: id,
          wire: 'c'.repeat(bytes),
        }),
      ),
    )
    assert.throws(() =>
      decodeNegotiatedSignallingServerFrame(
        JSON.stringify({
          v: 1,
          t: 'connector.inventory-role-observation',
          transport_id: id,
          wire: 'b'.repeat(bytes),
        }),
      ),
    )
  }
  // A multibyte wire is bounded by UTF-8 bytes, not by character count.
  assert.throws(() =>
    decodeNegotiatedSignallingServerFrame(
      JSON.stringify({
        v: 1,
        t: 'connector.inventory-role-observation',
        transport_id: id,
        wire: 'é'.repeat(1025),
      }),
    ),
  )
  assert.doesNotThrow(() =>
    decodeNegotiatedSignallingServerFrame(
      JSON.stringify({
        v: 1,
        t: 'connector.inventory-role-observation',
        transport_id: id,
        wire: 'é'.repeat(1024),
      }),
    ),
  )
  assert.throws(() =>
    decodeNegotiatedSignallingClientFrame(
      ' '.repeat(MAX_SIGNALLING_SOCKET_BYTES + 1),
    ),
  )
})

test('the legacy strict parser is unchanged and never sees an extension frame', () => {
  const begin = {
    v: 1,
    t: 'browser.begin',
    farm_id: id,
    agent_id: id,
    key_id: id,
  }
  assert.deepEqual(decodeSignallingClientFrame(JSON.stringify(begin)), begin)
  assert.deepEqual(
    decodeNegotiatedSignallingClientFrame(JSON.stringify(begin)),
    begin,
  )
  for (const wire of [
    JSON.stringify({
      v: 1,
      t: 'browser.inventory-request',
      transport_id: id,
      assignment_id: otherId,
      printer_key: 'printer-1',
    }),
    JSON.stringify({
      v: 1,
      t: 'connector.inventory-service-proof',
      transport_id: id,
      wire: 'c'.repeat(64),
    }),
  ]) {
    assert.throws(() => decodeSignallingClientFrame(wire))
    assert.ok(
      ExpandedInventoryClientControl.safeParse(JSON.parse(wire)).success,
    )
  }
  assert.equal(
    ExpandedInventoryServerControl.safeParse({
      v: 1,
      t: 'rtc.binding',
      binding: {},
    }).success,
    false,
  )
})

test('a recognized carrier is admitted only in state and never grants', () => {
  const browserRequest = {
    v: 1,
    t: 'browser.inventory-request',
    transport_id: id,
    assignment_id: otherId,
    printer_key: 'printer-1',
  } as const
  const proof = {
    v: 1,
    t: 'connector.inventory-service-proof',
    transport_id: id,
    wire: 'c'.repeat(64),
  } as const
  const admitted = {
    role: 'browser',
    support: 'support-known',
    transportId: id,
    control: browserRequest,
    latched: false,
  } as const
  assert.equal(expandedInventoryCarrierDecision(admitted), 'unavailable')
  assert.equal(
    expandedInventoryCarrierDecision({
      ...admitted,
      role: 'connector',
      control: proof,
    }),
    'unavailable',
  )
  // Wrong transport, wrong peer role, no mutual support, already latched.
  for (const denied of [
    { ...admitted, transportId: otherId },
    { ...admitted, role: 'connector' as const },
    { ...admitted, control: proof },
    { ...admitted, support: 'unsupported' as const },
    { ...admitted, support: 'unavailable' as const },
    { ...admitted, transportId: null },
    { ...admitted, latched: true },
    {
      ...admitted,
      role: 'connector' as const,
      control: { ...browserRequest, transport_id: otherId },
    },
  ])
    assert.equal(expandedInventoryCarrierDecision(denied), 'silent')
})

function input(
  role: 'browser' | 'connector' = 'connector',
  protocol: string = SIGNALLING_SUBPROTOCOL,
  extra: string[] = [],
  url = '/api/signalling/' + role,
) {
  const raw = new IncomingMessage(new Socket())
  raw.method = 'GET'
  raw.url = url
  raw.rawHeaders = [
    'Host',
    'farm.example',
    'Upgrade',
    'websocket',
    'Connection',
    'Upgrade',
    'Sec-WebSocket-Version',
    '13',
    'Sec-WebSocket-Key',
    randomBytes(16).toString('base64'),
    'Sec-WebSocket-Protocol',
    protocol,
    ...(role === 'browser'
      ? ['Origin', origin, 'Cookie', '__Host-open3dfarmmanager-session=x']
      : []),
    ...extra,
  ]
  return { _req: raw }
}

test('read-only accepts exactly one legacy or opt-in token and keeps other modes strict', () => {
  for (const role of ['browser', 'connector'] as const) {
    assert.equal(
      inspectSignallingUpgrade(input(role), role, origin).protocol,
      SIGNALLING_SUBPROTOCOL,
    )
    assert.equal(
      inspectSignallingUpgrade(
        input(role, EXPANDED_INVENTORY_SIGNALLING_PROTOCOL),
        role,
        origin,
      ).protocol,
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
    )
    // Never a list, never a second token, never an unknown token.
    for (const offered of [
      SIGNALLING_SUBPROTOCOL + ',' + EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL + ',' + SIGNALLING_SUBPROTOCOL,
      'open3dfarm.signalling.v2',
      SIGNALLING_SUBPROTOCOL + ' ',
      '',
    ])
      assert.throws(() =>
        inspectSignallingUpgrade(input(role, offered), role, origin),
      )
    assert.throws(() =>
      inspectSignallingUpgrade(
        input(role, EXPANDED_INVENTORY_SIGNALLING_PROTOCOL, [
          'Sec-WebSocket-Protocol',
          SIGNALLING_SUBPROTOCOL,
        ]),
        role,
        origin,
      ),
    )
    // Pause and configuration keep exactly their own token.
    assert.equal(
      inspectSignallingUpgrade(
        input(
          role,
          PAUSE_SIGNALLING_SUBPROTOCOL,
          [],
          '/api/signalling/pause-' + role,
        ),
        role,
        origin,
        'pause',
      ).protocol,
      PAUSE_SIGNALLING_SUBPROTOCOL,
    )
    for (const offered of [
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      SIGNALLING_SUBPROTOCOL,
    ]) {
      assert.throws(() =>
        inspectSignallingUpgrade(
          input(role, offered, [], '/api/signalling/pause-' + role),
          role,
          origin,
          'pause',
        ),
      )
      assert.throws(() =>
        inspectSignallingUpgrade(
          input(role, offered, [], '/api/signalling/config-' + role),
          role,
          origin,
          'configuration',
        ),
      )
    }
    // The opt-in token never works on another path or with a query.
    assert.throws(() =>
      inspectSignallingUpgrade(
        input(
          role,
          EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
          [],
          '/api/signalling/' + role + '?mode=read-only',
        ),
        role,
        origin,
      ),
    )
  }
  // The capability hint alone never selects the extension.
  const hinted = input('connector', SIGNALLING_SUBPROTOCOL, [
    EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
    EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
  ])
  assert.equal(
    inspectSignallingUpgrade(hinted, 'connector', origin).protocol,
    SIGNALLING_SUBPROTOCOL,
  )
})

test('the actual native upgrade echoes exactly the offered token', async () => {
  const nuxtRequire = createRequire(
    realpathSync(createRequire(import.meta.url).resolve('nuxt/package.json')),
  )
  const builderRequire = createRequire(
    nuxtRequire.resolve('@nuxt/nitro-server'),
  )
  const nitroRequire = createRequire(
    builderRequire.resolve('nitropack/package.json'),
  )
  assert.equal(
    JSON.parse(
      readFileSync(builderRequire.resolve('nitropack/package.json'), 'utf8'),
    ).version,
    '2.14.0',
  )
  assert.equal(
    JSON.parse(
      readFileSync(
        join(
          dirname(nitroRequire.resolve('crossws/adapters/node')),
          '../../package.json',
        ),
        'utf8',
      ),
    ).version,
    '0.3.5',
  )
  const { createApp, defineWebSocketHandler, toNodeListener } = await import(
    join(dirname(nitroRequire.resolve('h3')), 'index.mjs')
  )
  const { default: nodeAdapter } = await import(
    nitroRequire.resolve('crossws/adapters/node')
  )
  const app = createApp()
  let opened = 0
  const route = (path: string, mode: 'read-only' | 'pause') =>
    app.use(
      path,
      defineWebSocketHandler({
        upgrade(input: unknown) {
          inspectSignallingUpgrade(input, 'connector', origin, mode)
        },
        open() {
          opened++
        },
      }),
    )
  route('/api/signalling/connector', 'read-only')
  route('/api/signalling/pause-connector', 'pause')
  installSignallingWebSocketBounds(app)
  const adapter = nodeAdapter(app.websocket)
  const server = createServer(toNodeListener(app))
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', adapter.handleUpgrade)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    for (const [path, offered, expected] of [
      [
        '/api/signalling/connector',
        SIGNALLING_SUBPROTOCOL,
        SIGNALLING_SUBPROTOCOL,
      ],
      [
        '/api/signalling/connector',
        EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
        EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      ],
      [
        '/api/signalling/pause-connector',
        PAUSE_SIGNALLING_SUBPROTOCOL,
        PAUSE_SIGNALLING_SUBPROTOCOL,
      ],
    ] as const)
      assert.equal(await upgrade(path, offered, address.port), expected)
    for (const [path, offered] of [
      [
        '/api/signalling/connector',
        SIGNALLING_SUBPROTOCOL + ',' + EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      ],
      ['/api/signalling/connector', 'open3dfarm.signalling.v2'],
      [
        '/api/signalling/pause-connector',
        EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      ],
    ] as const)
      assert.equal(await upgrade(path, offered, address.port), 403)
    assert.equal(opened, 3)
  } finally {
    adapter.closeAll(1000, undefined, true)
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

function upgrade(
  path: string,
  protocol: string,
  port: number,
): Promise<string | number | undefined> {
  const req = request({
    host: '127.0.0.1',
    port,
    path,
    headers: {
      Host: 'farm.example',
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      'Sec-WebSocket-Protocol': protocol,
    },
  })
  const settled = new Promise<string | number | undefined>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Fixture deadline exceeded')),
        3000,
      )
      req.once('upgrade', (res, socket) => {
        clearTimeout(timer)
        socket.destroy()
        resolve(res.headers['sec-websocket-protocol'])
      })
      req.once('response', (res) => {
        clearTimeout(timer)
        res.resume()
        res.once('end', () => resolve(res.statusCode))
      })
      req.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    },
  )
  req.end()
  return settled.finally(() => req.destroy())
}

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

/** Drives one admitted v2 transport with fake endpoints and a frozen clock. */
async function transport(options: {
  browser?: ExpandedInventoryEndpointSupport
  connector?: ExpandedInventoryEndpointSupport
}) {
  const wall = 1_000_000,
    mono = 5_000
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
  const spki = base64url(
    new Uint8Array(
      await crypto.subtle.exportKey('spki', connectorKey.publicKey),
    ),
  )
  const connector = await connectorKeyBinding(spki)
  const agent = randomUUID(),
    farm = randomUUID(),
    keyId = randomUUID(),
    jti = randomUUID()
  const assignments = await assignmentSetDigest(
    { farmId: farm, agentId: agent },
    [
      {
        assignmentId: randomUUID(),
        agentId: agent,
        printerKey: 'fixture-printer',
      },
    ],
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
        connectorKey.publicKey,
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
      async read(scope) {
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
  const browserEndpoint = endpoint(options.browser),
    connectorEndpoint = endpoint(options.connector)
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
  assert.equal(
    await coordinator.prove(
      opened.handle,
      await signBrowserTransportProof(opened.challenge, browserKey.privateKey),
    ),
    true,
  )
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
  assert.equal(before.expandedInventorySupport, false)
  const transportId = before.transportId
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
  return {
    coordinator,
    browserEndpoint,
    connectorEndpoint,
    opened,
    attached,
    transportId,
  }
}

const optIn = (
  serviceSupportHeader: boolean,
): ExpandedInventoryEndpointSupport => ({
  selectedProtocol: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  serviceSupportHeader,
})
const legacy = (
  serviceSupportHeader: boolean,
): ExpandedInventoryEndpointSupport => ({
  selectedProtocol: SIGNALLING_SUBPROTOCOL,
  serviceSupportHeader,
})

test('mutual opt-in emits exactly one support control per peer after the v2 binding', async () => {
  const {
    coordinator,
    browserEndpoint,
    connectorEndpoint,
    opened,
    transportId,
  } = await transport({ browser: optIn(false), connector: optIn(true) })
  const expected = `{"v":1,"t":"rtc.inventory-support","transport_id":"${transportId}"}`
  assert.deepEqual(
    browserEndpoint.wires.filter((w) => w.includes('inventory')),
    [expected],
  )
  assert.deepEqual(
    connectorEndpoint.wires.filter((w) => w.includes('inventory')),
    [expected],
  )
  // The binding is the ordinary read-only v2 binding and grants no commands.
  assert.equal(browserEndpoint.bindings.length, 1)
  assert.equal(connectorEndpoint.bindings.length, 1)
  assert.equal(browserEndpoint.bindings[0]?.commands_enabled, false)
  assert.equal(
    coordinator.describe(opened.handle)?.expandedInventorySupport,
    true,
  )
  // A later relayed frame never repeats the support control.
  const attached = connectorEndpoint.bindings.length === 1
  assert.ok(attached)
  assert.equal(
    await coordinator.receiveAndWait(
      opened.handle,
      JSON.stringify({
        v: 1,
        t: 'rtc.ice',
        transport_id: transportId,
        seq: 1,
        p: { candidate: '', sdpMid: null, sdpMLineIndex: null },
      }),
    ),
    true,
  )
  assert.equal(
    browserEndpoint.wires.filter((w) => w.includes('inventory')).length,
    1,
  )
  assert.equal(
    connectorEndpoint.wires.filter((w) => w.includes('inventory')).length,
    1,
  )
  coordinator.dispose()
})

test('no support control without both opt-in selections and the exact header value', async () => {
  for (const options of [
    { browser: legacy(true), connector: optIn(true) },
    { browser: optIn(false), connector: legacy(true) },
    { browser: optIn(false), connector: optIn(false) },
    { browser: legacy(false), connector: legacy(true) },
    { connector: optIn(true) },
    { browser: optIn(false) },
  ]) {
    const { coordinator, browserEndpoint, connectorEndpoint } =
      await transport(options)
    assert.deepEqual(
      browserEndpoint.wires.filter((w) => w.includes('inventory')),
      [],
    )
    assert.deepEqual(
      connectorEndpoint.wires.filter((w) => w.includes('inventory')),
      [],
    )
    // The ordinary read-only session still completes with its v2 binding.
    assert.equal(browserEndpoint.bindings.length, 1)
    assert.equal(connectorEndpoint.bindings.length, 1)
    assert.equal(browserEndpoint.closed, false)
    assert.equal(connectorEndpoint.closed, false)
    coordinator.dispose()
  }
})
