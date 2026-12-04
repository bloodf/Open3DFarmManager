/**
 * Staged upload ownership, capability expiry, cancellation and the
 * no-uncertain-resend rule of the runtime file upload handler (#576, #668).
 *
 * Every transport is an in-process double: the Moonraker upload runs against a
 * stubbed `fetch`, the Kobra upload against an injected client and the
 * Anycubic upload against a stubbed module. No socket, no simulator and no
 * printer is opened. The only files touched are the transfer payloads under a
 * temporary directory.
 */
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  consumeStagedConfig,
  createFileUpload,
  supportsFileUpload,
  uploadFile,
  type FileUploadTarget,
} from '../../packages/connector/src/runtime/file-upload.ts'
import type { PauseCapabilityHandle } from '../../packages/connector/src/auth/pause-capability.ts'
import type { createKobraLinkClient } from '../../packages/connector/src/kobralink/client.ts'
import type { PrinterBinding as LocalPrinterBinding } from '../../packages/connector/src/control/printer-binding.ts'

// The Anycubic transport is an in-process double: no MQTT and no printer.
const anycubicUploads = vi.hoisted(() => [] as { name: string }[])
vi.mock(
  '../../packages/connector/src/anycubic/files.ts',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../packages/connector/src/anycubic/files.ts')
      >()
    return {
      ...actual,
      uploadAnycubicFile: async (input: { name: string }) => {
        anycubicUploads.push({ name: input.name })
      },
    }
  },
)

const digest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

const printerKey = 'printer-a'
const origin = 'http://printer.invalid'
const configName = 'printer.cfg'
const configBytes = Buffer.from('[printer]\nmax_velocity: 120\n')
const configSha = digest(configBytes)
const fileName = 'part.gcode'
const fileBytes = Buffer.from('G28\n')
const fileSha = digest(fileBytes)
const otherSha = digest(Buffer.from('[printer]\nmax_velocity: 90\n'))

type Capability = {
  role: string
  printer_key: string
  transport_id: string
  actions: string[]
}

const created: string[] = []
let transports = 0

afterEach(async () => {
  vi.unstubAllGlobals()
  while (created.length) {
    const directory = created.pop()
    if (directory) await rm(directory, { recursive: true, force: true })
  }
})

async function tempDirectory(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  created.push(directory)
  return directory
}

async function tempFile(content: Buffer) {
  const directory = await tempDirectory('openfarm-runtime-file-upload-file-')
  const path = join(directory, 'payload')
  await writeFile(path, content)
  return path
}

/** A capability handle whose snapshot can expire or be revoked at any time. */
function capabilityHandle(read: () => Capability | undefined) {
  return {
    get current() {
      return read()
    },
  } as unknown as PauseCapabilityHandle
}

type Harness = {
  upload: ReturnType<typeof createFileUpload>
  wire: string[]
  directory: string
  targetFor: ReturnType<typeof vi.fn>
  capability: { current: Capability | undefined }
  results(): Record<string, unknown>[]
}

async function harness(
  options: {
    target?: FileUploadTarget
    expired?: boolean
    capability?: Capability
    transportId?: string
  } = {},
): Promise<Harness> {
  const directory = await tempDirectory('openfarm-runtime-file-upload-')
  const wire: string[] = []
  const capability = {
    current: options.expired
      ? undefined
      : (options.capability ?? {
          role: 'owner',
          printer_key: printerKey,
          transport_id: options.transportId ?? `transport-${++transports}`,
          actions: ['config_write', 'start_print'],
        }),
  }
  const targetFor = vi.fn(
    (): FileUploadTarget | undefined =>
      options.target ?? { backend: 'moonraker', origin },
  )
  // The handler binds one admitted handle for the whole transfer.
  const handle = capabilityHandle(() => capability.current)
  const upload = createFileUpload({
    directory,
    targetFor,
    admittedHandle: () => handle,
    send: (value) => {
      wire.push(value)
    },
  })
  return {
    upload,
    wire,
    directory,
    targetFor,
    capability,
    results: () =>
      wire
        .map((value) => JSON.parse(value) as Record<string, unknown>)
        .filter((value) => value.type === 'result'),
  }
}

function fileOffer(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: 'offer',
    transfer_id: 'transfer-1',
    name: fileName,
    size: fileBytes.length,
    sha256: fileSha,
    printer_key: printerKey,
    ...over,
  })
}

function configOffer(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: 'offer',
    config: true,
    transfer_id: 'transfer-config',
    name: configName,
    size: configBytes.length,
    sha256: configSha,
    printer_key: printerKey,
    ...over,
  })
}

/** The wire chunk is a big-endian sequence number followed by the payload. */
function chunk(sequence: number, payload: Buffer) {
  const wire = Buffer.alloc(4 + payload.length)
  wire.writeUInt32BE(sequence, 0)
  payload.copy(wire, 4)
  return wire
}

