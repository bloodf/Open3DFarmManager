import { credentialProofPayload } from '../../packages/farm-protocol/src/credential-proof.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { verifyBrowserTransportProof } from '../../packages/farm-protocol/src/browser-transport-proof.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  generateKeyPairSync,
  randomUUID,
  randomBytes,
  createHash,
  createPublicKey,
  verify,
} from 'node:crypto'
import {
  SignallingClientChannel,
  LEGACY_SIGNALLING_PROTOCOL,
  type SocketPort,
} from '../../packages/connector/src/webrtc/signalling-client-channel.ts'
import {
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL as expanded,
  EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER as header,
} from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  AuthenticatedBrowserSignallingClient,
  browserSocket,
} from '../../apps/farm/app/utils/webrtc/authenticated-signalling-client.ts'
import {
  AuthenticatedConnectorSignallingClient,
  connectorSocket,
  pauseConnectorSocket,
} from '../../packages/connector/src/cloud/authenticated-signalling-client.ts'
import { ConnectorIdentity } from '../../packages/connector/src/identity/store.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
class Socket implements SocketPort {
  handlers: Parameters<SocketPort['bind']>[0] | undefined
  sent: string[] = []
  closed = 0
  buffered = 0
  resolveClosed = () => {}
  closure = new Promise<void>((resolve) => {
    this.resolveClosed = resolve
  })
  readonly protocol: string
  readonly holdClose: boolean
  constructor(protocol: string, holdClose = false) {
    this.protocol = protocol
    this.holdClose = holdClose
  }
  selectedProtocol() {
    return this.protocol
  }
  isOpen() {
    return this.closed === 0
  }
  bufferedBytes() {
    return this.buffered
  }
  send(wire: string, done: (error?: Error) => void) {
    this.sent.push(wire)
    done()
  }
  bind(handlers: Parameters<SocketPort['bind']>[0]) {
    this.handlers = handlers
    return () => {
      this.handlers = undefined
    }
  }
  close() {
    this.closed++
    if (!this.holdClose) this.resolveClosed()
  }
  waitClosed() {
    return this.closure
  }
}

for (const failure of ['error', 'close', 'wrong-token', 'factory'] as const) {
  test(`one disposed opt-in attempt then fresh legacy on ${failure}`, async () => {
    const sockets: Socket[] = [],
      offered: string[] = []
    let begins = 0
    const channel = new SignallingClientChannel({
      inventory: { adapter: { onControl() {} }, transportId: () => undefined },
      onOpen: () => {
        begins++
        channel.send({
          v: 1,
          t: 'browser.begin',
          farm_id: randomUUID(),
          agent_id: randomUUID(),
          key_id: randomUUID(),
        })
      },
      onFrame: async () => {},
      onTerminal() {},
    })
    channel.connect(({ protocol }) => {
      offered.push(protocol)
      if (failure === 'factory' && offered.length === 1)
        throw Error('upgrade failed')
      const socket = new Socket(
        failure === 'wrong-token' && offered.length === 1 ? 'wrong' : protocol,
      )
      sockets.push(socket)
      return socket
    })
    try {
      await tick()
      assert.equal(begins, 0)
      if (failure !== 'factory') {
        const first = sockets[0]!
        if (failure === 'wrong-token') first.handlers!.open()
        else first.handlers![failure]()
        await tick()
        assert.equal(first.closed, 1)
        assert.deepEqual(first.sent, [])
      }
      await tick()
      assert.deepEqual(offered, [expanded, LEGACY_SIGNALLING_PROTOCOL])
      const legacy = sockets.at(-1)!
      assert.equal(begins, 0)
      legacy.handlers!.open()
      await tick()
      assert.equal(begins, 1)
      legacy.handlers!.error()
      await tick()
      assert.equal(offered.length, 2)
      assert.equal(channel.snapshot().state, 'readonly')
    } finally {
      await channel.dispose(1000)
    }
  })
}

