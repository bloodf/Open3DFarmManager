/**
 * Boundary regressions of the read-only file list channel (#576, #668).
 *
 * Every driver here is an in-process double: no socket, no simulator, no
 * printer, no browser and no configured key, binding or operator data. The
 * assertions observe the exported behaviour of `createFileList` and
 * `readPrinterFiles` only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  createFileList,
  readPrinterFiles,
  type FileListTarget,
} from '../../packages/connector/src/runtime/file-list.ts'
import type { PauseCapabilityHandle } from '../../packages/connector/src/auth/pause-capability.ts'
import {
  FileListResponse,
  MAX_FILE_LIST_WIRE_BYTES,
  MAX_PRINTER_DOWNLOAD_BYTES,
  TIMELAPSE_CHUNK_BYTES,
} from '../../packages/farm-protocol/src/file-list.ts'

const KEY = 'printer-a'
const REQUEST_ID = 'request-1'

const digest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A capability whose grants the test controls, without any signed authority. */
function capability(
  actions: readonly string[],
  role = 'owner',
): PauseCapabilityHandle {
  return {
    get current() {
      return { role, printer_key: KEY, actions }
    },
  } as unknown as PauseCapabilityHandle
}

/** One file list channel over a chosen target and capability. */
function session(input: {
  target?: FileListTarget | undefined
  actions?: readonly string[]
  role?: string
  handle?: PauseCapabilityHandle | undefined
}) {
  const wires: string[] = []
  const handle =
    input.handle ?? capability(input.actions ?? ['start_print'], input.role)
  const list = createFileList({
    admittedHandle: () => handle,
    send: (wire) => wires.push(wire),
    targetFor: () => input.target,
  })
  const request = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: 'files.list',
      printer_key: KEY,
      request_id: REQUEST_ID,
      ...extra,
    })
  return {
    wires,
    list,
    request,
    /** The single answer of the channel, parsed against the wire contract. */
    answer() {
      expect(wires).toHaveLength(1)
      return FileListResponse.parse(JSON.parse(wires[0]!))
    },
    /** The newest answer of the channel, parsed against the wire contract. */
    last() {
      expect(wires.length).toBeGreaterThan(0)
      return FileListResponse.parse(JSON.parse(wires.at(-1)!))
    },
  }
}

/** A Moonraker driver double: the listing, the folder listing and the metadata. */
function moonraker(input: {
  files?: unknown
  folders?: { dirs: unknown[]; files: unknown[] }
  metadata?: (filename: string) => unknown
  thumbnail?: (path: string) => Promise<Response>
  before?: (method: string) => Promise<void>
  onRequest?: (method: string) => void
}): FileListTarget {
  return {
    backend: 'moonraker',
    client: {
      request: async (method, params) => {
        await input.before?.(method)
        input.onRequest?.(method)
        if (method === 'server.files.list') return input.files ?? []
        if (method === 'server.files.get_directory')
          return input.folders ?? { dirs: [], files: [] }
        if (method === 'server.files.metadata')
          return (
            input.metadata?.(
              String((params as { filename: string }).filename),
            ) ?? {}
          )
        return {}
      },
      ...(input.thumbnail ? { downloadThumbnail: input.thumbnail } : {}),
    },
  }
}

/** A KobraLink bridge double: the library listing it hands to the channel. */
function kobralink(library: unknown[]): FileListTarget {
  return {
    backend: 'kobralink',
    binding: { id: 'printer-1', deviceId: 'device-1' },
    client: () =>
      Promise.resolve({
        listLibraryFiles: async () => library,
        clearSession: () => {},
      }),
  } as unknown as FileListTarget
}

/** A PNG the drivers accept as a preview. */
function preview(): Buffer {
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(65528),
  ])
}

/** The wire the channel produces for a listing, in the channel's own shape. */
function listingWire(files: unknown[]): string {
  return JSON.stringify(
    FileListResponse.parse({
      type: 'files.list.result',
      request_id: REQUEST_ID,
      printer_key: KEY,
      ok: true,
      files,
    }),
  )
}