type FetchCall = {
  url: string
  signal: AbortSignal | null
  /** Consumes the multipart body the way a printer would. */
  drain(): Promise<number>
}

/** Replaces the global fetch with an in-process double. */
function stubFetch(
  respond: (call: FetchCall) => Response | Promise<Response>,
): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const body = init.body as unknown as AsyncIterable<Uint8Array>
      const call: FetchCall = {
        url: String(input),
        signal: init.signal ?? null,
        async drain() {
          let size = 0
          for await (const part of body) size += part.byteLength
          return size
        },
      }
      calls.push(call)
      return respond(call)
    }),
  )
  return calls
}

/** The receipt a printer sends after it stored the exact named file. */
function storedReceipt(name: string, size: number) {
  return new Response(
    JSON.stringify({
      action: 'create_file',
      item: { root: 'gcodes', path: name, size },
    }),
    {
      status: 201,
      headers: {
        'content-type': 'application/json',
        location: `${origin}/server/files/gcodes/${name}`,
      },
    },
  )
}

async function until(predicate: () => boolean, label: string) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw Error(`Timed out waiting for ${label}`)
}

async function untilAsync(predicate: () => Promise<boolean>, label: string) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw Error(`Timed out waiting for ${label}`)
}

/** Runs the stop-and-wait handshake of a plain file transfer. */
async function transferFile(h: Harness) {
  h.upload.receive(fileOffer())
  await h.upload.settled()
  h.upload.receive(chunk(0, fileBytes))
  await h.upload.settled()
  h.upload.receive(JSON.stringify({ type: 'complete' }))
  await h.upload.settled()
}

/** Runs the stop-and-wait handshake of a configuration transfer. */
async function transferConfig(h: Harness) {
  h.upload.receive(configOffer())
  await h.upload.settled()
  h.upload.receive(chunk(0, configBytes))
  await h.upload.settled()
  h.upload.receive(JSON.stringify({ type: 'complete' }))
  await h.upload.settled()
}

describe('staged upload ownership', () => {
  it('hands a staged config only to the transport that staged it', async () => {
    const h = await harness({ transportId: 'transport-owner' })
    await transferConfig(h)
    expect(h.results().at(-1)).toMatchObject({ ok: true })
    // Another admitted transport cannot take this payload.
    expect(
      consumeStagedConfig('transport-other', configName, configSha),
    ).toBeUndefined()
    // The owning transport still finds it, and only once.
    expect(
      consumeStagedConfig('transport-owner', configName, configSha),
    ).toEqual(configBytes)
    expect(
      consumeStagedConfig('transport-owner', configName, configSha),
    ).toBeUndefined()
    await h.upload.close()
  })

  it('keeps the staged payload when the lookup names another path or digest', async () => {
    const h = await harness({ transportId: 'transport-digest' })
    await transferConfig(h)
    expect(
      consumeStagedConfig('transport-digest', 'other.cfg', configSha),
    ).toBeUndefined()
    expect(
      consumeStagedConfig('transport-digest', configName, otherSha),
    ).toBeUndefined()
    // A lookup that does not match never consumes the verified payload.
    expect(
      consumeStagedConfig('transport-digest', configName, configSha),
    ).toEqual(configBytes)
    await h.upload.close()
  })

  it('refuses a config offer for a printer the capability does not cover', async () => {
    const h = await harness({
      transportId: 'transport-other-printer',
      capability: {
        role: 'owner',
        printer_key: 'printer-b',
        transport_id: 'transport-other-printer',
        actions: ['config_write', 'start_print'],
      },
    })
    h.upload.receive(configOffer())
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })
    // The printer is never looked up, so its presence stays hidden.
    expect(h.targetFor).not.toHaveBeenCalled()
    expect(
      consumeStagedConfig('transport-other-printer', configName, configSha),
    ).toBeUndefined()
    await h.upload.close()
  })

  it('never stages a config for a backend that cannot write one', async () => {
    const h = await harness({
      transportId: 'transport-wrong-backend',
      target: { backend: 'anycubic' },
    })
    h.upload.receive(configOffer())
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'unsupported',
    })
    expect(
      consumeStagedConfig('transport-wrong-backend', configName, configSha),
    ).toBeUndefined()
    await h.upload.close()
  })

  it('keeps a staged payload when another peer closes', async () => {
    const owner = await harness({ transportId: 'transport-owner-peer' })
    await transferConfig(owner)
    const other = await harness({ transportId: 'transport-other-peer' })
    await transferConfig(other)
    await other.upload.close()
    // The close of one peer never clears the payload of another one.
    expect(
      consumeStagedConfig('transport-owner-peer', configName, configSha),
    ).toEqual(configBytes)
    expect(
      consumeStagedConfig('transport-other-peer', configName, configSha),
    ).toBeUndefined()
    await owner.upload.close()
  })
})

