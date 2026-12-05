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
  expandedInventoryMutualSupport,
} from '../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import {
  PAUSE_SIGNALLING_SUBPROTOCOL,
  SIGNALLING_SUBPROTOCOL,
  inspectSignallingUpgrade,
  installSignallingWebSocketBounds,
} from '../../apps/farm/server/services/signalling-websocket-boundary.ts'
import {
  fixture,
  flush,
  type TestPeer,
} from '../helpers/signalling-runtime-fixture.ts'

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
      ? [
          'Origin',
          origin,
          'Cookie',
          '__Host-open3dfarmmanager-session=synthetic',
        ]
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
    const pause = input(
      role,
      PAUSE_SIGNALLING_SUBPROTOCOL,
      [],
      '/api/signalling/pause-' + role,
    )
    assert.equal(
      inspectSignallingUpgrade(pause, role, origin, 'pause').protocol,
      PAUSE_SIGNALLING_SUBPROTOCOL,
    )
    for (const offered of [
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      SIGNALLING_SUBPROTOCOL,
    ])
      assert.throws(() =>
        inspectSignallingUpgrade(
          input(role, offered, [], '/api/signalling/pause-' + role),
          role,
          origin,
          'pause',
        ),
      )
    for (const offered of [
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      SIGNALLING_SUBPROTOCOL,
    ])
      assert.throws(() =>
        inspectSignallingUpgrade(
          input(role, offered, [], '/api/signalling/config-' + role),
          role,
          origin,
          'configuration',
        ),
      )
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
    ] as const) {
      const echoed = await upgrade(path, offered, address.port)
      assert.equal(echoed, expected)
    }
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
    ] as const) {
      assert.equal(await upgrade(path, offered, address.port), 403)
    }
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

async function session(
  f: Awaited<ReturnType<typeof fixture>>,
  options: {
    browser: string
    connector: string
    header?: string | null
  },
) {
  const machine = await f.inbox(
    'read-only',
    options.connector,
    options.header === undefined || options.header === null
      ? []
      : [EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER, options.header],
  )
  const browser = await f.browserContext('read-only', options.browser)
  await f.attach(machine)
  const ready = browser.wires.at(-1)
  assert.ok(ready?.t === 'rtc.ready')
  await f.send(machine, {
    v: 1,
    t: 'rtc.offer',
    transport_id: ready.transport_id,
    seq: 0,
    p: { sdp: sdp('AB') },
  })
  await f.send(browser, {
    v: 1,
    t: 'rtc.answer',
    transport_id: ready.transport_id,
    seq: 0,
    p: { sdp: sdp('CD') },
  })
  const binding = await f.waitFor(browser, 'rtc.binding')
  assert.ok(binding?.t === 'rtc.binding')
  assert.equal(binding.binding.commands_enabled, false)
  await f.waitFor(machine, 'rtc.binding')
  await flush()
  return { machine, browser, transportId: ready.transport_id }
}

async function settle(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(condition())
}

async function sendRaw(
  f: Awaited<ReturnType<typeof fixture>>,
  peer: TestPeer,
  wire: string,
): Promise<void> {
  const raw = Buffer.from(wire)
  peer.native.emit('message', raw, false)
  f.runtime.message(peer, { rawData: raw })
  await flush()
  await flush()
}

test('a socket whose actual selection differs from its offer is terminated', async () => {
  for (const [offered, selected] of [
    [EXPANDED_INVENTORY_SIGNALLING_PROTOCOL, SIGNALLING_SUBPROTOCOL],
    [SIGNALLING_SUBPROTOCOL, EXPANDED_INVENTORY_SIGNALLING_PROTOCOL],
    [EXPANDED_INVENTORY_SIGNALLING_PROTOCOL, ''],
  ] as const) {
    const f = await fixture()
    try {
      const peer = f.peer('connector', [], 'read-only', offered, selected)
      assert.equal(
        await f.runtime.upgrade(peer.request, 'connector', 'read-only'),
        undefined,
      )
      f.runtime.open(peer)
      assert.equal(peer.raw.socket.destroyed, true)
      assert.equal(peer.wires.length + peer.extensionWires.length, 0)
    } finally {
      f.close()
    }
  }
})

test('mutual opt-in emits exactly one support control per peer after the v2 binding', async () => {
  const f = await fixture()
  try {
    const { machine, browser, transportId } = await session(f, {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    })
    const expected = {
      v: 1,
      t: 'rtc.inventory-support',
      transport_id: transportId,
    }
    assert.deepEqual(browser.extensionWires, [expected])
    assert.deepEqual(machine.extensionWires, [expected])
    // Support grants no role, channel or row, and the base session stays valid.
    assert.equal(browser.raw.socket.destroyed, false)
    assert.equal(machine.raw.socket.destroyed, false)
    assert.equal(
      browser.wires.some((wire) => wire.t === 'rtc.binding'),
      true,
    )
  } finally {
    f.close()
  }
})

test('no support control without both opt-in selections and the exact header value', async () => {
  for (const options of [
    {
      browser: SIGNALLING_SUBPROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    },
    {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: SIGNALLING_SUBPROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    },
    {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: '0',
    },
    {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: null,
    },
    {
      browser: SIGNALLING_SUBPROTOCOL,
      connector: SIGNALLING_SUBPROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    },
  ]) {
    const f = await fixture()
    try {
      const { machine, browser } = await session(f, options)
      assert.deepEqual(browser.extensionWires, [])
      assert.deepEqual(machine.extensionWires, [])
      // The ordinary read-only session remains complete and valid.
      assert.equal(browser.raw.socket.destroyed, false)
      assert.equal(
        browser.wires.some((wire) => wire.t === 'rtc.binding'),
        true,
      )
    } finally {
      f.close()
    }
  }
})

