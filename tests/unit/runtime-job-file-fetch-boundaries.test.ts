/**
 * Download, staging and cleanup boundaries of the job file fetch (#576, #668).
 * The HTTPS transport and the upload transport are in-process doubles: no
 * socket, no server, no simulator and no printer. Only the staged files under
 * a temporary directory touch the filesystem.
 */
import { createHash } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MAX_FILE_SIZE } from '../../packages/farm-protocol/src/file-transfer.ts'
import {
  fetchJobFile,
  JobFileError,
} from '../../packages/connector/src/runtime/job-file-fetch.ts'

type Reply = {
  status?: number
  headers?: Record<string, string>
  body?: Buffer | AsyncIterable<Buffer>
}

const doubles = vi.hoisted(() => ({
  requests: [] as { url: string; options: unknown }[],
  replies: [] as unknown[],
  uploads: [] as { filePath: string; name: string }[],
  starts: [] as string[],
  uploadImpl: undefined as
    undefined | ((input: { filePath: string; name: string }) => Promise<void>),
}))

// The upload transport never leaves the process: it records the staged path
// and the name the job asked for, and it can be told to fail.
vi.mock('../../packages/connector/src/runtime/file-upload.ts', () => ({
  // The moonraker backend accepts a gcode name; every other backend is
  // refused before any transfer, exactly as the real module does.
  supportsFileUpload: (target: { backend: string }) =>
    target.backend === 'moonraker',
  uploadFile: async (input: { filePath: string; name: string }) => {
    doubles.uploads.push(input)
    if (doubles.uploadImpl) await doubles.uploadImpl(input)
  },
}))

// The HTTPS client is replaced by a scripted reply: no socket is opened.
vi.mock('node:https', async (original) => {
  const actual = await original<typeof import('node:https')>()
  const { EventEmitter: Emitter } = await import('node:events')
  const { Readable: Body } = await import('node:stream')
  return {
    ...actual,
    get: (
      url: unknown,
      options: unknown,
      callback: (response: unknown) => void,
    ) => {
      const request = new Emitter() as EventEmitter & { destroy(): void }
      request.destroy = () => {}
      doubles.requests.push({ url: String(url), options })
      const reply = doubles.replies.shift() as Reply | Error | undefined
      const signal = (options as { signal?: AbortSignal }).signal
      queueMicrotask(() => {
        if (signal?.aborted) {
          request.emit('error', abortError())
          return
        }
        if (!reply) {
          request.emit('error', new Error('the fake transport has no reply'))
          return
        }
        if (reply instanceof Error) {
          request.emit('error', reply)
          return
        }
        const response = Body.from(
          reply.body instanceof Buffer ? [reply.body] : (reply.body ?? []),
        ) as Readable & {
          statusCode: number
          headers: Record<string, string>
        }
        response.statusCode = reply.status ?? 200
        response.headers = reply.headers ?? {}
        callback(response)
      })
      return request
    },
  }
})

function abortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

const body = Buffer.from('G28\n')
const digest = createHash('sha256').update(body).digest('hex')
const target = {
  backend: 'moonraker' as const,
  origin: 'http://printer.invalid',
}

let directory: string

