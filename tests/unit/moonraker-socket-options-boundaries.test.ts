// Boundaries of the Moonraker socket URL and option construction (issues #576
// and #668). Pure unit tests with a mocked ws constructor: no socket is opened,
// no printer is contacted and no network request leaves the process.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateMoonrakerInput } from '../../packages/connector/src/config/moonraker.ts'

const { sockets, wsImport, MockWebSocket } = vi.hoisted(() => {
  const sockets: { url: URL; options: Record<string, unknown> }[] = []
  const wsImport = { bufferUtil: '', utf8Validate: '' }
  class MockWebSocket {
    constructor(url: URL, options: Record<string, unknown>) {
      sockets.push({ url, options })
    }
    on() {
      return this
    }
    once() {
      return this
    }
    off() {
      return this
    }
    removeAllListeners() {
      return this
    }
    close() {}
    terminate() {}
    send() {}
    ping() {}
  }
  return { sockets, wsImport, MockWebSocket }
})

vi.mock('ws', () => {
  // Evaluated when the connector imports ws: the optional native addons must
  // already be disabled at that point.
  wsImport.bufferUtil = process.env.WS_NO_BUFFER_UTIL ?? ''
  wsImport.utf8Validate = process.env.WS_NO_UTF_8_VALIDATE ?? ''
  return { default: MockWebSocket }
})

type SocketModule =
  typeof import('../../packages/connector/src/moonraker/socket.ts')
type Extra = Parameters<SocketModule['createMoonrakerSocket']>[2]

let createMoonrakerSocket: SocketModule['createMoonrakerSocket']
let credentialsDir = ''

const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 1234,
  requestTimeoutMs: 2000,
  staleAfterMs: 3000,
  reconnectMinMs: 100,
  reconnectMaxMs: 5000,
}

beforeAll(async () => {
  // The connector sets both before it imports ws; clear them so the assertion
  // below proves the module sets them itself.
  delete process.env.WS_NO_BUFFER_UTIL
  delete process.env.WS_NO_UTF_8_VALIDATE
  ;({ createMoonrakerSocket } =
    await import('../../packages/connector/src/moonraker/socket.ts'))
  credentialsDir = mkdtempSync(join(tmpdir(), 'moonraker-socket-'))
})

afterAll(() => {
  if (credentialsDir) rmSync(credentialsDir, { recursive: true, force: true })
})

function lastSocket() {
  const socket = sockets.at(-1)
  if (!socket) throw new Error('no socket was constructed')
  return socket
}

describe('the Moonraker websocket endpoint', () => {
  it('targets the websocket path at the origin root', () => {
    createMoonrakerSocket('http://printer.local:7125', { ...limits })

    expect(lastSocket().url.toString()).toBe(
      'ws://printer.local:7125/websocket',
    )
  })

  it('keeps a secure origin secure', () => {
    createMoonrakerSocket('https://printer.local:7125', { ...limits })

    expect(lastSocket().url.toString()).toBe(
      'wss://printer.local:7125/websocket',
    )
  })

  it('never carries an origin path into the socket URL', () => {
    createMoonrakerSocket('http://printer.local:7125/base', { ...limits })

    expect(lastSocket().url.toString()).toBe(
      'ws://printer.local:7125/websocket',
    )
  })

  it('uses the authenticated URL when the session provides one', () => {
    createMoonrakerSocket(
      'http://printer.local:7125',
      { ...limits },
      { authenticatedUrl: 'ws://printer.local:7125/websocket?token=oneshot' },
    )

    expect(lastSocket().url.toString()).toBe(
      'ws://printer.local:7125/websocket?token=oneshot',
    )
  })

  it('keeps a secure authenticated endpoint secure', () => {
    // The session URL of an HTTPS Moonraker origin is wss:. It must stay a
    // secure socket: the one-shot token never travels in clear text.
    createMoonrakerSocket(
      'https://printer.local:7125',
      { ...limits },
      { authenticatedUrl: 'wss://printer.local:7125/websocket?token=oneshot' },
    )

    expect(lastSocket().url.protocol).toBe('wss:')
    expect(lastSocket().url.toString()).toBe(
      'wss://printer.local:7125/websocket?token=oneshot',
    )
  })

  it('does not upgrade an insecure authenticated endpoint', () => {
    createMoonrakerSocket(
      'http://printer.local:7125',
      { ...limits },
      { authenticatedUrl: 'ws://printer.local:7125/websocket?token=oneshot' },
    )

    expect(lastSocket().url.protocol).toBe('ws:')
  })

  it.each(['foo://printer.local:7125/websocket', 'file:///etc/passwd'])(
    'never rewrites %s into a websocket endpoint',
    (authenticatedUrl) => {
      createMoonrakerSocket(
        'http://printer.local:7125',
        { ...limits },
        {
          authenticatedUrl,
        },
      )

      expect(['ws:', 'wss:']).not.toContain(lastSocket().url.protocol)
    },
  )

  it('refuses a relative authenticated URL without opening a socket', () => {
    const before = sockets.length

    expect(() =>
      createMoonrakerSocket(
        'http://printer.local:7125',
        { ...limits },
        { authenticatedUrl: '/websocket?token=oneshot' },
      ),
    ).toThrow()
    expect(sockets.length).toBe(before)
  })

  it('refuses an unusable origin without opening a socket', () => {
    const before = sockets.length

    expect(() =>
      createMoonrakerSocket('not-an-origin', { ...limits }),
    ).toThrow()
    expect(sockets.length).toBe(before)
  })
})