test('a recognized carrier on a negotiated transport is refused without a grant', async () => {
  const f = await fixture()
  try {
    const { machine, browser, transportId } = await session(f, {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    })
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: transportId,
      }),
    )
    await settle(() => browser.extensionWires.length === 2)
    assert.deepEqual(browser.extensionWires.at(-1), {
      v: 1,
      t: 'rtc.inventory-unavailable',
      transport_id: transportId,
      reason: 'unavailable',
    })
    // A duplicate carrier grants nothing and adds no bytes.
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: transportId,
      }),
    )
    await flush()
    assert.equal(browser.extensionWires.length, 2)
    // The base session is preserved for a recognized expanded refusal.
    assert.equal(browser.raw.socket.destroyed, false)
    assert.equal(machine.raw.socket.destroyed, false)
    await sendRaw(
      f,
      machine,
      JSON.stringify({
        v: 1,
        t: 'connector.inventory-service-proof',
        transport_id: transportId,
        wire: 'c'.repeat(2048),
      }),
    )
    await settle(() => machine.extensionWires.length === 2)
    assert.equal(machine.extensionWires.at(-1)?.t, 'rtc.inventory-unavailable')
    assert.equal(machine.raw.socket.destroyed, false)
    // A role cannot be smuggled through the carrier.
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: transportId,
        role: 'owner',
      }),
    )
    assert.equal(browser.raw.socket.destroyed, true)
  } finally {
    f.close()
  }
})

test('wrong transport and out-of-state carriers grant nothing and emit no bytes', async () => {
  const f = await fixture()
  try {
    const { machine, browser, transportId } = await session(f, {
      browser: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      connector: EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    })
    for (const control of [
      { v: 1, t: 'browser.inventory-request', transport_id: otherId },
      { v: 1, t: 'browser.inventory-request', transport_id: transportId },
    ]) {
      await sendRaw(f, browser, JSON.stringify(control))
      assert.equal(browser.raw.socket.destroyed, false)
    }
    // Wrong transport id first: refused silently, then the in-state carrier is
    // latched closed as well, so no unavailable control is ever sent.
    assert.deepEqual(browser.extensionWires.slice(1), [])
    // A machine cannot act as a browser and a browser cannot prove a service.
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'connector.inventory-service-proof',
        transport_id: transportId,
        wire: 'c'.repeat(64),
      }),
    )
    assert.equal(browser.raw.socket.destroyed, false)
    assert.deepEqual(machine.extensionWires.slice(1), [])
  } finally {
    f.close()
  }
})

test('a carrier before mutual support is refused without closing the base session', async () => {
  const f = await fixture()
  try {
    const machine = await f.inbox(
      'read-only',
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
      [
        EXPANDED_INVENTORY_SERVICE_SUPPORT_HEADER,
        EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
      ],
    )
    const browser = await f.browserContext(
      'read-only',
      EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
    )
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: randomUUID(),
      }),
    )
    assert.deepEqual(browser.extensionWires, [])
    assert.equal(browser.raw.socket.destroyed, false)
    // The ordinary session still completes to a binding.
    await f.attach(machine)
    const ready = browser.wires.at(-1)
    assert.ok(ready?.t === 'rtc.ready')
    await f.send(machine, {
      v: 1,
      t: 'rtc.offer',
      transport_id: ready.transport_id,
      seq: 0,
      p: { sdp: sdp('AB') },
    })
    await f.send(browser, {
      v: 1,
      t: 'rtc.answer',
      transport_id: ready.transport_id,
      seq: 0,
      p: { sdp: sdp('CD') },
    })
    await f.waitFor(browser, 'rtc.binding')
    await flush()
    // Mutual support is still established on the admitted v2 transport; the
    // out-of-state carrier produced no bytes and did not break the session.
    assert.deepEqual(browser.extensionWires, [
      {
        v: 1,
        t: 'rtc.inventory-support',
        transport_id: ready.transport_id,
      },
    ])
    // The connection latched expanded state closed, so a later in-state carrier
    // grants nothing and adds no unavailable control.
    await sendRaw(
      f,
      browser,
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: ready.transport_id,
      }),
    )
    assert.equal(browser.extensionWires.length, 1)
    assert.equal(browser.raw.socket.destroyed, false)
    assert.equal(machine.raw.socket.destroyed, false)
  } finally {
    f.close()
  }
})

test('a legacy connection never sees an extension frame and stays fail-closed', async () => {
  const f = await fixture()
  try {
    const { machine, browser, transportId } = await session(f, {
      browser: SIGNALLING_SUBPROTOCOL,
      connector: SIGNALLING_SUBPROTOCOL,
      header: EXPANDED_INVENTORY_SERVICE_SUPPORT_VALUE,
    })
    assert.deepEqual(browser.extensionWires, [])
    assert.deepEqual(machine.extensionWires, [])
    for (const wire of [
      JSON.stringify({
        v: 1,
        t: 'browser.inventory-request',
        transport_id: transportId,
      }),
      JSON.stringify({
        v: 1,
        t: 'connector.inventory-service-proof',
        transport_id: transportId,
        wire: 'c'.repeat(64),
      }),
      JSON.stringify({
        v: 1,
        t: 'rtc.inventory-support',
        transport_id: transportId,
      }),
    ]) {
      const peer = wire.includes('browser.inventory-request')
        ? browser
        : machine
      await sendRaw(f, peer, wire)
      assert.equal(peer.raw.socket.destroyed, true)
      assert.deepEqual(peer.extensionWires, [])
    }
  } finally {
    f.close()
  }
})