describe('capability expiry', () => {
  it('refuses an offer whose capability expired without looking up the printer', async () => {
    const h = await harness({ expired: true })
    h.upload.receive(fileOffer())
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'unauthorized',
      transfer_id: 'transfer-1',
    })
    expect(h.targetFor).not.toHaveBeenCalled()
    expect(h.wire.at(-1)).not.toContain('accept')
    await h.upload.close()
  })

  it('stops a transfer whose capability expires before the payload arrives', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt(fileName, fileBytes.length)
    })
    const h = await harness()
    h.upload.receive(fileOffer())
    await h.upload.settled()
    expect(h.wire.at(-1)).toBe(JSON.stringify({ type: 'accept' }))
    h.capability.current = undefined
    h.upload.receive(chunk(0, fileBytes))
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })
    expect(calls).toHaveLength(0)
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })

  it('drops a transfer that expires while the peer stays idle', async () => {
    vi.useFakeTimers()
    try {
      const calls = stubFetch(async (call) => {
        await call.drain()
        return storedReceipt(fileName, fileBytes.length)
      })
      const h = await harness()
      h.upload.receive(fileOffer())
      await h.upload.settled()
      expect(h.wire.at(-1)).toBe(JSON.stringify({ type: 'accept' }))
      // The receiver expires an idle transfer and removes its payload.
      await vi.advanceTimersByTimeAsync(60_000)
      vi.useRealTimers()
      h.upload.receive(chunk(0, fileBytes))
      await h.upload.settled()
      expect(h.results().at(-1)).toMatchObject({
        ok: false,
        reason: 'invalid-transfer',
      })
      expect(calls).toHaveLength(0)
      await untilAsync(
        async () => (await readdir(h.directory)).length === 0,
        'the expired payload to be removed',
      )
      await h.upload.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('cancellation', () => {
  it('reports an aborted transfer and uploads nothing', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt(fileName, fileBytes.length)
    })
    const h = await harness()
    h.upload.receive(fileOffer())
    await h.upload.settled()
    h.upload.receive(chunk(0, fileBytes))
    await h.upload.settled()
    h.upload.receive(JSON.stringify({ type: 'abort' }))
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'aborted',
    })
    expect(calls).toHaveLength(0)
    // The partial payload never stays on the disk.
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })

  it('cancels a pending upload when the handler closes', async () => {
    const calls = stubFetch(async (call) => {
      await new Promise<Response>((_resolve, reject) => {
        call.signal?.addEventListener(
          'abort',
          () => reject(new Error('aborted')),
          { once: true },
        )
      })
      return new Response('{}', { status: 500 })
    })
    const h = await harness()
    h.upload.receive(fileOffer())
    await h.upload.settled()
    h.upload.receive(chunk(0, fileBytes))
    await h.upload.settled()
    h.upload.receive(JSON.stringify({ type: 'complete' }))
    await until(() => calls.length > 0, 'the upload to start')
    await h.upload.close()
    await h.upload.settled()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.signal?.aborted).toBe(true)
    // A cancelled upload is never confirmed as stored.
    expect(h.wire.some((value) => value.includes('"ok":true'))).toBe(false)
    expect(await readdir(h.directory)).toEqual([])
  })
})

describe('no uncertain resend', () => {
  it('confirms an upload only when the receipt names the stored file', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt(fileName, fileBytes.length)
    })
    const h = await harness()
    await transferFile(h)
    expect(h.results().at(-1)).toMatchObject({
      ok: true,
      transfer_id: 'transfer-1',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(`${origin}/server/files/upload`)
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })

  it('does not confirm an upload whose receipt names another file', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt('other.gcode', fileBytes.length)
    })
    const h = await harness()
    await transferFile(h)
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'offline',
    })
    expect(calls).toHaveLength(1)
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })

  it('reports an upload rejected after the request started as uncertain and never repeats it', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return new Response('{}', { status: 500 })
    })
    const h = await harness()
    await transferFile(h)
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'offline',
    })
    expect(calls).toHaveLength(1)
    expect(await readdir(h.directory)).toEqual([])
    // A repeated completion never repeats the upload.
    h.upload.receive(JSON.stringify({ type: 'complete' }))
    await h.upload.settled()
    expect(calls).toHaveLength(1)
    expect(h.results().at(-1)).toMatchObject({ ok: false })
    await h.upload.close()
  })

  it('reports the refusal of the printer without repeating the upload', async () => {
    for (const [status, reason] of [
      [413, 'too-large'],
      [401, 'unauthorized'],
    ] as const) {
      const calls = stubFetch(async (call) => {
        await call.drain()
        return new Response('{}', { status })
      })
      const h = await harness()
      await transferFile(h)
      expect(h.results().at(-1)).toMatchObject({ ok: false, reason })
      expect(calls).toHaveLength(1)
      await h.upload.close()
    }
  })

  it('reports an unknown transport failure as uncertain and never repeats it', async () => {
    const client = {
      uploadFile: vi.fn(async () => {
        throw new Error('connection reset')
      }),
      clearSession: vi.fn(),
    }
    const h = await harness({
      target: {
        backend: 'kobralink',
        client: async () =>
          client as unknown as Awaited<
            ReturnType<typeof createKobraLinkClient>
          >,
        binding: { id: 'printer-1', deviceId: 'synthetic-device' },
      },
    })
    await transferFile(h)
    // The outcome is unknown, so it is never a typed transfer failure.
    expect(h.results().at(-1)).toMatchObject({
      ok: false,
      reason: 'offline',
    })
    expect(client.uploadFile).toHaveBeenCalledTimes(1)
    expect(client.clearSession).toHaveBeenCalledTimes(1)
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })
})