beforeEach(async () => {
  doubles.requests.length = 0
  doubles.replies.length = 0
  doubles.uploads.length = 0
  doubles.starts.length = 0
  doubles.uploadImpl = undefined
  directory = await mkdtemp(join(tmpdir(), 'job-file-boundaries-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** The staged file names left in the job directory. */
async function staged(): Promise<string[]> {
  return readdir(directory)
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() > deadline) throw new Error('the staged file never appeared')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function input(
  over: {
    file_url?: string
    display_name?: string
    size_bytes?: number
    sha256?: string
    signal?: AbortSignal
    authorize?: () => boolean
    start?: () => Promise<void>
  } = {},
) {
  return {
    job: {
      file_url: over.file_url ?? 'https://93.184.216.34/job/file.gcode',
      sha256: over.sha256 ?? digest,
      size_bytes: over.size_bytes ?? body.length,
      display_name: over.display_name ?? 'part.gcode',
    },
    target,
    directory,
    signal: over.signal ?? new AbortController().signal,
    authorize: over.authorize ?? (() => true),
    start:
      over.start ??
      (async (name: string) => {
        doubles.starts.push(name)
      }),
  }
}

describe('a refused display name', () => {
  test.each([
    ['a parent directory', '../escape.gcode'],
    ['a nested path', 'nested/part.gcode'],
    ['a backslash', 'nested\\part.gcode'],
    ['a null byte', 'part\u0000.gcode'],
    ['a control character', 'part\n.gcode'],
    ['a bare parent reference', '..'],
  ])('with %s is refused before any transfer', async (_label, display_name) => {
    await expect(fetchJobFile(input({ display_name }))).rejects.toMatchObject({
      reason: 'unsupported',
    })
    expect(doubles.requests).toEqual([])
    expect(doubles.uploads).toEqual([])
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })
})

describe('a refused size', () => {
  test('above the transfer limit is refused before any transfer', async () => {
    await expect(
      fetchJobFile(input({ size_bytes: MAX_FILE_SIZE + 1 })),
    ).rejects.toMatchObject({ reason: 'too-large' })
    expect(doubles.requests).toEqual([])
    expect(doubles.uploads).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('a body above the declared size is refused and the partial file is removed', async () => {
    // The declared length lies: the streamed bytes are the bound.
    doubles.replies.push({
      headers: { 'content-length': '2' },
      body: Buffer.concat([body, Buffer.from('G29\n')]),
    })
    await expect(fetchJobFile(input())).rejects.toMatchObject({
      reason: 'too-large',
    })
    expect(doubles.uploads).toEqual([])
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })
})

describe('the staged file', () => {
  test('is owner-only, is not named after the job and does not outlive the upload', async () => {
    doubles.replies.push({ body })
    const seen: { names: string[]; mode: number }[] = []
    doubles.uploadImpl = async ({ filePath }) => {
      seen.push({
        names: await staged(),
        mode: (await stat(filePath)).mode & 0o777,
      })
    }
    await fetchJobFile(input())
    expect(seen).toHaveLength(1)
    const { names, mode } = seen[0]!
    expect(names).toHaveLength(1)
    expect(names[0]).not.toBe('part.gcode')
    expect(names[0]).not.toContain('part.gcode')
    expect(mode & 0o077).toBe(0)
    expect(doubles.starts).toEqual(['part.gcode'])
    expect(await staged()).toEqual([])
  })
})

describe('cancellation', () => {
  test('an abort during the transfer removes the partial staged file', async () => {
    const controller = new AbortController()
    let release = () => {}
    const stalled = new Promise<void>((resolve) => {
      release = resolve
    })
    doubles.replies.push({
      body: (async function* () {
        yield body
        await stalled
        yield Buffer.from('G29\n')
      })(),
    })
    const run = fetchJobFile(input({ signal: controller.signal }))
    await waitFor(async () => (await staged()).length === 1)
    const names = await staged()
    expect((await stat(join(directory, names[0]!))).size).toBe(body.length)
    controller.abort()
    release()
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(doubles.uploads).toEqual([])
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('an abort before the request never stages or uploads', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      fetchJobFile(input({ signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(doubles.uploads).toEqual([])
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })
})

describe('authority', () => {
  test('lost before the upload stops the transfer and removes the staged file', async () => {
    doubles.replies.push({ body })
    await expect(
      fetchJobFile(input({ authorize: () => false })),
    ).rejects.toThrow('unauthorized')
    expect(doubles.uploads).toEqual([])
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('revoked after the upload never starts', async () => {
    doubles.replies.push({ body })
    let allowed = true
    doubles.uploadImpl = async () => {
      allowed = false
    }
    await expect(
      fetchJobFile(input({ authorize: () => allowed })),
    ).rejects.toThrow('unauthorized')
    expect(doubles.uploads).toHaveLength(1)
    expect(doubles.starts).toEqual([])
    expect(await staged()).toEqual([])
  })
})

describe('the destination', () => {
  test('a redirect that cannot be parsed is a typed refusal', async () => {
    doubles.replies.push({
      status: 302,
      headers: { location: 'https://[not a host' },
    })
    await expect(fetchJobFile(input())).rejects.toMatchObject({
      reason: 'download-refused',
    })
    expect(doubles.requests).toHaveLength(1)
    expect(doubles.uploads).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('a file url that cannot be parsed is a typed refusal', async () => {
    await expect(
      fetchJobFile(input({ file_url: 'https://[not a host' })),
    ).rejects.toMatchObject({ reason: 'download-failed' })
    expect(doubles.requests).toEqual([])
    expect(doubles.uploads).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('a redirect that carries credentials is refused', async () => {
    doubles.replies.push({
      status: 302,
      headers: { location: 'https://user:secret@93.184.216.34/job' },
    })
    await expect(fetchJobFile(input())).rejects.toMatchObject({
      reason: 'download-failed',
    })
    expect(doubles.requests).toHaveLength(1)
    expect(doubles.uploads).toEqual([])
    expect(await staged()).toEqual([])
  })

  test('a redirect chain beyond the limit is refused', async () => {
    for (let index = 0; index < 8; index += 1)
      doubles.replies.push({
        status: 302,
        headers: { location: 'https://93.184.216.34/job/next.gcode' },
      })
    await expect(fetchJobFile(input())).rejects.toMatchObject({
      reason: 'download-refused',
    })
    expect(doubles.requests).toHaveLength(6)
    expect(doubles.uploads).toEqual([])
    expect(await staged()).toEqual([])
  })
})

describe('a failed start', () => {
  test('still removes the staged file', async () => {
    doubles.replies.push({ body })
    const lost = new Error('the start was not confirmed')
    await expect(
      fetchJobFile(input({ start: async () => Promise.reject(lost) })),
    ).rejects.toBe(lost)
    expect(doubles.uploads).toHaveLength(1)
    expect(await staged()).toEqual([])
  })
})

// The typed refusal is the contract the caller reads.
test('the refusal is a typed job file error', async () => {
  await expect(
    fetchJobFile(input({ display_name: '../x.gcode' })),
  ).rejects.toBeInstanceOf(JobFileError)
})