test('teardown cancels waiting fallback and late factories', async () => {
  const first = new Socket('wrong', true)
  let calls = 0
  const channel = new SignallingClientChannel({
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {},
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return first
  })
  await tick()
  first.handlers!.open()
  await tick()
  assert.equal(first.closed, 1)
  channel.close()
  first.resolveClosed()
  await channel.dispose(1000)
  assert.equal(calls, 1)
})

test('both attempts share deadline and write capacity', async () => {
  let now = 0
  const sockets: Socket[] = []
  const channel = new SignallingClientChannel({
    clock: { now: () => now, wallNow: () => 0 },
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen: () =>
      channel.send({
        v: 1,
        t: 'browser.begin',
        farm_id: randomUUID(),
        agent_id: randomUUID(),
        key_id: randomUUID(),
      }),
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(({ protocol }) => {
    const socket = new Socket(protocol)
    sockets.push(socket)
    return socket
  })
  try {
    await tick()
    now = 7999
    sockets[0]!.handlers!.error()
    await tick()
    assert.equal(channel.deadlines().authDeadline, 8000)
    assert.equal(sockets.length, 2)
    sockets[1]!.buffered = 32768
    sockets[1]!.handlers!.open()
    await tick()
    assert.equal(channel.snapshot().reason, 'send-failed')
    assert.deepEqual(sockets[1]!.sent, [])
  } finally {
    await channel.dispose(1000)
  }
})

test('expired fallback cannot open another socket', async () => {
  let now = 0,
    calls = 0
  const first = new Socket('wrong', true)
  const channel = new SignallingClientChannel({
    clock: { now: () => now, wallNow: () => 0 },
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {},
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return first
  })
  await tick()
  first.handlers!.open()
  await tick()
  now = 8000
  first.resolveClosed()
  await tick()
  assert.equal(calls, 1)
  assert.equal(channel.snapshot().reason, 'deadline')
  await channel.dispose(1000)
})

for (const legacy of [false, true]) {
  test(`extension controls require mutual support and remain off on legacy=${legacy}`, async () => {
    const id = randomUUID(),
      controls: string[] = [],
      sockets: Socket[] = []
    const channel = new SignallingClientChannel({
      inventory: {
        adapter: {
          onControl: (control) => {
            controls.push(control.t)
          },
        },
        transportId: () => id,
      },
      onOpen() {},
      onFrame: async () => {},
      onTerminal() {},
    })
    channel.connect(({ protocol }) => {
      const socket = new Socket(protocol)
      sockets.push(socket)
      return socket
    })
    try {
      await tick()
      if (legacy) {
        sockets[0]!.handlers!.error()
        await tick()
      }
      const socket = sockets.at(-1)!
      socket.handlers!.open()
      await tick()
      socket.handlers!.message(
        JSON.stringify({ v: 1, t: 'rtc.inventory-support', transport_id: id }),
      )
      await tick()
      if (legacy) {
        assert.equal(channel.snapshot().reason, 'invalid-server-frame')
        assert.deepEqual(controls, [])
      } else {
        socket.handlers!.message(
          JSON.stringify({
            v: 1,
            t: 'rtc.inventory-unavailable',
            transport_id: id,
            reason: 'unavailable',
          }),
        )
        await tick()
        assert.deepEqual(controls, [
          'rtc.inventory-support',
          'rtc.inventory-unavailable',
        ])
        assert.equal(channel.snapshot().state, 'pending')
        socket.handlers!.message('{"v":1,"t":"unknown"}')
        await tick()
        assert.equal(channel.snapshot().reason, 'invalid-server-frame')
      }
      assert.equal(sockets.length, legacy ? 2 : 1)
    } finally {
      await channel.dispose(1000)
    }
  })
}

test('actual browser and Connector clients begin only after selected token validation', async () => {
  const keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const browser = new AuthenticatedBrowserSignallingClient(
    {
      farmId: randomUUID(),
      agentId: randomUUID(),
      keyId: randomUUID(),
      accountId: 'test',
      origin: 'https://farm.example',
      audience: 'farm-test',
      privateKey: keys.privateKey,
      publicKey: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    },
    { inventory: { onControl() {} } },
  )
  const connectorSockets: Socket[] = [],
    browserSockets: Socket[] = []
  const factory =
    (sockets: Socket[]) =>
    ({ protocol }: { protocol: string }) => {
      const socket = new Socket(sockets.length === 0 ? 'wrong' : protocol)
      sockets.push(socket)
      return socket
    }
  const connector = new AuthenticatedConnectorSignallingClient(
    {
      url: 'wss://farm.example/api/signalling/connector',
      origin: 'https://farm.example',
      audience: 'farm-test',
      farmId: randomUUID(),
      agentId: randomUUID(),
      jti: randomUUID(),
      token: 'test-token',
      identity: new ConnectorIdentity(
        generateKeyPairSync('ed25519').privateKey,
      ),
    },
    { inventory: { onControl() {} }, socketFactory: factory(connectorSockets) },
  )
  const starts = [browser.start(factory(browserSockets)), connector.start()]
  for (const start of starts) void start.catch(() => {})
  try {
    await tick()
    for (const sockets of [browserSockets, connectorSockets]) {
      assert.deepEqual(sockets[0]!.sent, [])
      sockets[0]!.handlers!.open()
    }
    await tick()
    for (const sockets of [browserSockets, connectorSockets]) {
      assert.equal(sockets.length, 2)
      assert.deepEqual(sockets[0]!.sent, [])
      assert.deepEqual(sockets[1]!.sent, [])
      sockets[1]!.handlers!.open()
    }
    await tick()
    assert.equal(JSON.parse(browserSockets[1]!.sent[0]!).t, 'browser.begin')
    assert.equal(JSON.parse(connectorSockets[1]!.sent[0]!).t, 'connector.begin')
    for (const sockets of [browserSockets, connectorSockets]) {
      sockets[1]!.handlers!.message(
        '{"v":1,"t":"rtc.inventory-unavailable","reason":"unavailable"}',
      )
    }
    await tick()
    assert.equal(browserSockets.length, 2)
    assert.equal(connectorSockets.length, 2)
  } finally {
    browser.close()
    await connector.dispose(1000)
    await Promise.allSettled(starts)
  }
})

test('native Connector offers one exact token and compatibility header; pause remains legacy', async () => {
  const before = {
    buffer: process.env.WS_NO_BUFFER_UTIL,
    utf8: process.env.WS_NO_UTF_8_VALIDATE,
  }
  process.env.WS_NO_BUFFER_UTIL = '1'
  process.env.WS_NO_UTF_8_VALIDATE = '1'
  const created: Array<{ protocol: string; headers?: Record<string, string> }> =
    []
  class Native extends EventEmitter {
    readyState = 0
    bufferedAmount = 0
    readonly protocol: string
    constructor(
      _url: URL,
      protocol: string,
      options: { headers?: Record<string, string> },
    ) {
      super()
      this.protocol = protocol
      created.push({
        protocol,
        ...(options.headers ? { headers: options.headers } : {}),
      })
    }
    send(_wire: string, done: (error?: Error) => void) {
      done()
    }
    terminate() {
      this.emit('close')
    }
  }
  try {
    const load = async () => ({ WebSocket: Native })
    const ports = [
      await connectorSocket(
        'wss://farm.example/api/signalling/connector',
        load,
        false,
        expanded,
      ),
      await connectorSocket(
        'wss://farm.example/api/signalling/connector',
        load,
      ),
      await pauseConnectorSocket(
        'wss://farm.example/api/signalling/pause-connector',
        load,
      ),
    ]
    assert.deepEqual(created, [
      { protocol: expanded, headers: { [header]: '1' } },
      { protocol: 'open3dfarm.signalling.v1' },
      { protocol: 'open3dfarm.pause-signalling.v1' },
    ])
    for (const port of ports) {
      port.close()
      await port.waitClosed!()
    }
  } finally {
    if (before.buffer === undefined) delete process.env.WS_NO_BUFFER_UTIL
    else process.env.WS_NO_BUFFER_UTIL = before.buffer
    if (before.utf8 === undefined) delete process.env.WS_NO_UTF_8_VALIDATE
    else process.env.WS_NO_UTF_8_VALIDATE = before.utf8
  }
})

test('fresh browser proof uses only the legacy attempt challenge; stale callbacks are inert', async () => {
  const keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const publicKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }
  const scope = {
    farmId: randomUUID(),
    agentId: randomUUID(),
    keyId: randomUUID(),
    accountId: 'test',
    origin: 'https://farm.example',
    audience: 'farm-test',
    privateKey: keys.privateKey,
    publicKey,
  }
  const client = new AuthenticatedBrowserSignallingClient(scope, {
    inventory: { onControl() {} },
  })
  const sockets: Socket[] = []
  const pending = client.start(({ protocol }) => {
    const socket = new Socket(protocol)
    sockets.push(socket)
    return socket
  })
  void pending.catch(() => {})
  try {
    await tick()
    const stale = sockets[0]!.handlers!
    const now = Date.now()
    const challenge = {
      v: 1 as const,
      purpose: 'signalling-admission' as const,
      transport_id: randomUUID(),
      farm_id: scope.farmId,
      agent_id: scope.agentId,
      key_id: scope.keyId,
      account_id: scope.accountId,
      thumbprint: (await validateBrowserDevicePublicKey(publicKey)).thumbprint,
      origin: scope.origin,
      audience: scope.audience,
      nonce: randomBytes(32).toString('base64url'),
      issued_at: now - 1,
      expires_at: now + 5000,
    }
    stale.error()
    await tick()
    sockets[1]!.handlers!.open()
    await tick()
    stale.open()
    stale.error()
    stale.close()
    stale.message(JSON.stringify({ v: 1, t: 'browser.challenge', challenge }))
    const fresh = {
      ...challenge,
      transport_id: randomUUID(),
      nonce: randomBytes(32).toString('base64url'),
    }
    sockets[1]!.handlers!.message(
      JSON.stringify({ v: 1, t: 'browser.challenge', challenge: fresh }),
    )
    for (let count = 0; count < 100 && sockets[1]!.sent.length < 2; count++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(sockets.length, 2)
    assert.deepEqual(sockets[0]!.sent, [])
    assert.equal(sockets[1]!.sent.length, 2)
    const proof = JSON.parse(sockets[1]!.sent[1]!)
    assert.equal(proof.t, 'browser.proof')
    assert.equal(
      await verifyBrowserTransportProof(fresh, publicKey, proof.signature),
      true,
    )
    assert.equal(
      await verifyBrowserTransportProof(challenge, publicKey, proof.signature),
      false,
    )
    sockets[1]!.handlers!.error()
    await tick()
    assert.equal(sockets.length, 2)
  } finally {
    client.close()
    await Promise.allSettled([pending])
  }
})

test('late factory is disposed after cancellation without starting another attempt', async () => {
  let release: (socket: SocketPort) => void = () => {}
  const pending = new Promise<SocketPort>((resolve) => {
    release = resolve
  })
  let calls = 0
  const channel = new SignallingClientChannel({
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {
      assert.fail('cancelled')
    },
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return pending
  })
  await tick()
  channel.close()
  const socket = new Socket(expanded)
  release(socket)
  await channel.dispose(1000)
  assert.equal(calls, 1)
  assert.equal(socket.closed, 1)
})

test('ordinary legacy client opens one connection without extension parsing', async () => {
  let calls = 0,
    opened = 0
  const socket = new Socket(LEGACY_SIGNALLING_PROTOCOL)
  const channel = new SignallingClientChannel({
    onOpen() {
      opened++
    },
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(({ protocol }) => {
    calls++
    assert.equal(protocol, 'open3dfarm.signalling.v1')
    return socket
  })
  await tick()
  socket.handlers!.open()
  await tick()
  assert.equal(opened, 1)
  socket.handlers!.message(
    JSON.stringify({
      v: 1,
      t: 'rtc.inventory-support',
      transport_id: randomUUID(),
    }),
  )
  await tick()
  assert.equal(channel.snapshot().reason, 'invalid-server-frame')
  assert.equal(calls, 1)
  await channel.dispose(1000)
})

for (const control of ['premature', 'mismatch', 'malformed', 'oversized']) {
  test(`opted-in channel fails closed on ${control} control without retry`, async () => {
    const id = randomUUID()
    let calls = 0
    const socket = new Socket(expanded)
    const channel = new SignallingClientChannel({
      inventory: {
        adapter: {
          onControl() {
            assert.fail('untrusted control')
          },
        },
        transportId: () => id,
      },
      onOpen() {},
      onFrame: async () => {},
      onTerminal() {},
    })
    channel.connect(() => {
      calls++
      return socket
    })
    await tick()
    socket.handlers!.open()
    await tick()
    socket.handlers!.message(
      control === 'oversized'
        ? 'x'.repeat(100000)
        : JSON.stringify({
            v: 1,
            t:
              control === 'mismatch'
                ? 'rtc.inventory-support'
                : 'rtc.inventory-unavailable',
            transport_id: control === 'mismatch' ? randomUUID() : id,
            ...(control === 'mismatch'
              ? {}
              : {
                  reason: control === 'malformed' ? 'invented' : 'unavailable',
                }),
          }),
    )
    await tick()
    assert.equal(channel.snapshot().state, 'readonly')
    assert.equal(calls, 1)
    await channel.dispose(1000)
  })
}

test('command-capable Connector never opts in or reconnects on failure', async () => {
  const protocols: string[] = [],
    socket = new Socket(LEGACY_SIGNALLING_PROTOCOL)
  const client = new AuthenticatedConnectorSignallingClient(
    {
      url: 'wss://farm.example/api/signalling/connector',
      origin: 'https://farm.example',
      audience: 'farm-test',
      farmId: randomUUID(),
      agentId: randomUUID(),
      jti: randomUUID(),
      token: 'test-token',
      identity: new ConnectorIdentity(
        generateKeyPairSync('ed25519').privateKey,
      ),
    },
    {
      inventory: {
        onControl() {
          assert.fail('command extension')
        },
      },
      onApiCommand() {},
      socketFactory: ({ protocol }) => {
        protocols.push(protocol)
        return socket
      },
    },
  )
  const start = client.start()
  void start.catch(() => {})
  await tick()
  socket.handlers!.error()
  await tick()
  assert.deepEqual(protocols, ['open3dfarm.signalling.v1'])
  assert.deepEqual(socket.sent, [])
  await client.dispose(1000)
  await Promise.allSettled([start])
})

test('browser native API offers only one token and no arbitrary headers', async () => {
  const locationBefore = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const socketBefore = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
  const native: Native[] = [],
    offered: string[] = []
  class Native extends EventTarget {
    static OPEN = 1
    readyState = 1
    bufferedAmount = 0
    protocol: string
    constructor(_url: URL, protocol: string, ...extra: unknown[]) {
      super()
      assert.deepEqual(extra, [])
      this.protocol = protocol
      offered.push(protocol)
      native.push(this)
    }
    send() {}
    close() {
      this.dispatchEvent(new Event('close'))
    }
  }
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: {
      protocol: 'https:',
      href: 'https://farm.example/',
      host: 'farm.example',
    },
  })
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: Native,
  })
  try {
    for (const protocol of [expanded, LEGACY_SIGNALLING_PROTOCOL]) {
      const socket = browserSocket('/api/signalling/browser', protocol)
      let opens = 0,
        errors = 0
      const unbind = socket.bind({
        open() {
          opens++
        },
        error() {
          errors++
        },
        close() {},
        message() {},
      })
      native.at(-1)!.protocol = 'wrong'
      native.at(-1)!.dispatchEvent(new Event('open'))
      assert.equal(opens, 0)
      assert.equal(errors, 1)
      native.at(-1)!.protocol = protocol
      native.at(-1)!.dispatchEvent(new Event('open'))
      assert.equal(opens, 1)
      assert.equal(socket.selectedProtocol!(), protocol)
      unbind()
      socket.close()
      await socket.waitClosed!()
    }
    assert.deepEqual(offered, [expanded, 'open3dfarm.signalling.v1'])
  } finally {
    if (locationBefore)
      Object.defineProperty(globalThis, 'location', locationBefore)
    else Reflect.deleteProperty(globalThis, 'location')
    if (socketBefore)
      Object.defineProperty(globalThis, 'WebSocket', socketBefore)
    else Reflect.deleteProperty(globalThis, 'WebSocket')
  }
})

