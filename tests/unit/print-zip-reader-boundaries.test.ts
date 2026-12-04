import { describe, expect, it } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import {
  bufferSource,
  DEFAULT_ZIP_LIMITS,
  ZipArchive,
  ZipError,
  type ZipErrorCode,
  type ZipLimits,
  type ZipSource,
} from '../../packages/shared/src/print-file/zip.ts'

// Everything here is built and read in memory: no filesystem, no extraction.

const PAYLOAD = Buffer.from('payload payload payload')
const NAME = 'a.txt'

interface Spec {
  name?: string | Buffer
  data?: Buffer
  /** Raw entry bytes, when they must not be the honest encoding of data. */
  body?: Buffer
  method?: number
  crc?: number
  size?: number
}

/** One-entry archive plus the offsets of its records, for targeted damage. */
function build(spec: Spec = {}) {
  const data = spec.data ?? PAYLOAD
  const method = spec.method ?? 8
  const body = spec.body ?? (method === 8 ? deflateRawSync(data) : data)
  const name = Buffer.from(spec.name ?? NAME)
  const crc = spec.crc ?? crc32(data)
  const size = spec.size ?? data.length
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(size, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(size, 24)
  central.writeUInt16LE(name.length, 28)
  const centralAt = local.length + name.length + body.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length + name.length, 12)
  eocd.writeUInt32LE(centralAt, 16)
  const zip = Buffer.concat([local, name, body, central, name, eocd])
  return { zip, central: centralAt, eocd: zip.length - eocd.length }
}

async function code(promise: Promise<unknown>): Promise<ZipErrorCode> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ZipError)
  return (error as ZipError).code
}

const open = (zip: Buffer, limits: Partial<ZipLimits> = {}) =>
  ZipArchive.open(bufferSource(zip), limits)

/** In-memory source that records which ranges the reader asked for. */
function recordingSource(zip: Buffer) {
  const reads: Array<[number, number]> = []
  const source: ZipSource = {
    size: zip.length,
    read: async (offset, length) => {
      reads.push([offset, length])
      return zip.subarray(offset, offset + length)
    },
  }
  return { source, reads }
}

type Built = ReturnType<typeof build>

