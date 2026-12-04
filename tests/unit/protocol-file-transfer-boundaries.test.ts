import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FileReceiver } from '../../packages/connector/src/files/file-transfer.ts'
import { createFileUpload } from '../../packages/connector/src/runtime/file-upload.ts'
import {
  CHUNK_SIZE,
  MAX_FILE_SIZE,
  parseOffer,
} from '../../packages/farm-protocol/src/file-transfer.ts'

// In-memory staging double: the receiver never touches the real filesystem.
const staged = vi.hoisted(() => new Map<string, number[]>())
vi.mock('node:fs/promises', () => ({
  mkdir: async () => undefined,
  open: async (path: string) => {
    const content: number[] = []
    staged.set(path, content)
    return {
      async write(bytes: Uint8Array, offset: number, length: number) {
        content.push(...bytes.subarray(offset, offset + length))
        return { bytesWritten: length }
      },
      async close() {},
    }
  },
  unlink: async (path: string) => {
    if (!staged.delete(path)) throw new Error('ENOENT')
  },
}))
// Printer clients are replaced before import: nothing here can reach a network.
const forwarded = vi.hoisted(() => vi.fn())
vi.mock('../../packages/connector/src/moonraker/upload.ts', () => ({
  uploadMoonrakerFile: forwarded,
  MoonrakerUploadError: class extends Error {},
}))
vi.mock('../../packages/connector/src/creality/files.ts', () => ({}))
vi.mock('../../packages/connector/src/sdcp/files.ts', () => ({}))
vi.mock('../../packages/connector/src/sdcp/commands.ts', () => ({}))
vi.mock('../../packages/connector/src/control/printer-binding.ts', () => ({}))
vi.mock('../../packages/connector/src/phrozen/upload.ts', () => ({}))
vi.mock('../../packages/connector/src/anycubic/files.ts', () => ({}))
vi.mock('../../packages/connector/src/bambu/ftps.ts', () => ({}))
beforeEach(() => {
  staged.clear()
  forwarded.mockReset()
})

const payload = (size: number) =>
  Uint8Array.from({ length: size }, (_, index) => index % 251)
const digest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')
const offerFor = (bytes: Uint8Array) => ({
  type: 'offer',
  transfer_id: 'transfer-1',
  name: 'part.gcode',
  size: bytes.length,
  sha256: digest(bytes),
  printer_key: 'printer_1',
})
const base = offerFor(payload(4))
const config = { ...base, config: true, name: 'printer.cfg' }

describe('offer size, id and digest bounds', () => {
  it.each([
    ['print at one byte', { ...base, size: 1 }],
    ['print at the maximum', { ...base, size: MAX_FILE_SIZE }],
    ['empty config', { ...config, size: 0 }],
    ['config at its maximum', { ...config, size: 1024 * 1024 }],
    ['longest transfer id', { ...base, transfer_id: 'a'.repeat(64) }],
    ['longest printer key', { ...base, printer_key: 'a'.repeat(128) }],
  ])('accepts %s', (_, offer) => {
    expect(parseOffer(offer)).toEqual(offer)
  })

  it.each([
    ['empty print', { ...base, size: 0 }],
    ['negative config', { ...config, size: -1 }],
    ['config over its own maximum', { ...config, size: 1024 * 1024 + 1 }],
    ['fractional size', { ...base, size: 1.5 }],
    ['textual size', { ...base, size: '4' }],
    ['empty transfer id', { ...base, transfer_id: '' }],
    ['overlong transfer id', { ...base, transfer_id: 'a'.repeat(65) }],
    ['empty printer key', { ...base, printer_key: '' }],
    ['overlong printer key', { ...base, printer_key: 'a'.repeat(129) }],
    ['short digest', { ...base, sha256: 'a'.repeat(63) }],
    ['long digest', { ...base, sha256: 'a'.repeat(65) }],
    ['uppercase digest', { ...base, sha256: 'A'.repeat(64) }],
  ])('refuses %s', (_, offer) => {
    expect(() => parseOffer(offer)).toThrow('invalid_offer')
  })
})

describe('config and print offers cannot be crossed', () => {
  it.each([
    ['a config name without the config marker', { ...base, name: 'a.cfg' }],
    ['a print name with the config marker', { ...base, config: true }],
    ['a false config marker', { ...base, config: false }],
    ['an undefined config marker', { ...base, config: undefined }],
    ['a truthy config marker', { ...config, config: 1 }],
    ['a hidden config file', { ...config, name: '.printer.cfg' }],
    ['a config path', { ...config, name: 'dir/printer.cfg' }],
    ['dot segments in a print name', { ...base, name: 'a..b.gcode' }],
    ['an unknown claim', { ...base, role: 'owner' }],
    ['a missing printer key', { ...base, printer_key: undefined }],
  ])('refuses %s', (_, offer) => {
    expect(() => parseOffer(offer)).toThrow('invalid_offer')
  })
})

