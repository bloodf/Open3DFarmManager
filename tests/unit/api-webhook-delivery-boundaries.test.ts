import { createHmac } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request, type RequestOptions } from 'node:https'
import { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  sendWebhook,
  type WebhookDelivery,
} from '../../apps/farm/server/services/webhook-delivery.ts'
import { deliverNextWebhook } from '../../apps/farm/server/services/webhook-worker.ts'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
vi.mock('node:https', () => ({ request: vi.fn() }))

const delivery: WebhookDelivery = {
  subscriptionId: '11111111-1111-4111-8111-111111111111',
  eventId: '22222222-2222-4222-8222-222222222222',
  url: 'https://hooks.example.invalid:8443/receive/farm?tenant=a',
  sandbox: false,
  secret: 'fixture-signing-secret',
  body: '{"data":{"message":"Olá"}}',
  attempts: 1,
}

function answer(...addresses: string[]) {
  vi.mocked(lookup).mockResolvedValue(
    addresses.map((address) => ({ address, family: 4 })) as never,
  )
}

/**
 * Node's real HTTP client and response parser over an in-memory stream. No
 * socket is opened. `reply` null closes the connection without an answer and
 * undefined leaves the receiver silent.
 */
function receiver(reply?: string | null) {
  const wire: Buffer[] = []
  let answered = false
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      wire.push(chunk)
      done()
      if (answered || reply === undefined) return
      answered = true
      setImmediate(() => socket.push(reply))
    },
  })
  vi.mocked(request).mockImplementation(((
    options: RequestOptions,
    onResponse: Parameters<typeof httpRequest>[1],
  ) =>
    httpRequest(
      {
        createConnection: () => socket,
        method: options.method,
        path: options.path,
        headers: options.headers,
        signal: options.signal,
      },
      onResponse,
    )) as never)
  return () => Buffer.concat(wire).toString()
}

function settled<T>(result: Promise<T>) {
  return Promise.race([
    result,
    new Promise<'unsettled'>((resolve) =>
      setTimeout(() => resolve('unsettled'), 1000),
    ),
  ])
}

const upgrade =
  'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n'

describe('webhook delivery boundaries', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    answer('8.8.8.8')
  })
  afterEach(() => vi.restoreAllMocks())

  it('pins the vetted address while signing for and authenticating the subscribed host', async () => {
    const wire = receiver('HTTP/1.1 204 No Content\r\n\r\n')

    await expect(sendWebhook(delivery)).resolves.toBe(true)

    expect(lookup).toHaveBeenCalledOnce()
    expect(lookup).toHaveBeenCalledWith('hooks.example.invalid', { all: true })
    const options = vi.mocked(request).mock.calls[0]![0] as RequestOptions
    expect(options).toMatchObject({
      hostname: '8.8.8.8',
      port: '8443',
      servername: 'hooks.example.invalid',
      agent: false,
      rejectUnauthorized: true,
    })
    const certificate = (subjectaltname: string) =>
      ({ subject: {}, subjectaltname }) as never
    expect(
      options.checkServerIdentity!(
        '8.8.8.8',
        certificate('DNS:hooks.example.invalid'),
      ),
    ).toBeUndefined()
    expect(
      options.checkServerIdentity!(
        '8.8.8.8',
        certificate('IP Address:8.8.8.8'),
      ),
    ).toBeInstanceOf(Error)

    const [head, body] = wire().split('\r\n\r\n')
    const lines = head!.split('\r\n')
    expect(lines[0]).toBe('POST /receive/farm?tenant=a HTTP/1.1')
    expect(lines).toContain('host: hooks.example.invalid:8443')
    expect(lines).toContain(`OpenFarm-Event-Id: ${delivery.eventId}`)
    expect(body).toBe(delivery.body)
    const timestamp = /^OpenFarm-Timestamp: (\d+)$/m.exec(head!)![1]
    expect(lines).toContain(
      'OpenFarm-Signature: v1=' +
        createHmac('sha256', delivery.secret)
          .update(`${timestamp}.${delivery.body}`)
          .digest('hex'),
    )
    expect(head).not.toContain(delivery.secret)
  })

  it('opens no connection for a refused URL or a name that now answers privately', async () => {
    await expect(
      sendWebhook({ ...delivery, url: 'http://8.8.8.8/receive' }),
    ).resolves.toBe(false)
    answer('8.8.8.8', '169.254.169.254')
    for (const sandbox of [false, true])
      await expect(sendWebhook({ ...delivery, sandbox })).resolves.toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    [
      'an accepted status',
      'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n',
      true,
    ],
    [
      'a redirect',
      'HTTP/1.1 307 Temporary Redirect\r\nLocation: https://127.0.0.1/\r\n\r\n',
      false,
    ],
    ['a server error', 'HTTP/1.1 503 Unavailable\r\n\r\n', false],
    [
      'a bare protocol switch',
      'HTTP/1.1 101 Switching Protocols\r\n\r\n',
      false,
    ],
    ['an upgrade', upgrade, false],
    ['a malformed reply', 'not http\r\n\r\n', false],
    ['a close without a reply', null, false],
  ])('settles %s after exactly one request', async (_, reply, delivered) => {
    receiver(reply)

    await expect(settled(sendWebhook(delivery))).resolves.toBe(delivered)

    expect(request).toHaveBeenCalledOnce()
  })

  it('gives up on a silent receiver at the five second deadline', async () => {
    const deadline = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal)
    const wire = receiver()

    const result = settled(sendWebhook(delivery))
    await vi.waitFor(() => expect(wire()).toContain(delivery.body))
    deadline.abort()

    await expect(result).resolves.toBe(false)
    expect(timeout).toHaveBeenCalledWith(5000)
    expect(request).toHaveBeenCalledOnce()
  })

  it('releases the queue claim as retryable when the receiver upgrades', async () => {
    receiver(upgrade)
    const finish = vi.fn(async () => {})

    await expect(
      settled(
        deliverNextWebhook({
          claim: async () => delivery,
          eligible: async () => true,
          finish,
        }),
      ),
    ).resolves.toBe(true)

    expect(finish).toHaveBeenCalledExactlyOnceWith(delivery, 'pending')
  })
})