describe('the socket options', () => {
  it('pins the payload, fragment, chunk and handshake bounds', () => {
    createMoonrakerSocket('http://printer.local:7125', { ...limits })

    expect(lastSocket().options).toMatchObject({
      maxPayload: 4096,
      maxFragments: 128,
      maxBufferedChunks: 128,
      handshakeTimeout: 1234,
      perMessageDeflate: false,
      followRedirects: false,
      skipUTF8Validation: false,
    })
  })

  it('does not let caller options widen the bounds or replace the credential header', () => {
    createMoonrakerSocket('http://printer.local:7125', { ...limits }, {
      allowSynchronousEvents: true,
      maxPayload: 1024 * 1024 * 1024,
      maxFragments: 1_000_000,
      maxBufferedChunks: 1_000_000,
      handshakeTimeout: 0,
      perMessageDeflate: true,
      followRedirects: true,
      skipUTF8Validation: true,
      headers: { 'X-Api-Key': 'injected' },
    } as unknown as Extra)

    const { options } = lastSocket()
    expect(options.maxPayload).toBe(4096)
    expect(options.maxFragments).toBe(128)
    expect(options.maxBufferedChunks).toBe(128)
    expect(options.handshakeTimeout).toBe(1234)
    expect(options.perMessageDeflate).toBe(false)
    expect(options.followRedirects).toBe(false)
    expect(options.skipUTF8Validation).toBe(false)
    expect(options.headers).toEqual({})
    expect(options.allowSynchronousEvents).toBe(true)
  })

  it('passes the synchronous event flag through to ws', () => {
    createMoonrakerSocket(
      'http://printer.local:7125',
      { ...limits },
      {
        allowSynchronousEvents: true,
      },
    )
    expect(lastSocket().options.allowSynchronousEvents).toBe(true)

    createMoonrakerSocket(
      'http://printer.local:7125',
      { ...limits },
      {
        allowSynchronousEvents: false,
      },
    )
    expect(lastSocket().options.allowSynchronousEvents).toBe(false)
  })
})

describe('credentials stay tied to the configured origin', () => {
  const origin = 'http://printer.local:7125'

  function credentialFile(name: string, value: Record<string, string>) {
    const file = join(credentialsDir, name)
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
    return file
  }

  function checked(name: string, value: Record<string, string>) {
    return validateMoonrakerInput({
      assignment: {
        printerKey: 'fixture',
        origin,
        apiKeyFile: credentialFile(name, value),
      },
      allowedOrigins: [origin],
      limits: { ...limits },
    })
  }

  it('sends no credential header when no private credential is configured', () => {
    createMoonrakerSocket(origin, { ...limits })

    expect(lastSocket().options.headers).toEqual({})
  })

  it('sends the configured API key for the configured origin', () => {
    const input = checked('api-key.json', { origin, apiKey: 'synthetic-key' })

    createMoonrakerSocket(origin, input.limits)

    expect(lastSocket().options.headers).toEqual({
      'X-Api-Key': 'synthetic-key',
    })
  })

  it('never puts a session credential in a header', () => {
    const input = checked('session.json', {
      origin,
      username: 'fixture',
      password: 'fixture-secret',
    })

    createMoonrakerSocket(origin, input.limits)

    expect(lastSocket().options.headers).toEqual({})
  })

  it('refuses to build a socket for an origin that does not hold the credential', () => {
    const input = checked('api-key-foreign.json', {
      origin,
      apiKey: 'synthetic-key',
    })
    const before = sockets.length

    expect(() =>
      createMoonrakerSocket('http://other.local:7125', input.limits),
    ).toThrow(/credential origin/)
    expect(sockets.length).toBe(before)
  })

  it('refuses an origin that only differs in shape from the configured one', () => {
    const input = checked('api-key-shape.json', {
      origin,
      apiKey: 'synthetic-key',
    })
    const before = sockets.length

    expect(() =>
      createMoonrakerSocket('http://printer.local:7125/', input.limits),
    ).toThrow(/credential origin/)
    expect(sockets.length).toBe(before)
  })
})

describe('the optional native addons stay disabled', () => {
  it('disables the native addons before ws is imported', () => {
    expect(wsImport.bufferUtil).toBe('1')
    expect(wsImport.utf8Validate).toBe('1')
    expect(process.env.WS_NO_BUFFER_UTIL).toBe('1')
    expect(process.env.WS_NO_UTF_8_VALIDATE).toBe('1')
  })
})
