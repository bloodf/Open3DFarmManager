// SPDX-License-Identifier: AGPL-3.0-or-later
// Boundaries of the Moonraker webcam snapshot reader: a partial, malformed or
// failed response never becomes an observed frame. The transport, clock and
// timer are in-process doubles; no socket is opened and no camera is contacted.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  createMoonrakerSnapshotSource,
  SNAPSHOT_INTERVAL_MS,
  SNAPSHOT_MAX_BYTES,
} from '../../packages/connector/src/moonraker/snapshot.ts'

const clock = vi.hoisted(() => ({ now: 0 }))
vi.mock('node:timers/promises', () => ({
  async setTimeout(
    ms: number,
    _value: unknown,
    options: { signal: AbortSignal },
  ) {
    options.signal.throwIfAborted()
    clock.now += ms
  },
}))

const fetchDouble =
  vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

beforeEach(() => {
  clock.now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
  fetchDouble.mockReset()
  vi.stubGlobal('fetch', fetchDouble)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SOI = [0xff, 0xd8]
const EOI = [0xff, 0xd9]
function segment(marker: number, payload: number[]) {
  const size = payload.length + 2
  return [0xff, marker, size >> 8, size & 0xff, ...payload]
}
const frameHeader = (height: number, width: number, marker = 0xc0) =>
  segment(marker, [8, 0, height, 0, width, 1, 1, 0x11, 0])
const scanHeader = segment(0xda, [1, 1, 0, 0, 0x3f, 0])
const jpegOf = (...parts: number[][]) => Buffer.from(parts.flat())
const complete = jpegOf(SOI, frameHeader(2, 3), scanHeader, [0x12, 0x34], EOI)

/** A framing-valid JPEG of exactly `length` bytes. */
function sizedJpeg(length: number) {
  const jpeg = Buffer.alloc(length, 0x11)
  const head = jpegOf(SOI, frameHeader(2, 3), scanHeader)
  head.copy(jpeg)
  Buffer.from(EOI).copy(jpeg, length - 2)
  return jpeg
}

function bodyOf(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

function reply(
  body: ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = { 'content-type': 'image/jpeg' },
  status = 200,
) {
  return new Response(body, { status, headers })
}

const respond = (bytes: Buffer) =>
  fetchDouble.mockImplementationOnce(async () => reply(bodyOf(bytes)))

const source = () =>
  createMoonrakerSnapshotSource({
    webcamOrigin: 'http://camera.invalid',
    snapshotUrl: '/webcam/?action=snapshot',
  })
const live = () => new AbortController().signal
const transportSignal = (call = 0) => fetchDouble.mock.calls[call]![1].signal!

test('returns a complete frame byte for byte across arbitrary chunk splits', async () => {
  fetchDouble.mockImplementationOnce(async () =>
    reply(
      bodyOf(
        complete.subarray(0, 1),
        complete.subarray(1, 7),
        complete.subarray(7),
      ),
      { 'content-type': 'Image/JPEG ; charset=binary' },
    ),
  )
  await expect(source().read(live())).resolves.toEqual(complete)
  expect(fetchDouble).toHaveBeenCalledTimes(1)
  expect(fetchDouble.mock.calls[0]![0]).toBe(
    'http://camera.invalid/webcam/?action=snapshot',
  )
  expect(fetchDouble.mock.calls[0]![1].redirect).toBe('error')
  expect(transportSignal().aborted).toBe(true)
})

test.each([0xc1, 0xc2])('accepts frame header marker %i', async (marker) => {
  const jpeg = jpegOf(SOI, frameHeader(2, 3, marker), scanHeader, [1], EOI)
  respond(jpeg)
  await expect(source().read(live())).resolves.toEqual(jpeg)
})

describe('partial or malformed frames are not observations', () => {
  test.each([
    ['an empty body', Buffer.alloc(0)],
    ['only the start marker', jpegOf(SOI)],
    ['no image segments', jpegOf(SOI, EOI)],
    ['a missing end marker', complete.subarray(0, complete.length - 2)],
    ['a half end marker', complete.subarray(0, complete.length - 1)],
    ['a missing start marker', complete.subarray(2)],
    ['bytes after the end marker', jpegOf([...complete], [0])],
    ['no frame header', jpegOf(SOI, scanHeader, [1], EOI)],
    [
      'only a Huffman table where the frame header belongs',
      jpegOf(SOI, frameHeader(2, 3, 0xc4), scanHeader, [1], EOI),
    ],
    ['no scan', jpegOf(SOI, frameHeader(2, 3), EOI)],
    ['an empty scan', jpegOf(SOI, frameHeader(2, 3), scanHeader, EOI)],
    ['zero height', jpegOf(SOI, frameHeader(0, 3), scanHeader, [1], EOI)],
    ['zero width', jpegOf(SOI, frameHeader(2, 0), scanHeader, [1], EOI)],
    [
      'a truncated frame header',
      jpegOf(SOI, segment(0xc0, [8, 0, 2, 0, 3]), scanHeader, [1], EOI),
    ],
    [
      'a truncated scan header',
      jpegOf(SOI, frameHeader(2, 3), segment(0xda, [1, 1, 0]), [1], EOI),
    ],
    [
      'a segment length past the end',
      jpegOf(SOI, [0xff, 0xe0, 0xff, 0xff], EOI),
    ],
    [
      'a segment length below its own size field',
      jpegOf(SOI, [0xff, 0xe0, 0, 1], frameHeader(2, 3), scanHeader, [1], EOI),
    ],
    [
      'garbage between segments',
      jpegOf(SOI, frameHeader(2, 3), [0], scanHeader, [1], EOI),
    ],
  ])('rejects %s', async (_name, bytes) => {
    respond(Buffer.from(bytes))
    await expect(source().read(live())).rejects.toThrow('Snapshot is not JPEG')
  })
})

describe('an unusable response is rejected even with a complete frame body', () => {
  const type = { 'content-type': 'image/jpeg' }
  test.each([
    ['status 404', 404, type, 'Snapshot unavailable'],
    ['status 503', 503, type, 'Snapshot unavailable'],
    ['no content type', 200, {}, 'Snapshot is not JPEG'],
    [
      'a multipart stream',
      200,
      { 'content-type': 'multipart/x-mixed-replace; boundary=frame' },
      'Snapshot is not JPEG',
    ],
    [
      'a negative length',
      200,
      { ...type, 'content-length': '-1' },
      'Snapshot too large',
    ],
    [
      'an exponent length',
      200,
      { ...type, 'content-length': '1e3' },
      'Snapshot too large',
    ],
    [
      'repeated lengths',
      200,
      { ...type, 'content-length': '12, 12' },
      'Snapshot too large',
    ],
  ])('rejects %s', async (_name, status, headers, message) => {
    fetchDouble.mockImplementationOnce(async () =>
      reply(bodyOf(complete), headers as Record<string, string>, status),
    )
    await expect(source().read(live())).rejects.toThrow(message)
    expect(transportSignal().aborted).toBe(true)
  })

  test('rejects a response without a body', async () => {
    fetchDouble.mockImplementationOnce(async () => reply(null))
    await expect(source().read(live())).rejects.toThrow('Snapshot unavailable')
  })
})

test('accepts a frame of exactly the byte limit and rejects one byte more', async () => {
  const largest = sizedJpeg(SNAPSHOT_MAX_BYTES)
  fetchDouble.mockImplementationOnce(async () =>
    reply(bodyOf(largest), {
      'content-type': 'image/jpeg',
      'content-length': String(SNAPSHOT_MAX_BYTES),
    }),
  )
  const reader = source()
  const accepted = await reader.read(live())
  expect(accepted.equals(largest)).toBe(true)

  clock.now += SNAPSHOT_INTERVAL_MS
  const oversize = sizedJpeg(SNAPSHOT_MAX_BYTES + 1)
  fetchDouble.mockImplementationOnce(async () =>
    reply(
      bodyOf(
        oversize.subarray(0, SNAPSHOT_MAX_BYTES),
        oversize.subarray(SNAPSHOT_MAX_BYTES),
      ),
    ),
  )
  await expect(reader.read(live())).rejects.toThrow('Snapshot too large')
})

test('a broken body yields no partial frame and leaves nothing for the next read', async () => {
  let pulls = 0
  fetchDouble.mockImplementationOnce(async () =>
    reply(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls++ === 0) controller.enqueue(complete.subarray(0, 9))
          else controller.error(Error('connection reset'))
        },
      }),
    ),
  )
  const reader = source()
  await expect(reader.read(live())).rejects.toThrow('connection reset')

  // A failure still spends the interval: no immediate retry reaches the camera.
  clock.now += SNAPSHOT_INTERVAL_MS - 1
  await expect(reader.read(live())).rejects.toThrow('Snapshot rate limit')
  expect(fetchDouble).toHaveBeenCalledTimes(1)

  clock.now += 1
  respond(complete)
  await expect(reader.read(live())).resolves.toEqual(complete)
})