describe('file list request admission', () => {
  it('does not consume a request beyond the channel bound', async () => {
    const channel = session({ target: moonraker({}) })
    const raw = JSON.stringify({
      type: 'files.list',
      printer_key: KEY,
      request_id: REQUEST_ID,
      padding: 'x'.repeat(2100),
    })
    expect(raw.length).toBeGreaterThan(2048)
    expect(channel.list.receive(raw)).toBe(false)
    await channel.list.settled()
    expect(channel.wires).toEqual([])
  })

  it('does not consume a message that is not a listing', async () => {
    const channel = session({ target: moonraker({}) })
    for (const raw of [
      'not json',
      JSON.stringify({
        type: 'files.list',
        printer_key: KEY,
        request_id: REQUEST_ID,
        unknown: true,
      }),
      JSON.stringify({
        type: 'files.list',
        printer_key: KEY,
        request_id: REQUEST_ID,
        download: '../escape.gcode',
      }),
      JSON.stringify({
        type: 'files.list',
        printer_key: KEY,
        request_id: REQUEST_ID,
        directory: 'folder',
        download: 'part.gcode',
      }),
    ]) {
      expect(channel.list.receive(raw)).toBe(false)
    }
    await channel.list.settled()
    expect(channel.wires).toEqual([])
  })

  it('consumes a listing request after the channel closed', async () => {
    const channel = session({ target: moonraker({}) })
    channel.list.close()
    expect(channel.list.receive(channel.request())).toBe(true)
    await channel.list.settled()
    expect(channel.wires).toEqual([])
  })
})

describe('file list authority boundaries', () => {
  it('refuses a listing without the print grant and never queries the driver', async () => {
    const methods: string[] = []
    const channel = session({
      target: moonraker({ onRequest: (method) => methods.push(method) }),
      actions: ['file_op'],
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })
    expect(methods).toEqual([])
  })

  it('requires the file operation grant for a folder listing', async () => {
    const listing = session({
      target: moonraker({ folders: { dirs: [], files: [] } }),
      actions: ['start_print'],
    })
    listing.list.receive(listing.request({ directory: 'folder' }))
    await listing.list.settled()
    expect(listing.answer()).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })

    const granted = session({
      target: moonraker({ folders: { dirs: [], files: [] } }),
      actions: ['file_op'],
    })
    granted.list.receive(granted.request({ directory: 'folder' }))
    await granted.list.settled()
    expect(granted.answer()).toMatchObject({ ok: true, files: [] })
  })

  it('withholds the listing when the authority is withdrawn while it runs', async () => {
    let granted = true
    const handle = {
      get current() {
        return granted
          ? { role: 'owner', printer_key: KEY, actions: ['start_print'] }
          : undefined
      },
    } as unknown as PauseCapabilityHandle
    let release: (value: unknown) => void = () => {}
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const channel = session({
      handle,
      target: moonraker({
        files: [{ path: 'private.gcode', size: 1, modified: 1 }],
        before: async () => {
          await gate
        },
      }),
    })
    channel.list.receive(channel.request())
    granted = false
    release([])
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })
    expect(channel.wires[0]).not.toContain('private.gcode')
  })

  it('answers a concurrent request as busy and finishes the first one', async () => {
    let release: (value: unknown) => void = () => {}
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const channel = session({
      target: moonraker({
        files: [{ path: 'kept.gcode', size: 1, modified: 1 }],
        before: async () => {
          await gate
        },
      }),
    })
    channel.list.receive(channel.request())
    expect(
      channel.list.receive(
        JSON.stringify({
          type: 'files.list',
          printer_key: KEY,
          request_id: 'request-2',
        }),
      ),
    ).toBe(true)
    expect(JSON.parse(channel.wires[0]!)).toMatchObject({
      request_id: 'request-2',
      ok: false,
      reason: 'busy',
    })
    release([])
    await channel.list.settled()
    expect(JSON.parse(channel.wires[1]!)).toMatchObject({
      request_id: REQUEST_ID,
      ok: true,
    })
  })
})