test('frames before protocol validation fail closed without fallback', async () => {
  let calls = 0
  const socket = new Socket(expanded)
  const channel = new SignallingClientChannel({
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {
      assert.fail('not validated')
    },
    onFrame: async () => {
      assert.fail('not validated')
    },
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return socket
  })
  await tick()
  socket.handlers!.message('{"v":1,"t":"unknown"}')
  await tick()
  assert.equal(channel.snapshot().reason, 'unexpected-server-frame')
  assert.equal(calls, 1)
  assert.deepEqual(socket.sent, [])
  await channel.dispose(1000)
})

for (const selected of ['', expanded, 'unknown']) {
  test(`second attempt rejects selected protocol ${JSON.stringify(selected)} before begin`, async () => {
    const sockets: Socket[] = []
    const channel = new SignallingClientChannel({
      inventory: { adapter: { onControl() {} }, transportId: () => undefined },
      onOpen() {
        assert.fail('invalid protocol')
      },
      onFrame: async () => {},
      onTerminal() {},
    })
    channel.connect(({ protocol }) => {
      const socket = new Socket(sockets.length === 0 ? protocol : selected)
      sockets.push(socket)
      return socket
    })
    await tick()
    sockets[0]!.handlers!.error()
    await tick()
    sockets[1]!.handlers!.open()
    await tick()
    assert.equal(channel.snapshot().reason, 'socket-protocol')
    assert.equal(sockets.length, 2)
    assert.deepEqual(
      sockets.flatMap((socket) => socket.sent),
      [],
    )
    await channel.dispose(1000)
  })
}