test('caller abort during the body rejects the read and releases the reader', async () => {
  let started!: () => void
  const reading = new Promise<void>((resolve) => (started = resolve))
  fetchDouble.mockImplementationOnce(async (_url, init) =>
    reply(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(complete.subarray(0, 9))
          init.signal!.addEventListener('abort', () =>
            controller.error(init.signal!.reason),
          )
          started()
        },
      }),
    ),
  )
  const reader = source()
  const caller = new AbortController()
  const pending = reader.read(caller.signal)
  const rejected = expect(pending).rejects.toThrow('viewer left')
  await reading

  // Even once the interval has passed, only one request is in flight.
  clock.now += SNAPSHOT_INTERVAL_MS * 2
  await expect(reader.read(live())).rejects.toThrow('Snapshot rate limit')
  expect(fetchDouble).toHaveBeenCalledTimes(1)

  caller.abort(Error('viewer left'))
  await rejected
  respond(complete)
  await expect(reader.read(live())).resolves.toEqual(complete)
})

test('an already aborted read sends nothing and does not spend the interval', async () => {
  const reader = source()
  await expect(reader.read(AbortSignal.abort())).rejects.toThrow()
  expect(fetchDouble).not.toHaveBeenCalled()
  respond(complete)
  await expect(reader.read(live())).resolves.toEqual(complete)
})

test('a stream ends on the first failure without repeating the last frame', async () => {
  const requestedAt: number[] = []
  fetchDouble
    .mockImplementationOnce(async () => {
      requestedAt.push(clock.now)
      return reply(bodyOf(complete))
    })
    .mockImplementationOnce(async () => {
      requestedAt.push(clock.now)
      return reply(bodyOf(complete.subarray(0, 9)))
    })
  const frames = source().stream(live())
  await expect(frames.next()).resolves.toEqual({ done: false, value: complete })
  await expect(frames.next()).rejects.toThrow('Snapshot is not JPEG')
  await expect(frames.next()).resolves.toEqual({
    done: true,
    value: undefined,
  })
  expect(requestedAt).toEqual([10_000, 10_000 + SNAPSHOT_INTERVAL_MS])
  expect(fetchDouble).toHaveBeenCalledTimes(2)
})

test('an aborted stream finishes without contacting the camera', async () => {
  const frames = source().stream(AbortSignal.abort())
  await expect(frames.next()).resolves.toEqual({
    done: true,
    value: undefined,
  })
  expect(fetchDouble).not.toHaveBeenCalled()
})