describe('bounded listings over malformed driver results', () => {
  it('keeps the valid files and never publishes a malformed one', async () => {
    const channel = session({
      target: moonraker({
        files: [
          { path: 'kept.gcode', size: 1, modified: 3 },
          { path: '../escape.gcode', size: 1, modified: 4 },
          { path: 'nested/../escape.gcode', size: 1, modified: 5 },
          { path: '/absolute.gcode', size: 1, modified: 6 },
          { path: '', size: 1, modified: 7 },
          { path: 'negative.gcode', size: -1, modified: 8 },
          'not an object',
          null,
          { path: 'also-kept.gcode', size: 2, modified: 9 },
        ],
      }),
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    const answer = channel.answer()
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(answer.files.map((file) => file.name)).toEqual([
      'also-kept.gcode',
      'kept.gcode',
    ])
  })

  it('keeps at most two hundred files when the driver returns more', async () => {
    const channel = session({
      target: moonraker({
        files: Array.from({ length: 250 }, (_, index) => ({
          path: `file-${index}.gcode`,
          size: index,
          modified: index,
        })),
      }),
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    const answer = channel.answer()
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(answer.files).toHaveLength(200)
  })

  it('refuses a library with ambiguous file names and discloses nothing', async () => {
    const channel = session({
      target: kobralink([
        { id: 'file-1', filename: 'part.gcode', sizeBytes: 1 },
        { id: 'file-2', filename: 'part.gcode', sizeBytes: 2 },
      ]),
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({ ok: false, reason: 'offline' })
    expect(channel.wires[0]).not.toContain('part.gcode')
  })

  it('publishes a library with unique file names and their print reference', async () => {
    const channel = session({
      target: kobralink([
        { id: 'file-1', filename: 'part.gcode', sizeBytes: 1 },
        { id: 'file-2', filename: 'other.gcode', sizeBytes: 2 },
      ]),
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    const answer = channel.answer()
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(answer.files).toEqual([
      {
        name: 'part.gcode',
        size: 1,
        modified: 0,
        printRef: 'kobralink-library:file-1',
      },
      {
        name: 'other.gcode',
        size: 2,
        modified: 0,
        printRef: 'kobralink-library:file-2',
      },
    ])
  })

  it('refuses a folder listing for a backend without folders', async () => {
    const channel = session({
      target: kobralink([]),
      actions: ['start_print', 'file_op'],
    })
    channel.list.receive(channel.request({ directory: 'folder' }))
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({
      ok: false,
      reason: 'unsupported',
    })
  })

  it('refuses a printer without a wired target', async () => {
    const channel = session({ target: undefined })
    channel.list.receive(channel.request())
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({ ok: false, reason: 'offline' })
  })

  it('refuses a read the backend does not have before contacting it', async () => {
    for (const extra of [
      { download: 'part.gcode' },
      { timelapse: true, download: 'timelapse/part.mp4' },
      { config: true, configPath: 'printer.cfg' },
    ]) {
      let contacted = 0
      const channel = session({
        target: {
          backend: 'kobralink',
          binding: { id: 'printer-1', deviceId: 'device-1' },
          client: () => {
            contacted++
            return Promise.resolve({
              listLibraryFiles: async () => [],
              clearSession: () => {},
            })
          },
        } as unknown as FileListTarget,
        actions: ['start_print', 'file_op', 'timelapse', 'config_write'],
      })
      channel.list.receive(channel.request(extra))
      await channel.list.settled()
      expect(channel.answer()).toMatchObject({
        ok: false,
        reason: 'unsupported',
      })
      expect(contacted).toBe(0)
    }
  })

  it('keeps the answer inside the channel byte bound and the newest previews', async () => {
    const channel = session({
      target: moonraker({
        files: Array.from({ length: 60 }, (_, index) => ({
          path: `file-${index}.gcode`,
          size: index,
          modified: 60 - index,
        })),
        metadata: () => ({
          estimated_time: 1,
          thumbnails: [{ relative_path: 'thumb.png', size: 65536 }],
        }),
        thumbnail: async () =>
          new Response(new Uint8Array(preview()), { status: 200 }),
      }),
    })
    channel.list.receive(channel.request())
    await channel.list.settled()
    const wire = channel.wires[0]!
    expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(
      MAX_FILE_LIST_WIRE_BYTES,
    )
    const answer = FileListResponse.parse(JSON.parse(wire))
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    // The published answer is exactly what the channel would publish again.
    expect(listingWire(answer.files)).toBe(wire)
    const previewed = answer.files
      .map((file, index) => (file.thumbnail === undefined ? -1 : index))
      .filter((index) => index >= 0)
    expect(previewed.length).toBeGreaterThan(0)
    // The newest files keep their preview; the oldest ones lose it first.
    expect(previewed).toEqual(
      Array.from({ length: previewed.length }, (_, index) => index),
    )
    // One more preview would no longer fit inside the channel bound.
    const restored = answer.files.map((file, index) =>
      index === previewed.length
        ? { ...file, thumbnail: preview().toString('base64') }
        : file,
    )
    expect(Buffer.byteLength(listingWire(restored))).toBeGreaterThan(
      MAX_FILE_LIST_WIRE_BYTES,
    )
  })
})

describe('readPrinterFiles', () => {
  it('refuses a folder for a backend that has none', async () => {
    await expect(
      readPrinterFiles(kobralink([]), {
        signal: new AbortController().signal,
        authorized: () => true,
        previews: true,
        directory: 'folder',
      }),
    ).rejects.toThrow('unsupported')
  })

  it('refuses a Creality or Anycubic target without a local binding', async () => {
    for (const target of [
      { backend: 'creality' },
      { backend: 'anycubic' },
    ] as unknown as FileListTarget[]) {
      await expect(
        readPrinterFiles(target, {
          signal: new AbortController().signal,
          authorized: () => true,
          previews: true,
        }),
      ).rejects.toThrow('unsupported')
    }
  })
})

describe('bounded reads over the configured origin', () => {
  const limits = {
    maxMessageBytes: 1_048_576,
    connectTimeoutMs: 1500,
    requestTimeoutMs: 1500,
    staleAfterMs: 5000,
    reconnectMinMs: 40,
    reconnectMaxMs: 160,
  }

  /** A Moonraker target whose reads are served by the fake transport below. */
  function readsTarget(): FileListTarget {
    return {
      backend: 'moonraker',
      client: {
        request: async () => {
          throw Error('a read must not query the printer listing')
        },
      },
      thumbnailSource: { origin: 'http://printer.invalid', limits },
    }
  }

  /** An in-process transport for the configured origin. No socket is opened. */
  function stubTransport(routes: Record<string, () => Response>) {
    vi.stubGlobal('fetch', async (input: unknown) => {
      const route = routes[new URL(String(input)).pathname]
      return route ? route() : new Response('{}', { status: 404 })
    })
  }

  const body = (bytes: Buffer, length?: number) =>
    new Response(new Uint8Array(bytes), {
      status: 200,
      ...(length === undefined
        ? {}
        : { headers: { 'content-length': String(length) } }),
    })

  it('serves a printer download inside the byte bound', async () => {
    const bytes = Buffer.alloc(4096, 7)
    stubTransport({
      '/server/files/gcodes/part.gcode': () => body(bytes, bytes.length),
    })
    const channel = session({
      target: readsTarget(),
      actions: ['file_op'],
    })
    channel.list.receive(channel.request({ download: 'part.gcode' }))
    await channel.list.settled()
    const answer = channel.answer()
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(Buffer.from(answer.download ?? '', 'base64')).toEqual(bytes)
  })

  it('refuses a printer download above the byte bound', async () => {
    const bytes = Buffer.alloc(MAX_PRINTER_DOWNLOAD_BYTES + 1, 7)
    for (const route of [() => body(bytes, bytes.length), () => body(bytes)]) {
      stubTransport({ '/server/files/gcodes/part.gcode': route })
      const channel = session({
        target: readsTarget(),
        actions: ['file_op'],
      })
      channel.list.receive(channel.request({ download: 'part.gcode' }))
      await channel.list.settled()
      expect(channel.answer()).toMatchObject({ ok: false, reason: 'offline' })
    }
  })

  it('serves a timelapse in chunks with its size and digest', async () => {
    const bytes = Buffer.alloc(40_000, 3)
    stubTransport({
      '/server/files/timelapse/part.mp4': () => body(bytes),
    })
    const channel = session({
      target: readsTarget(),
      actions: ['timelapse'],
    })
    const chunks: Buffer[] = []
    for (
      let offset = 0;
      offset < bytes.length;
      offset += TIMELAPSE_CHUNK_BYTES
    ) {
      channel.list.receive(
        channel.request({ timelapse: true, download: 'part.mp4', offset }),
      )
      await channel.list.settled()
      const answer = channel.last()
      expect(answer.ok).toBe(true)
      if (!answer.ok) return
      expect(answer.transfer?.size).toBe(bytes.length)
      expect(answer.transfer?.sha256).toBe(digest(bytes))
      chunks.push(Buffer.from(answer.download ?? '', 'base64'))
    }
    expect(Buffer.concat(chunks)).toEqual(bytes)
  })

  it('refuses a timelapse offset outside the file', async () => {
    const bytes = Buffer.alloc(1000, 3)
    stubTransport({
      '/server/files/timelapse/part.mp4': () => body(bytes),
    })
    const beyond = session({
      target: readsTarget(),
      actions: ['timelapse'],
    })
    beyond.list.receive(
      beyond.request({ timelapse: true, download: 'part.mp4', offset: 0 }),
    )
    await beyond.list.settled()
    beyond.list.receive(
      beyond.request({
        timelapse: true,
        download: 'part.mp4',
        offset: bytes.length + 1,
      }),
    )
    await beyond.list.settled()
    expect(beyond.last()).toMatchObject({ ok: false, reason: 'unsupported' })

    // A chunk that was never read cannot be served.
    const skipped = session({
      target: readsTarget(),
      actions: ['timelapse'],
    })
    skipped.list.receive(
      skipped.request({
        timelapse: true,
        download: 'part.mp4',
        offset: TIMELAPSE_CHUNK_BYTES,
      }),
    )
    await skipped.list.settled()
    expect(skipped.last()).toMatchObject({ ok: false, reason: 'unsupported' })
  })

  it('lists and reads the configuration of an authorised owner', async () => {
    const config = Buffer.from('[printer]\nmax_velocity: 100\n')
    stubTransport({
      '/server/files/list': () =>
        body(
          Buffer.from(
            JSON.stringify({
              result: [
                { path: 'printer.cfg', size: config.length },
                { path: 'printer.cfg.openfarm-1767225600000.bak', size: 1 },
                { path: '../escape.cfg', size: 1 },
              ],
            }),
          ),
        ),
      '/server/files/config/printer.cfg': () => body(config),
    })
    const listed = session({
      target: readsTarget(),
      actions: ['config_write'],
    })
    listed.list.receive(listed.request({ config: true }))
    await listed.list.settled()
    const names = listed.answer()
    expect(names.ok).toBe(true)
    if (!names.ok) return
    expect(names.files.map((file) => file.name)).toEqual(['printer.cfg'])

    const read = session({
      target: readsTarget(),
      actions: ['config_write'],
    })
    read.list.receive(read.request({ config: true, configPath: 'printer.cfg' }))
    await read.list.settled()
    const answer = read.answer()
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(Buffer.from(answer.download ?? '', 'base64')).toEqual(config)
    expect(answer.config?.sha256).toBe(digest(config))
    expect(answer.config?.size).toBe(config.length)
    expect(answer.config?.backups).toEqual([
      'printer.cfg.openfarm-1767225600000.bak',
    ])
  })

  it('refuses a configuration read for a role that may not write it', async () => {
    const channel = session({
      target: readsTarget(),
      actions: ['config_write'],
      role: 'viewer',
    })
    channel.list.receive(
      channel.request({ config: true, configPath: 'printer.cfg' }),
    )
    await channel.list.settled()
    expect(channel.answer()).toMatchObject({
      ok: false,
      reason: 'unauthorized',
    })
  })
})
