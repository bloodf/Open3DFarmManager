import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadMoonrakerFile } from '../../packages/connector/src/moonraker/upload.ts'

// In-process doubles only: no filesystem, socket or printer.
vi.mock('node:fs', () => ({ createReadStream: vi.fn() }))

const ORIGIN = 'http://printer.invalid'
const fetchDouble =
  vi.fn<(url: string, init: { body: Readable }) => Promise<Response>>()
const openDouble = vi.mocked(createReadStream)

const chunks = [Buffer.from('G28\n'), Buffer.from('G1 X1 ; ü\n')]
const content = Buffer.concat(chunks)

function source(stream: Readable) {
  openDouble.mockReturnValue(stream as ReturnType<typeof createReadStream>)
  return stream
}

/** Like fs: the failure surfaces on its own, whether or not anyone reads. */
function unopenable() {
  return source(
    new Readable({
      construct(done) {
        setImmediate(done, new Error('EACCES /private/spool/part.gcode'))
      },
      read() {},
    }),
  )
}

async function consume(body: Readable) {
  const sent: Buffer[] = []
  for await (const chunk of body) sent.push(Buffer.from(chunk))
  return Buffer.concat(sent).toString('utf8')
}

function stored(path: string, size = content.byteLength, status = 201) {
  return new Response(
    JSON.stringify({
      item: { root: 'gcodes', path, size },
      action: 'create_file',
    }),
    {
      status,
      headers: {
        location: `${ORIGIN}/server/files/gcodes/${encodeURIComponent(path)}`,
      },
    },
  )
}

const upload = (name: string) =>
  uploadMoonrakerFile({
    origin: ORIGIN,
    apiKey: 'secret-key',
    filePath: '/private/spool/part.gcode',
    name,
    signal: new AbortController().signal,
  })

const failedAs = (reason: string) => ({
  name: 'MoonrakerUploadError',
  reason,
  message: `Moonraker upload failed: ${reason}`,
})

beforeEach(() => {
  vi.stubGlobal('fetch', fetchDouble)
  source(Readable.from(chunks))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('filename admission', () => {
  // UTF-8 turns a lone surrogate into U+FFFD, so the printer would store
  // another name than the one asked for and no receipt could ever match it.
  it.each(['a\ud800.gcode', '\udc00.gcode', 'dir\udbff/a.gcode'])(
    'refuses the unencodable name %j before opening or sending',
    async (name) => {
      fetchDouble.mockImplementation(async (_url, init) => {
        await consume(init.body)
        return new Response(null, { status: 500 })
      })
      await expect(upload(name)).rejects.toMatchObject(failedAs('offline'))
      expect(openDouble).not.toHaveBeenCalled()
      expect(fetchDouble).not.toHaveBeenCalled()
    },
  )

  it('keeps a well-formed surrogate pair', async () => {
    let sent = ''
    fetchDouble.mockImplementation(async (_url, init) => {
      sent = await consume(init.body)
      return stored('peça 🧩.gcode')
    })
    await expect(upload('peça 🧩.gcode')).resolves.toBeUndefined()
    expect(sent).toContain('filename="peça 🧩.gcode"')
  })
})

describe('file source and digest', () => {
  it('checksums exactly the bytes streamed across chunks', async () => {
    let sent = ''
    fetchDouble.mockImplementation(async (_url, init) => {
      sent = await consume(init.body)
      return stored('a.gcode')
    })
    await expect(upload('a.gcode')).resolves.toBeUndefined()
    const digest = createHash('sha256').update(content).digest('hex')
    expect(sent).toContain(content.toString('utf8'))
    expect(sent).toContain(`name="checksum"\r\n\r\n${digest}\r\n`)
  })

  // The transport may still be connecting when the open fails.
  it('survives a source that fails before the transport reads it', async () => {
    const file = unopenable()
    fetchDouble.mockImplementation(async (_url, init) => {
      await new Promise((resolve) => file.once('close', resolve))
      await consume(init.body)
      return stored('a.gcode', 0)
    })
    await expect(upload('a.gcode')).rejects.toMatchObject(failedAs('offline'))
    expect(fetchDouble).toHaveBeenCalledTimes(1)
  })

  it('does not accept a receipt after the source fails mid-stream', async () => {
    source(
      Readable.from(
        (async function* () {
          yield chunks[0]
          throw new Error('EIO /private/spool/part.gcode')
        })(),
      ),
    )
    fetchDouble.mockImplementation(async (_url, init) => {
      await consume(init.body)
      return stored('a.gcode', chunks[0]!.byteLength)
    })
    await expect(upload('a.gcode')).rejects.toMatchObject(failedAs('offline'))
    expect(fetchDouble).toHaveBeenCalledTimes(1)
  })
})

describe('no fake success', () => {
  it('rejects a matching receipt sent before the body was consumed', async () => {
    fetchDouble.mockImplementation(async () => stored('a.gcode', 0))
    await expect(upload('a.gcode')).rejects.toMatchObject(failedAs('offline'))
    expect(fetchDouble).toHaveBeenCalledTimes(1)
  })

  it.each([
    [202, 'offline'],
    [401, 'unauthorized'],
    [500, 'offline'],
  ])(
    'ignores a success-shaped receipt on status %i',
    async (status, reason) => {
      fetchDouble.mockImplementation(async (_url, init) => {
        await consume(init.body)
        return stored('a.gcode', content.byteLength, status)
      })
      await expect(upload('a.gcode')).rejects.toMatchObject(failedAs(reason))
      expect(fetchDouble).toHaveBeenCalledTimes(1)
    },
  )

  it('reports a failed transport once, without its detail', async () => {
    fetchDouble.mockImplementation(async (_url, init) => {
      await consume(init.body)
      throw new TypeError('secret-key ECONNRESET /private/spool')
    })
    await expect(upload('a.gcode')).rejects.toMatchObject(failedAs('offline'))
    expect(fetchDouble).toHaveBeenCalledTimes(1)
  })
})
