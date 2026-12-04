// Boundary regressions for the Connector's read-only Moonraker query transport.
// The browser's file, macro and dispatch queries reach Moonraker only through
// this transport, so every case below pins a real boundary: the endpoint a
// method maps to, the paths it refuses, the replies it fails closed on and the
// limits it keeps. Everything runs against an in-process fake fetch: no
// server, no printer, no external service.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { moonrakerQueryClient } from '../../packages/connector/src/runtime/api-query-moonraker.ts'
import { validateMoonrakerInput } from '../../packages/connector/src/config/moonraker.ts'

const origin = 'http://printer.local'
const limits = {
  maxMessageBytes: 4096,
  requestTimeoutMs: 1000,
  connectTimeoutMs: 1000,
  staleAfterMs: 1000,
  reconnectMinMs: 100,
  reconnectMaxMs: 1000,
}

type Call = { url: URL; init: RequestInit | undefined }

/** Records every request and answers it with the given in-process reply. */
function fakeFetch(
  reply: (
    url: URL,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        input instanceof Request ? new URL(input.url) : new URL(String(input))
      calls.push({ url, init })
      return reply(url, init)
    },
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Moonraker read-only query mapping', () => {
  it('maps each supported read method to its fixed local endpoint', async () => {
    const calls = fakeFetch(() => Response.json({ result: { ok: true } }))
    const client = moonrakerQueryClient(origin, limits)

    expect(
      await client.request('server.files.list', { root: 'gcodes' }),
    ).toEqual({ ok: true })
    expect(await client.request('printer.objects.list')).toEqual({ ok: true })
    expect(await client.request('printer.objects.query.dispatch')).toEqual({
      ok: true,
    })
    expect(
      await client.request('server.files.get_directory', {
        path: 'gcodes/parts',
      }),
    ).toEqual({ ok: true })

    expect(calls.map(({ url }) => url.pathname + url.search)).toEqual([
      '/server/files/list?root=gcodes',
      '/printer/objects/list',
      '/printer/objects/query?webhooks=state&print_stats=state',
      '/server/files/directory?path=gcodes%2Fparts',
    ])
  })

  it('keeps a listing inside the gcodes root whatever the caller asks for', async () => {
    const calls = fakeFetch(() => Response.json({ result: [] }))
    const client = moonrakerQueryClient(origin, limits)

    await client.request('server.files.list', { root: 'config' })
    await client.request('server.files.list', {
      root: 'gcodes',
      path: 'gcodes/../config',
    })

    expect(calls.map(({ url }) => url.search)).toEqual([
      '?root=gcodes',
      '?root=gcodes',
    ])
  })

  it('asks for the root and a nested directory without leaking a raw path', async () => {
    const calls = fakeFetch(() =>
      Response.json({ result: { dirs: [], files: [] } }),
    )
    const client = moonrakerQueryClient(origin, limits)

    await client.request('server.files.get_directory', { path: 'gcodes' })
    await client.request('server.files.get_directory', {
      path: 'gcodes/parts/deep',
    })

    expect(calls.map(({ url }) => url.search)).toEqual([
      '?path=gcodes',
      '?path=gcodes%2Fparts%2Fdeep',
    ])
  })

  it('reads only: a plain GET with no body, no ambient credentials and no redirects', async () => {
    const calls = fakeFetch(() => Response.json({ result: {} }))

    await moonrakerQueryClient(origin, limits).request('printer.objects.list')

    const { init } = calls[0]!
    expect(init?.method).toBeUndefined()
    expect(init?.body).toBeUndefined()
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBe('omit')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(init?.signal?.aborted).toBe(false)
  })
})

describe('Moonraker directory boundaries', () => {
  it('refuses a directory outside the gcodes root before any request', async () => {
    const calls = fakeFetch(() => Response.json({ result: {} }))
    const client = moonrakerQueryClient(origin, limits)

    for (const path of [
      'gcodes/../config',
      'gcodes/..',
      'gcodes/.',
      'gcodes//parts',
      'gcodes/parts/../../etc',
      'gcodes/parts/',
      'config',
      '/gcodes/parts',
      'gcodes/a%2Fb',
      'gcodes/a\\b',
      'GCODES/parts',
      'gcodes/' + 'a'.repeat(256),
    ]) {
      await expect(
        client.request('server.files.get_directory', { path }),
      ).rejects.toThrow('Unsupported Moonraker query')
    }
    await expect(client.request('server.files.get_directory')).rejects.toThrow(
      'Unsupported Moonraker query',
    )
    await expect(
      client.request('server.files.get_directory', { path: 42 }),
    ).rejects.toThrow('Unsupported Moonraker query')

    expect(calls).toEqual([])
  })
})

