import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createThumbnailDownload,
  listMoonrakerFiles,
  type MoonrakerFilesClient,
} from '../../packages/connector/src/moonraker/files.ts'

const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const thumbnails = [{ relative_path: '.thumbs/part.png', size: 8 }]
const part = { path: 'part.gcode', size: 1, modified: 1 }

type Call = [method: string, params: object]

/** In-process Moonraker answering the listing and per-file metadata calls. */
function fake(input: {
  listing: unknown
  metadata?: unknown
  download?: () => Promise<Response>
}) {
  const calls: Call[] = []
  const downloads: string[] = []
  const client: MoonrakerFilesClient = {
    async request(method, params) {
      calls.push([method, params])
      return method === 'server.files.metadata'
        ? 'metadata' in input
          ? input.metadata
          : {}
        : input.listing
    },
    ...(input.download
      ? {
          downloadThumbnail: (path: string) => {
            downloads.push(path)
            return input.download!()
          },
        }
      : {}),
  }
  const metadataFor = () =>
    calls
      .filter(([method]) => method === 'server.files.metadata')
      .map(([, params]) => (params as { filename: string }).filename)
  return { client, calls, downloads, metadataFor }
}

/** A pulled body that records how far it was read and whether it was cancelled. */
function trackedBody(chunks: Uint8Array[], status = 200) {
  const seen = { pulls: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[seen.pulls++]
        if (chunk) controller.enqueue(chunk)
        else controller.close()
      },
      cancel() {
        seen.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  return { seen, response: new Response(body, { status }) }
}

function png(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  bytes.set(signature)
  return bytes
}

describe('Moonraker listing paths', () => {
  const escaping = [
    '..',
    '.',
    '../config/printer.cfg',
    '/etc/part.gcode',
    'folder/../../part.gcode',
    './part.gcode',
    'folder//part.gcode',
    'folder/',
    'folder\\..\\part.gcode',
    '.\u0000./part.gcode',
    'folder/\u0001/part.gcode',
    `${'x'.repeat(300)}/../part.gcode`,
  ]

  it.each([true, false])(
    'omits root entries that escape gcodes and never asks for them (metadata: %s)',
    async (metadata) => {
      const printer = fake({
        listing: [
          ...escaping.map((path) => ({ path, size: 1, modified: 9 })),
          part,
        ],
      })
      await expect(
        listMoonrakerFiles(printer.client, { limit: 200, metadata }),
      ).resolves.toEqual([{ name: 'part.gcode', size: 1, modified: 1 }])
      expect(printer.metadataFor()).toEqual(metadata ? ['part.gcode'] : [])
    },
  )

  it('does not let an escaping entry take the place of a real file', async () => {
    const printer = fake({
      listing: [{ path: '../newer.gcode', size: 1, modified: 2 }, part],
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 1, metadata: false }),
    ).resolves.toEqual([{ name: 'part.gcode', size: 1, modified: 1 }])
  })

  it('keeps names that only look like encoded or dotted segments', async () => {
    const names = ['..part.gcode', '.hidden/part...gcode', '100%2e.gcode']
    const printer = fake({
      listing: names.map((path, index) => ({
        path,
        size: 1,
        modified: names.length - index,
      })),
    })
    const files = await listMoonrakerFiles(printer.client, {
      limit: 200,
      metadata: false,
    })
    expect(files.map(({ name }) => name)).toEqual(names)
  })

  it.each([
    '..',
    '../config',
    '/gcodes',
    'parts/',
    'parts/..',
    'parts\\old',
    'parts%2f..',
    'C:parts',
    ' parts',
  ])('refuses directory %j before any request', async (directory) => {
    const printer = fake({ listing: { dirs: [], files: [] } })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 200, directory }),
    ).rejects.toThrow()
    expect(printer.calls).toEqual([])
  })

  it('omits unsafe directory entries and prefixes the safe ones', async () => {
    const entry = { size: 1, modified: 1 }
    const unsafe = ['..', '.', '', 'a/b', 'a\\b', '%2e%2e', 'a\u0000', ' a']
    const printer = fake({
      listing: {
        dirs: [...unsafe, 'old'].map((dirname) => ({ ...entry, dirname })),
        files: [...unsafe, 'part.gcode'].map((filename) => ({
          ...entry,
          filename,
        })),
      },
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 200, directory: 'parts' }),
    ).resolves.toEqual([
      { ...entry, name: 'parts/old', directory: true },
      { ...entry, name: 'parts/part.gcode' },
    ])
    expect(printer.calls[0]).toEqual([
      'server.files.get_directory',
      { path: 'gcodes/parts' },
    ])
    expect(printer.metadataFor()).toEqual(['parts/part.gcode'])
  })
})