test('Connector legacy fallback signs only the fresh inbox nonce and never reconnects after authentication', async () => {
  const identity = new ConnectorIdentity(
    generateKeyPairSync('ed25519').privateKey,
  )
  const scope = {
    url: 'wss://farm.example/api/signalling/connector',
    origin: 'https://farm.example',
    audience: 'farm-test',
    farmId: randomUUID(),
    agentId: randomUUID(),
    jti: randomUUID(),
    token: 'test-token',
    identity,
  }
  const sockets: Socket[] = []
  const client = new AuthenticatedConnectorSignallingClient(scope, {
    inventory: { onControl() {} },
    socketFactory: ({ protocol }) => {
      const socket = new Socket(protocol)
      sockets.push(socket)
      return socket
    },
  })
  const start = client.start()
  void start.catch(() => {})
  try {
    await tick()
    const stale = sockets[0]!.handlers!
    stale.error()
    await tick()
    sockets[1]!.handlers!.open()
    await tick()
    const jwk = createPublicKey({
      key: Buffer.from(identity.publicKeySpki, 'base64url'),
      format: 'der',
      type: 'spki',
    }).export({ format: 'jwk' })
    const now = Date.now()
    const challenge = {
      v: 1 as const,
      purpose: 'signalling' as const,
      agent_id: scope.agentId,
      farm_id: scope.farmId,
      jti: scope.jti,
      connection_id: randomUUID(),
      public_key_spki: identity.publicKeySpki,
      fingerprint: identity.fingerprint,
      thumbprint: createHash('sha256')
        .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }))
        .digest('base64url'),
      token_hash: createHash('sha256').update(scope.token).digest('base64url'),
      origin: scope.origin,
      audience: scope.audience,
      generation: 7,
      issued_at: now - 1,
      expires_at: now + 5000,
      nonce: randomBytes(32).toString('base64url'),
    }
    const fresh = {
      ...challenge,
      connection_id: randomUUID(),
      nonce: randomBytes(32).toString('base64url'),
    }
    stale.message(
      JSON.stringify({ v: 1, t: 'connector.inbox-challenge', challenge }),
    )
    sockets[1]!.handlers!.message(
      JSON.stringify({
        v: 1,
        t: 'connector.inbox-challenge',
        challenge: fresh,
      }),
    )
    await tick()
    assert.deepEqual(sockets[0]!.sent, [])
    assert.equal(sockets[1]!.sent.length, 2)
    const proof = JSON.parse(sockets[1]!.sent[1]!)
    assert.equal(proof.t, 'connector.inbox-proof')
    const publicKey = createPublicKey({
      key: Buffer.from(identity.publicKeySpki, 'base64url'),
      format: 'der',
      type: 'spki',
    })
    assert.equal(
      verify(
        null,
        credentialProofPayload(fresh),
        publicKey,
        Buffer.from(proof.signature, 'base64url'),
      ),
      true,
    )
    assert.equal(
      verify(
        null,
        credentialProofPayload(challenge),
        publicKey,
        Buffer.from(proof.signature, 'base64url'),
      ),
      false,
    )
    sockets[1]!.handlers!.error()
    await tick()
    assert.equal(sockets.length, 2)
  } finally {
    await client.dispose(1000)
    await Promise.allSettled([start])
  }
})