describe('ZIP central directory refusal', () => {
  const damaged: Array<
    [string, ZipErrorCode, (archive: Built) => void, Spec?]
  > = [
    [
      'a wrong record signature',
      'central-directory-invalid',
      ({ zip, central }) => zip.writeUInt32LE(0, central),
    ],
    [
      'more entries announced than recorded',
      'central-directory-invalid',
      ({ zip, eocd }) => {
        zip.writeUInt16LE(2, eocd + 8)
        zip.writeUInt16LE(2, eocd + 10)
      },
    ],
    [
      'a name running past the directory',
      'central-directory-invalid',
      ({ zip, central }) => zip.writeUInt16LE(200, central + 28),
    ],
    [
      'an extra field running past the directory',
      'central-directory-invalid',
      ({ zip, central }) => zip.writeUInt16LE(1, central + 30),
    ],
    [
      'a comment running past the directory',
      'central-directory-invalid',
      ({ zip, central }) => zip.writeUInt16LE(1, central + 32),
    ],
    [
      'a directory overlapping the end record',
      'central-directory-invalid',
      ({ zip, eocd }) =>
        zip.writeUInt32LE(zip.readUInt32LE(eocd + 12) + 1, eocd + 12),
    ],
    [
      'a directory size over the fixed ceiling',
      'central-directory-too-large',
      ({ zip, eocd }) => zip.writeUInt32LE(4 * 1024 * 1024 + 1, eocd + 12),
    ],
    [
      'a local offset inside the directory',
      'central-directory-invalid',
      ({ zip, central }) => zip.writeUInt32LE(central - 29, central + 42),
    ],
    [
      'a ZIP64 compressed size marker',
      'zip64-unsupported',
      ({ zip, central }) => zip.writeUInt32LE(0xffffffff, central + 20),
    ],
    [
      'a ZIP64 inflated size marker',
      'zip64-unsupported',
      ({ zip, central }) => zip.writeUInt32LE(0xffffffff, central + 24),
    ],
    [
      'a ZIP64 local offset marker',
      'zip64-unsupported',
      ({ zip, central }) => zip.writeUInt32LE(0xffffffff, central + 42),
    ],
    [
      'an unknown compression method',
      'unsupported-method',
      ({ zip, central }) => zip.writeUInt16LE(12, central + 10),
    ],
    [
      'inconsistent stored sizes',
      'size-mismatch',
      ({ zip, central }) => zip.writeUInt32LE(1, central + 24),
      { method: 0 },
    ],
    [
      'a name that is not UTF-8',
      'invalid-name',
      () => {},
      { name: Buffer.from([0xc3, 0x28]) },
    ],
    ['a directory carrying data', 'invalid-name', () => {}, { name: 'dir/' }],
  ]

  it.each(damaged)(
    'refuses %s before touching entry data',
    async (_label, expected, damage, spec) => {
      const archive = build(spec)
      damage(archive)
      const { source, reads } = recordingSource(archive.zip)
      expect(await code(ZipArchive.open(source))).toBe(expected)
      // Only the end-of-file window and, at most, the central directory.
      expect(reads[0]).toEqual([0, archive.zip.length])
      expect(reads.slice(1).map(([offset]) => offset)).toEqual(
        reads.length > 1 ? [archive.central] : [],
      )
    },
  )

  it('refuses a source that returns fewer bytes than asked', async () => {
    const { zip } = build()
    expect(
      await code(
        ZipArchive.open({
          size: zip.length,
          read: async (offset, length) =>
            zip.subarray(offset, offset + length - 1),
        }),
      ),
    ).toBe('truncated')
  })

  it.each([-1, 21, 22.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'refuses a source size of %s without reading',
    async (size) => {
      let reads = 0
      expect(
        await code(
          ZipArchive.open({
            size,
            read: async () => {
              reads++
              return new Uint8Array()
            },
          }),
        ),
      ).toBe('not-zip')
      expect(reads).toBe(0)
    },
  )
})

describe('ZIP entry data refusal', () => {
  const both = async (zip: Buffer) => {
    const archive = await open(zip)
    return [
      await code(archive.read(NAME)),
      await code(archive.scan(NAME, 8, 8)),
    ]
  }

  it.each([
    ['a missing local signature', 'local-header-mismatch', 0, 0],
    ['a local name running past the file', 'truncated', 26, 0xffff],
    ['data pushed into the central directory', 'truncated', 28, 1],
  ] as const)('refuses %s', async (_label, expected, at, value) => {
    const { zip } = build()
    zip.writeUInt16LE(value, at)
    expect(await both(zip)).toEqual([expected, expected])
  })

  it.each([
    ['stored', 0],
    ['deflated', 8],
  ])('refuses a wrong CRC on a %s entry', async (_label, method) => {
    const { zip } = build({ method, crc: (crc32(PAYLOAD) ^ 1) >>> 0 })
    expect(await both(zip)).toEqual(['crc-mismatch', 'crc-mismatch'])
  })

  it('refuses a deflate stream that is cut short', async () => {
    const { zip } = build({ body: deflateRawSync(PAYLOAD).subarray(0, -3) })
    expect(await both(zip)).toEqual(['corrupt-entry', 'corrupt-entry'])
  })

  it('refuses an entry that inflates to less than it declares', async () => {
    const { zip } = build({ size: PAYLOAD.length + 1 })
    expect(await both(zip)).toEqual(['size-mismatch', 'size-mismatch'])
  })

  it('refuses an entry that inflates one byte past what it declares', async () => {
    const { zip } = build({ size: PAYLOAD.length - 1 })
    expect(await both(zip)).toEqual(['size-mismatch', 'size-mismatch'])
  })

  // A declared size of zero must not skip the check of the stored stream.
  it.each([
    ['one byte', Buffer.from('x')],
    ['several bytes', PAYLOAD],
  ])(
    'refuses an entry declared empty that inflates to %s',
    async (_label, hidden) => {
      const { zip } = build({ body: deflateRawSync(hidden), size: 0, crc: 0 })
      expect(await both(zip)).toEqual(['size-mismatch', 'size-mismatch'])
    },
  )

  it('refuses an entry declared empty whose stream is corrupt', async () => {
    const { zip } = build({
      body: Buffer.from([0xff, 0xff, 0xff]),
      size: 0,
      crc: 0,
    })
    expect(await both(zip)).toEqual(['corrupt-entry', 'corrupt-entry'])
  })

  it('refuses a declared-empty entry with a non-zero CRC', async () => {
    const { zip } = build({ data: Buffer.alloc(0), crc: 1 })
    expect(await both(zip)).toEqual(['crc-mismatch', 'crc-mismatch'])
  })

  it('still reads an honest deflated empty entry', async () => {
    const archive = await open(build({ data: Buffer.alloc(0) }).zip)
    expect((await archive.read(NAME)).length).toBe(0)
    expect((await archive.scan(NAME, 8, 8)).size).toBe(0)
  })
})

describe('ZIP decompression ceilings', () => {
  it('keeps the default limits', () => {
    expect(DEFAULT_ZIP_LIMITS).toEqual({
      maxEntries: 1024,
      maxNameLength: 255,
      maxEntryBytes: 64 * 1024 * 1024,
      maxScanEntryBytes: 1024 * 1024 * 1024,
      maxTotalBytes: 2 * 1024 * 1024 * 1024,
      maxCompressionRatio: 200,
    })
  })

  it.each([
    ['scan', DEFAULT_ZIP_LIMITS.maxScanEntryBytes + 1, 'entry-too-large'],
    ['ratio', 1024 * 1024 + 1, 'zip-bomb'],
  ] as const)(
    'refuses a declared size over the %s ceiling at open',
    async (_label, size, expected) => {
      expect(await code(open(build({ size }).zip))).toBe(expected)
    },
  )

  it('never lets a caller raise the per-entry cap, and reads no data', async () => {
    const { source, reads } = recordingSource(build().zip)
    const archive = await ZipArchive.open(source, {
      maxEntryBytes: PAYLOAD.length - 1,
    })
    const opened = reads.length
    expect(await code(archive.read(NAME, Number.MAX_SAFE_INTEGER))).toBe(
      'entry-too-large',
    )
    expect(reads.length).toBe(opened)
  })

  it('caps the compressed bytes that read() loads', async () => {
    const body = deflateRawSync(PAYLOAD, { level: 0 })
    const archive = await open(build({ body }).zip, {
      maxEntryBytes: body.length - 1,
    })
    expect(await code(archive.read(NAME))).toBe('entry-too-large')
  })

  it('shares the cumulative ceiling between read and scan', async () => {
    const archive = await open(build().zip, {
      maxTotalBytes: PAYLOAD.length * 2,
    })
    await archive.read(NAME)
    await archive.scan(NAME, 8, 8)
    expect(await code(archive.scan(NAME, 8, 8))).toBe('total-too-large')
    expect(await code(archive.read(NAME))).toBe('total-too-large')
  })
})