describe('Moonraker listing sizes, times and limits', () => {
  const invalid = [-1, Number.NaN, Number.POSITIVE_INFINITY, '1', null]
  const broken = invalid.flatMap((value) => [
    { size: value, modified: 1 },
    { size: 1, modified: value },
  ])

  it('skips root entries with a malformed size or time', async () => {
    const printer = fake({
      listing: [
        null,
        'part.gcode',
        { path: 'no-size', modified: 1 },
        { path: 'no-time', size: 1 },
        ...broken.map((entry) => ({ ...entry, path: 'broken.gcode' })),
        part,
      ],
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 200 }),
    ).resolves.toEqual([{ name: 'part.gcode', size: 1, modified: 1 }])
    expect(printer.metadataFor()).toEqual(['part.gcode'])
  })

  it.each(broken)(
    'refuses a directory listing holding a malformed entry: %j',
    async (entry) => {
      for (const listing of [
        { dirs: [{ ...entry, dirname: 'old' }], files: [] },
        { dirs: [], files: [{ ...entry, filename: 'part.gcode' }] },
      ]) {
        const printer = fake({ listing })
        await expect(
          listMoonrakerFiles(printer.client, { limit: 200, directory: '' }),
        ).rejects.toThrow()
        expect(printer.metadataFor()).toEqual([])
      }
    },
  )

  it.each([null, {}, 'part.gcode', { files: [part] }])(
    'refuses a root listing that is not a list: %j',
    async (listing) => {
      await expect(
        listMoonrakerFiles(fake({ listing }).client, { limit: 200 }),
      ).rejects.toThrow('Invalid Moonraker file list')
    },
  )

  it.each([
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    [-1, 0],
    [0.9, 0],
    [2.9, 2],
  ])('applies limit %s as %s entries', async (limit, count) => {
    const printer = fake({
      listing: [3, 2, 1].map((modified) => ({ ...part, modified })),
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit }),
    ).resolves.toHaveLength(count)
    expect(printer.metadataFor()).toHaveLength(count)
  })

  it('counts folders against the limit before files', async () => {
    const printer = fake({
      listing: {
        dirs: ['a', 'b', 'c'].map((dirname) => ({
          dirname,
          size: 0,
          modified: 0,
        })),
        files: [{ filename: 'part.gcode', size: 1, modified: 1 }],
      },
    })
    const files = await listMoonrakerFiles(printer.client, {
      limit: 2,
      directory: '',
    })
    expect(files.map(({ name }) => name)).toEqual(['a', 'b'])
    expect(printer.metadataFor()).toEqual([])
  })
})