describe('staged chunk correlation', () => {
  const bytes = payload(CHUNK_SIZE + 1)
  const first = bytes.subarray(0, CHUNK_SIZE)
  const last = bytes.subarray(CHUNK_SIZE)
  const open = () => new FileReceiver('staging').offer(offerFor(bytes))

  it('stages an exact full chunk plus remainder and removes it', async () => {
    const session = await open()
    await session.chunk(0, first)
    await session.chunk(1, last)
    const file = await session.complete()
    expect(file.offer).toEqual(offerFor(bytes))
    await file.forward(async (path) =>
      expect(Uint8Array.from(staged.get(path)!)).toEqual(bytes),
    )
    expect(staged.size).toBe(0)
  })

  it.each([
    ['a replayed sequence', 0, last],
    ['a skipped sequence', 2, last],
    ['an empty chunk', 1, new Uint8Array(0)],
    ['bytes past the offered size', 1, payload(2)],
  ])('discards the transfer on %s', async (_, sequence, chunk) => {
    const session = await open()
    await session.chunk(0, first)
    await expect(session.chunk(sequence, chunk)).rejects.toThrow(
      'invalid_chunk',
    )
    expect(staged.size).toBe(0)
    // The refused session cannot be resumed with the correct chunk.
    await expect(session.chunk(1, last)).rejects.toThrow('closed')
    await expect(session.complete()).rejects.toThrow('closed')
  })

  it('refuses a chunk one byte over the bound before storing it', async () => {
    const session = await open()
    await expect(session.chunk(0, payload(CHUNK_SIZE + 1))).rejects.toThrow(
      'invalid_chunk',
    )
    expect(staged.size).toBe(0)
  })

  it('refuses completion short of the offered size', async () => {
    // The digest matches what arrived, so only the size can refuse it.
    const session = await new FileReceiver('staging').offer({
      ...offerFor(first),
      size: bytes.length,
    })
    await session.chunk(0, first)
    await expect(session.complete()).rejects.toThrow('integrity')
    expect(staged.size).toBe(0)
  })

  it('removes the staged file once when forwarding fails', async () => {
    const session = await open()
    await session.chunk(0, first)
    await session.chunk(1, last)
    const file = await session.complete()
    const consume = vi.fn(async () => {
      throw new Error('uncertain')
    })
    await expect(file.forward(consume)).rejects.toThrow('uncertain')
    expect(consume).toHaveBeenCalledTimes(1)
    expect(staged.size).toBe(0)
  })
})

describe('connector transfer dispatch', () => {
  const bytes = payload(4)
  const complete = JSON.stringify({ type: 'complete' })
  function frame(sequence: number, body: Uint8Array) {
    const wire = new Uint8Array(body.length + 4)
    new DataView(wire.buffer).setUint32(0, sequence)
    wire.set(body, 4)
    return wire
  }
  async function accepted(size = bytes.length) {
    const replies: unknown[] = []
    const handle = {
      current: {
        printer_key: 'printer_1',
        actions: ['start_print'],
        role: 'operator',
        transport_id: 'transport-1',
      },
    } as unknown as NonNullable<
      ReturnType<Parameters<typeof createFileUpload>[0]['admittedHandle']>
    >
    const upload = createFileUpload({
      directory: 'staging',
      targetFor: () => ({ backend: 'moonraker', origin: 'http://invalid' }),
      admittedHandle: () => handle,
      send: (wire) => replies.push(JSON.parse(wire)),
    })
    const deliver = async (raw: unknown) => {
      upload.receive(raw)
      await upload.settled()
    }
    await deliver(JSON.stringify({ ...offerFor(bytes), size }))
    expect(replies).toEqual([{ type: 'accept' }])
    return { upload, deliver, replies }
  }
  const failure = (reason: string) => ({
    type: 'result',
    transfer_id: 'transfer-1',
    ok: false,
    reason,
  })

  it('correlates the verified result with the offered transfer id', async () => {
    const { deliver, replies } = await accepted()
    await deliver(frame(0, bytes))
    await deliver(complete)
    expect(replies.slice(1)).toEqual([
      { type: 'ack' },
      { type: 'result', transfer_id: 'transfer-1', ok: true },
    ])
    expect(forwarded).toHaveBeenCalledTimes(1)
    expect(staged.size).toBe(0)
  })

  it('never forwards again after an uncertain outcome', async () => {
    forwarded.mockRejectedValue(new Error('socket hang up'))
    const { deliver, replies } = await accepted()
    await deliver(frame(0, bytes))
    await deliver(complete)
    expect(replies.at(-1)).toEqual(failure('offline'))

    await deliver(complete)
    await deliver(JSON.stringify(offerFor(bytes)))
    await deliver(frame(0, bytes))
    expect(forwarded).toHaveBeenCalledTimes(1)
    expect(
      replies.filter((reply) => (reply as { type: string }).type === 'accept'),
    ).toHaveLength(1)
    expect(staged.size).toBe(0)
  })

  it('accepts a binary frame carrying exactly one full chunk', async () => {
    const { upload, deliver, replies } = await accepted(CHUNK_SIZE)
    await deliver(frame(0, payload(CHUNK_SIZE)))
    expect(replies.at(-1)).toEqual({ type: 'ack' })
    await upload.close()
    expect(staged.size).toBe(0)
  })

  it.each([
    ['a header with no bytes', frame(0, new Uint8Array(0))],
    ['one byte over a full chunk', frame(0, payload(CHUNK_SIZE + 1))],
    ['a sequence that does not start at zero', frame(1, payload(4))],
  ])('discards the transfer on %s', async (_, wire) => {
    const { deliver, replies } = await accepted(CHUNK_SIZE * 2)
    await deliver(wire)
    expect(replies.at(-1)).toEqual(failure('invalid-transfer'))
    expect(staged.size).toBe(0)
    expect(forwarded).not.toHaveBeenCalled()
  })

  it('closes instead of racing two frames for the same sequence', async () => {
    const { upload, replies } = await accepted(8)
    upload.receive(frame(0, bytes))
    upload.receive(frame(0, bytes))
    await upload.settled()
    await upload.close()
    expect(replies).toEqual([{ type: 'accept' }])
    expect(staged.size).toBe(0)
    expect(forwarded).not.toHaveBeenCalled()
  })
})