describe('the confirmed upload', () => {
  it('confirms a library upload as a library and releases the session', async () => {
    const client = {
      uploadFile: vi.fn(
        async (_binding: unknown, _filePath: string, _name: string) => ({
          id: 'file-1',
        }),
      ),
      clearSession: vi.fn(),
    }
    const h = await harness({
      target: {
        backend: 'kobralink',
        client: async () =>
          client as unknown as Awaited<
            ReturnType<typeof createKobraLinkClient>
          >,
        binding: { id: 'printer-1', deviceId: 'synthetic-device' },
      },
    })
    await transferFile(h)
    expect(h.results().at(-1)).toMatchObject({
      ok: true,
      library: true,
    })
    expect(client.uploadFile).toHaveBeenCalledTimes(1)
    expect(client.uploadFile.mock.calls[0]?.[2]).toBe(fileName)
    expect(client.clearSession).toHaveBeenCalledTimes(1)
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })

  it('marks an uploaded Anycubic project as not printable', async () => {
    const h = await harness({
      target: { backend: 'anycubic', binding: {} as LocalPrinterBinding },
    })
    // The Anycubic transfer takes a 3MF project, never a start file.
    h.upload.receive(fileOffer({ name: 'part.gcode.3mf' }))
    await h.upload.settled()
    h.upload.receive(chunk(0, fileBytes))
    await h.upload.settled()
    h.upload.receive(JSON.stringify({ type: 'complete' }))
    await h.upload.settled()
    expect(h.results().at(-1)).toMatchObject({
      ok: true,
      printUnsupported: true,
    })
    expect(anycubicUploads).toEqual([{ name: 'part.gcode.3mf' }])
    expect(await readdir(h.directory)).toEqual([])
    await h.upload.close()
  })
})

describe('the upload gate', () => {
  it('refuses a job delivery to a backend that only takes a standalone transfer', async () => {
    const binding = {} as LocalPrinterBinding
    const target: FileUploadTarget = { backend: 'anycubic', binding }
    // A job delivery would need a start, which that backend refuses.
    expect(supportsFileUpload(target, 'part.gcode.3mf')).toBe(false)
    expect(supportsFileUpload(target, 'part.gcode.3mf', true)).toBe(true)
    expect(
      supportsFileUpload({ backend: 'anycubic' }, 'part.gcode.3mf', true),
    ).toBe(false)
    const filePath = await tempFile(fileBytes)
    await expect(
      uploadFile({
        target,
        filePath,
        name: 'part.gcode.3mf',
        signal: new AbortController().signal,
        authorize: () => true,
      }),
    ).rejects.toThrow('unsupported')
  })

  it('checks the authority before any transport is touched', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt(fileName, fileBytes.length)
    })
    const filePath = await tempFile(fileBytes)
    await expect(
      uploadFile({
        target: { backend: 'moonraker', origin },
        filePath,
        name: fileName,
        signal: new AbortController().signal,
        authorize: () => false,
      }),
    ).rejects.toThrow('unauthorized')
    expect(calls).toHaveLength(0)
  })

  it('refuses a file the backend cannot take', async () => {
    const calls = stubFetch(async (call) => {
      await call.drain()
      return storedReceipt(fileName, fileBytes.length)
    })
    const filePath = await tempFile(fileBytes)
    await expect(
      uploadFile({
        target: { backend: 'creality', origin },
        filePath,
        name: 'part.3mf',
        signal: new AbortController().signal,
        authorize: () => true,
      }),
    ).rejects.toThrow('unsupported')
    expect(calls).toHaveLength(0)
  })
})