describe('Moonraker metadata and thumbnail failures', () => {
  const bare = { name: 'part.gcode', size: 1, modified: 1 }

  it.each([
    null,
    'metadata',
    { estimated_time: -1, thumbnails },
    { estimated_time: Number.NaN, thumbnails },
    { estimated_time: Number.POSITIVE_INFINITY, thumbnails },
    { estimated_time: '42', thumbnails },
    ...[0, -1, 1.5, '8'].map((size) => ({
      estimated_time: 42,
      thumbnails: [{ ...thumbnails[0], size }],
    })),
  ])('presents only listing fields for metadata %j', async (metadata) => {
    const printer = fake({
      listing: [part],
      metadata,
      download: async () => new Response(png(8)),
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 1 }),
    ).resolves.toEqual([bare])
    expect(printer.downloads).toEqual([])
  })

  it.each([
    [
      'a rejected download',
      async () => {
        throw Error('unreachable')
      },
    ],
    ['an empty body', async () => new Response(null)],
    [
      'a broken stream',
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(Error('reset'))
            },
          }),
        ),
    ],
    ['a truncated signature', async () => new Response(png(8).slice(0, 7))],
  ])('keeps the file and its time after %s', async (_label, download) => {
    const printer = fake({
      listing: [part],
      metadata: { estimated_time: 42, thumbnails },
      download,
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 1 }),
    ).resolves.toEqual([{ ...bare, estimatedTime: 42 }])
    expect(printer.downloads).toEqual(['gcodes/.thumbs/part.png'])
  })

  it('cancels the body of an unsuccessful download without reading it', async () => {
    const body = trackedBody([png(8)], 404)
    const printer = fake({
      listing: [part],
      metadata: { thumbnails },
      download: async () => body.response,
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 1 }),
    ).resolves.toEqual([bare])
    expect(body.seen).toEqual({ pulls: 0, cancelled: true })
  })

  it('stops reading and cancels once the streamed image passes 64 KiB', async () => {
    const body = trackedBody([
      png(32768),
      new Uint8Array(32768),
      new Uint8Array(1),
      new Uint8Array(32768),
    ])
    const printer = fake({
      listing: [part],
      metadata: { thumbnails },
      download: async () => body.response,
    })
    await expect(
      listMoonrakerFiles(printer.client, { limit: 1 }),
    ).resolves.toEqual([bare])
    expect(body.seen).toEqual({ pulls: 3, cancelled: true })
  })

  it('accepts a streamed image of exactly 64 KiB', async () => {
    const image = png(65536)
    const body = trackedBody([image.slice(0, 5), image.slice(5)])
    const printer = fake({
      listing: [part],
      metadata: { thumbnails: [{ ...thumbnails[0], size: 65536 }] },
      download: async () => body.response,
    })
    const [file] = await listMoonrakerFiles(printer.client, { limit: 1 })
    expect(file?.thumbnail).toBe(Buffer.from(image).toString('base64'))
  })
})

describe('Moonraker thumbnail download boundary', () => {
  const limits = {
    maxMessageBytes: 262144,
    connectTimeoutMs: 1000,
    requestTimeoutMs: 1000,
    staleAfterMs: 1000,
    reconnectMinMs: 100,
    reconnectMaxMs: 1000,
  }
  const download = (origin: string) =>
    createThumbnailDownload({
      origin,
      limits,
      signal: new AbortController().signal,
    })
  const transport = () => {
    const fetched = vi.fn(
      async (_url: URL, _init: RequestInit) => new Response(null),
    )
    vi.stubGlobal('fetch', fetched)
    return fetched
  }

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    'ftp://printer.invalid',
    'file:///',
    'http://user@printer.invalid',
    'http://:secret@printer.invalid',
    'http://printer.invalid/proxy',
    'http://printer.invalid/?target=other',
    'http://printer.invalid/#other',
  ])('refuses origin %s without a request', async (origin) => {
    const fetched = transport()
    await expect(download(origin)('gcodes/part.png')).rejects.toThrow(
      'Invalid thumbnail origin',
    )
    expect(fetched).not.toHaveBeenCalled()
  })

  it.each([
    'config/printer.cfg',
    'gcodes',
    'gcodes/',
    '/gcodes/part.png',
    'http://other.invalid/part.png',
    'timelapse/../config/printer.cfg',
  ])('refuses path %s without a request', async (path) => {
    const fetched = transport()
    await expect(download('http://printer.invalid')(path)).rejects.toThrow(
      'Invalid thumbnail path',
    )
    expect(fetched).not.toHaveBeenCalled()
  })

  it('refuses redirects and ambient credentials on the configured origin', async () => {
    const fetched = transport()
    await download('http://printer.invalid')('gcodes/part.png')
    expect(fetched).toHaveBeenCalledTimes(1)
    const [url, init] = fetched.mock.calls[0]!
    expect(url.href).toBe('http://printer.invalid/server/files/gcodes/part.png')
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
})
