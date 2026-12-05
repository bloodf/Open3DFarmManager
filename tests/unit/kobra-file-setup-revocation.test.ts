// SPDX-License-Identifier: AGPL-3.0-or-later
// All HTTP, TLS and MQTT transports are in-memory. No printer is contacted.
import { EventEmitter } from 'node:events'
import { createCipheriv, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as bindings from '../../packages/connector/src/control/printer-binding.ts'

const transport = vi.hoisted(() => ({ clients: [] as FakeMqtt[] }))
class FakeMqtt extends EventEmitter {
  connected = false
  subscribe = vi.fn(
    (
      _topic: string,
      callback: (error: Error | null, grants: { qos: number }[]) => void,
    ) => {
      this.subscribed = callback
    },
  )
  subscribed?: (error: Error | null, grants: { qos: number }[]) => void
  publish = vi.fn(
    (_topic: string, payload: string, callback?: (error?: Error) => void) => {
      const request = JSON.parse(payload)
      callback?.()
      if (request.type === 'status')
        this.emit(
          'message',
          'anycubic/anycubicCloud/v1/printer/public/20030/device/status/report',
          Buffer.from(
            JSON.stringify({ ...request, code: 200, data: { state: 'free' } }),
          ),
          { retain: false },
        )
      if (request.action === 'listLocal')
        queueMicrotask(() =>
          this.emit(
            'message',
            'anycubic/anycubicCloud/v1/printer/public/20030/device/file/report',
            Buffer.from(
              JSON.stringify({
                ...request,
                state: 'done',
                code: 200,
                data: { records: [] },
              }),
            ),
            { retain: false },
          ),
        )
    },
  )
  endAsync = vi.fn(async () => {
    this.connected = false
  })
  constructor(..._args: unknown[]) {
    super()
    transport.clients.push(this)
  }
  connect() {
    this.connected = true
  }
}
vi.mock('mqtt', () => ({ MqttClient: FakeMqtt }))
vi.mock('node:tls', () => ({ createSecureContext: vi.fn(() => ({})) }))
vi.mock('../../packages/connector/src/anycubic/tls-trust.ts', () => ({
  normalizeAnycubicPin: (pin: string) => pin,
  connectAnycubicTls: vi.fn(() => {
    throw new Error('Unexpected socket')
  }),
  anycubicTlsTrustError: () => undefined,
}))
const { listKobraXFiles } =
  await import('../../packages/connector/src/kobra-x/file-list.ts')
const token = 'a'.repeat(32)
const iv = 'b'.repeat(16)
const cipher = createCipheriv('aes-128-cbc', token.slice(16), iv)
const encrypted = Buffer.concat([
  cipher.update(
    JSON.stringify({
      username: 'reader',
      password: 'secret',
      modeId: '20030',
      deviceId: 'device',
    }),
  ),
  cipher.final(),
]).toString('base64')
let releaseInfo: () => void
let infoStarted: Promise<void>
let http: ReturnType<typeof vi.fn<typeof fetch>>
let allowed: boolean
let parent: AbortController
function start() {
  const binding = bindings.provisionKobraXPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'printer',
    },
    {
      printerKey: 'printer',
      host: '127.0.0.1',
      deviceId: 'device',
      modelId: '20030',
      clientCertFile: '/synthetic/client.json',
      pinSha256: 'a'.repeat(64),
    },
  )
  return listKobraXFiles({
    binding,
    signal: parent.signal,
    authorized: () => allowed,
    previews: false,
    readCertificate: () => ({
      ok: true,
      cert: {
        version: 1,
        format: 'pem',
        subject: 'CN=AnycubicSlicer',
        commonName: 'AnycubicSlicer',
        notBefore: 0,
        notAfter: Number.MAX_SAFE_INTEGER,
        notBeforeIso: '1970-01-01T00:00:00.000Z',
        notAfterIso: '2100-01-01T00:00:00.000Z',
        fingerprintSha256: 'b'.repeat(64),
        certificatePem: 'synthetic',
        keyPem: 'synthetic',
      },
    }),
  })
}
beforeEach(() => {
  allowed = true
  parent = new AbortController()
  transport.clients.length = 0
  let began: () => void
  infoStarted = new Promise<void>((resolve) => {
    began = resolve
  })
  const paused = new Promise<void>((resolve) => {
    releaseInfo = resolve
  })
  http = vi.fn<typeof fetch>(async (url) => {
    if (String(url).endsWith('/info')) {
      began()
      await paused
      return new Response(
        JSON.stringify({ ctrlType: 'lan', modelId: '20030', token }),
      )
    }
    return new Response(
      JSON.stringify({ code: 200, data: { token: iv, info: encrypted } }),
    )
  })
  vi.stubGlobal('fetch', http)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function mqtt() {
  releaseInfo()
  await vi.waitFor(() => expect(transport.clients).toHaveLength(1))
  return transport.clients[0]!
}
it.each(['capability', 'binding', 'abort'] as const)(
  'stops after paused info on %s revocation',
  async (kind) => {
    const pending = start()
    const rejected = expect(pending).rejects.toThrow()
    await infoStarted
    if (kind === 'capability') allowed = false
    if (kind === 'binding')
      vi.spyOn(bindings, 'readKobraXPrinterBinding').mockReturnValue(null)
    if (kind === 'abort') parent.abort()
    releaseInfo()
    await rejected
    expect(http).toHaveBeenCalledTimes(1)
    // No MQTT transport was acquired, so none may be closed.
    expect(transport.clients).toHaveLength(0)
  },
)
it('rechecks before subscription and closes exactly its acquired transport', async () => {
  const pending = start()
  const rejected = expect(pending).rejects.toThrow()
  const client = await mqtt()
  allowed = false
  client.emit('connect')
  await rejected
  expect(client.subscribe).not.toHaveBeenCalled()
  expect(client.publish).not.toHaveBeenCalled()
  expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
})
it('rechecks each bootstrap publish after the subscription acknowledgement', async () => {
  const pending = start()
  const rejected = expect(pending).rejects.toThrow()
  const client = await mqtt()
  client.emit('connect')
  allowed = false
  client.subscribed?.(null, [{ qos: 0 }])
  await rejected
  expect(client.publish).not.toHaveBeenCalled()
  expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
})
it.each(['abort', 'error'] as const)(
  'cleans up pending MQTT on %s',
  async (kind) => {
    const pending = start()
    const rejected = expect(pending).rejects.toThrow()
    const client = await mqtt()
    if (kind === 'abort') parent.abort()
    else client.emit('error', new Error('synthetic failure'))
    await rejected
    client.emit('connect')
    expect(client.subscribe).not.toHaveBeenCalled()
    expect(client.publish).not.toHaveBeenCalled()
    expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
  },
)
it('preserves authorized bootstrap and lists successfully with one cleanup', async () => {
  const pending = start()
  const client = await mqtt()
  client.emit('connect')
  client.subscribed?.(null, [{ qos: 0 }])
  await expect(pending).resolves.toEqual([])
  expect(http).toHaveBeenCalledTimes(2)
  expect(client.subscribe).toHaveBeenCalledTimes(1)
  expect(
    client.publish.mock.calls.map(([, payload]) => JSON.parse(payload).action),
  ).toEqual([
    'query',
    'query',
    'query',
    'query',
    'getInfo',
    'getInfo',
    'listLocal',
  ])
  expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
})

it('rechecks between individual bootstrap queries', async () => {
  const pending = start()
  const rejected = expect(pending).rejects.toThrow()
  const client = await mqtt()
  client.publish.mockImplementationOnce(() => {
    allowed = false
  })
  client.emit('connect')
  client.subscribed?.(null, [{ qos: 0 }])
  await rejected
  expect(client.publish).toHaveBeenCalledTimes(1)
  expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
})

it('settles setup when authority disappears before MQTT connect', async () => {
  const implementation = http.getMockImplementation()!
  http.mockImplementation(async (...args) => {
    const response = await implementation(...args)
    if (!String(args[0]).endsWith('/info')) allowed = false
    return response
  })
  const pending = start()
  const rejected = expect(pending).rejects.toThrow()
  releaseInfo()
  await rejected
  expect(transport.clients).toHaveLength(1)
  const client = transport.clients[0]!
  expect(client.subscribe).not.toHaveBeenCalled()
  expect(client.publish).not.toHaveBeenCalled()
  expect(client.endAsync).toHaveBeenCalledExactlyOnceWith(true)
})