test('fallback refuses a reused socket object and cannot begin authentication', async () => {
  const socket = new Socket(expanded)
  let calls = 0
  const channel = new SignallingClientChannel({
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {
      assert.fail('reused socket')
    },
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return socket
  })
  await tick()
  socket.handlers!.error()
  await tick()
  assert.equal(calls, 2)
  assert.equal(channel.snapshot().reason, 'socket-start')
  assert.deepEqual(socket.sent, [])
  await channel.dispose(1000)
})

test('missing close observation prevents fallback rather than opening a duplicate', async () => {
  const socket = new Socket(expanded)
  let calls = 0
  const { waitClosed: _waitClosed, ...withoutObservation } = {
    selectedProtocol: () => socket.protocol,
    isOpen: () => socket.isOpen(),
    bufferedBytes: () => 0,
    send: socket.send.bind(socket),
    bind: socket.bind.bind(socket),
    close: socket.close.bind(socket),
    waitClosed: socket.waitClosed.bind(socket),
  }
  const channel = new SignallingClientChannel({
    inventory: { adapter: { onControl() {} }, transportId: () => undefined },
    onOpen() {
      assert.fail('not opened')
    },
    onFrame: async () => {},
    onTerminal() {},
  })
  channel.connect(() => {
    calls++
    return withoutObservation
  })
  await tick()
  socket.handlers!.error()
  await tick()
  assert.equal(calls, 1)
  assert.equal(socket.closed, 1)
  assert.equal(channel.snapshot().reason, 'fallback-disposal')
  await assert.rejects(
    channel.dispose(1000),
    /Socket close observation unavailable/,
  )
})