describe('Moonraker malformed replies', () => {
  it('fails closed on a reply that is not JSON', async () => {
    fakeFetch(() => new Response('<html>proxy error</html>'))

    await expect(
      moonrakerQueryClient(origin, limits).request('printer.objects.list'),
    ).rejects.toThrow()
  })

  it('fails closed on a reply that is not valid UTF-8', async () => {
    fakeFetch(() => new Response(new Uint8Array([0xff, 0xfe, 0xfd])))

    await expect(
      moonrakerQueryClient(origin, limits).request('printer.objects.list'),
    ).rejects.toThrow()
  })

  it('fails closed on a null reply', async () => {
    fakeFetch(() => new Response('null'))

    await expect(
      moonrakerQueryClient(origin, limits).request('printer.objects.list'),
    ).rejects.toThrow()
  })

  it('reports no result when the reply carries no result member', async () => {
    fakeFetch(() => new Response('{}'))

    expect(
      await moonrakerQueryClient(origin, limits).request(
        'printer.objects.list',
      ),
    ).toBeUndefined()
  })

  it('turns a failed or empty reply into one coarse failure', async () => {
    const client = moonrakerQueryClient(origin, limits)

    for (const reply of [
      () => new Response('', { status: 500 }),
      () => new Response(null, { status: 200 }),
      () => new Response('{"error":{"message":"boom"}}', { status: 400 }),
    ]) {
      fakeFetch(() => reply())
      const error = await client
        .request('printer.objects.list')
        .catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('Moonraker query unavailable')
    }
  })
})

describe('Moonraker reply bounds', () => {
  it('refuses a reply larger than the limit and cancels the body', async () => {
    let cancelled = false
    fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'x'.repeat(limits.maxMessageBytes + 1),
                ),
              )
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    )

    await expect(
      moonrakerQueryClient(origin, limits).request('printer.objects.list'),
    ).rejects.toThrow('Moonraker query too large')
    expect(cancelled).toBe(true)
  })

  it('accepts a reply of exactly the limit', async () => {
    const prefix = '{"result":"'
    const suffix = '"}'
    const result = 'y'.repeat(
      limits.maxMessageBytes - prefix.length - suffix.length,
    )
    const body = prefix + result + suffix
    expect(Buffer.byteLength(body)).toBe(limits.maxMessageBytes)
    fakeFetch(() => new Response(body))

    expect(
      await moonrakerQueryClient(origin, limits).request(
        'printer.objects.list',
      ),
    ).toBe(result)
  })
})

describe('Moonraker unsupported methods', () => {
  it('refuses a method outside the read allowlist before any request', async () => {
    const calls = fakeFetch(() => Response.json({ result: {} }))
    const client = moonrakerQueryClient(origin, limits)

    for (const method of [
      'printer.gcode.script',
      'server.files.upload',
      'server.files.delete',
      'printer.objects.query',
      'server.files.list.extra',
      'server.files',
      '',
    ]) {
      await expect(client.request(method)).rejects.toThrow(
        'Unsupported Moonraker query',
      )
    }

    expect(calls).toEqual([])
  })
})

describe('Moonraker query cancellation', () => {
  it('never opens a request for an already aborted caller', async () => {
    const controller = new AbortController()
    controller.abort()
    const calls = fakeFetch(() => Response.json({ result: {} }))

    await expect(
      moonrakerQueryClient(origin, limits, controller.signal).request(
        'printer.objects.list',
      ),
    ).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('never opens a request for an already aborted per-call signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const calls = fakeFetch(() => Response.json({ result: {} }))

    await expect(
      moonrakerQueryClient(origin, limits).request(
        'printer.objects.list',
        undefined,
        controller.signal,
      ),
    ).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('stops an in-flight reply when the caller aborts', async () => {
    const controller = new AbortController()
    let began: () => void = () => {}
    const started = new Promise<undefined>((resolve) => {
      began = () => resolve(undefined)
    })
    const calls = fakeFetch(async (_url, init) => {
      began()
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          reject(new Error('aborted'))
          return
        }
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })

    const pending = moonrakerQueryClient(
      origin,
      limits,
      controller.signal,
    ).request('printer.objects.list')
    await started
    controller.abort()

    await expect(pending).rejects.toThrow()
    expect(calls).toHaveLength(1)
  })
})

describe('Moonraker query credentials', () => {
  it('never sends a credential registered for another origin', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'openfarm-query-credential-'))
    try {
      const credential = join(directory, 'other-origin.json')
      writeFileSync(
        credential,
        JSON.stringify({ origin: 'http://other-printer.local', apiKey: 'k' }),
      )
      chmodSync(credential, 0o600)
      const selected = validateMoonrakerInput({
        assignment: {
          printerKey: 'other-printer',
          origin: 'http://other-printer.local',
          apiKeyFile: credential,
        },
        allowedOrigins: ['http://other-printer.local'],
        limits,
      })
      const calls = fakeFetch(() => Response.json({ result: {} }))

      await expect(
        moonrakerQueryClient(origin, selected.limits).request(
          'printer.objects.list',
        ),
      ).rejects.toThrow('Invalid Moonraker credential origin')
      expect(calls).toEqual([])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('sends the credential registered for its own origin', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'openfarm-query-credential-'))
    try {
      const credential = join(directory, 'own-origin.json')
      writeFileSync(
        credential,
        JSON.stringify({ origin, apiKey: 'own-api-key' }),
      )
      chmodSync(credential, 0o600)
      const selected = validateMoonrakerInput({
        assignment: {
          printerKey: 'printer',
          origin,
          apiKeyFile: credential,
        },
        allowedOrigins: [origin],
        limits,
      })
      const calls = fakeFetch(() => Response.json({ result: {} }))

      await moonrakerQueryClient(origin, selected.limits).request(
        'printer.objects.list',
      )

      expect(calls).toHaveLength(1)
      expect(calls[0]!.init?.headers).toEqual({ 'X-Api-Key': 'own-api-key' })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
