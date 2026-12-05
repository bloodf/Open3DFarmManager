import { describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import {
  bufferSource,
  ZipArchive,
  ZipError,
  type ZipSource,
} from '../../packages/shared/src/print-file/zip.ts'
import {
  rewriteZipEntry,
  ZipRewriteError,
  type ZipRewriteErrorCode,
  type ZipRewriteOptions,
} from '../../packages/shared/src/print-file/zip-rewrite.ts'

// Small original ZIP builder for synthetic archives; every field is explicit
// so tests can compare raw records before and after the rewrite.
interface Entry {
  name: string
  data?: Buffer
  method?: 0 | 8
  flags?: number
  descriptor?: 'signed' | 'bare'
  time?: number
  date?: number
  localExtra?: Buffer
  centralExtra?: Buffer
  comment?: string
  externalAttrs?: number
  /** Bytes inserted after this record, to model unknown data. */
  after?: Buffer
}

interface Built {
  zip: Buffer
  /** Raw local record (header, data, descriptor) per entry. */
  locals: Buffer[]
  /** Raw central record per entry. */
  centrals: Buffer[]
}

const extra = (id: number, body: Buffer) => {
  const head = Buffer.alloc(4)
  head.writeUInt16LE(id, 0)
  head.writeUInt16LE(body.length, 2)
  return Buffer.concat([head, body])
}
const TIMESTAMP = extra(0x5455, Buffer.from([1, 0x10, 0x20, 0x30, 0x40]))
const UNKNOWN = extra(0x4f4d, Buffer.from('custom-metadata'))

function build(
  entries: Entry[],
  options: { prefix?: Buffer; comment?: string } = {},
): Built {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  const parts: Buffer[] = [options.prefix ?? Buffer.alloc(0)]
  let offset = parts[0]!.length
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0)
    const method = entry.method ?? 8
    const body = method === 8 ? deflateRawSync(data) : data
    const name = Buffer.from(entry.name)
    const flags = (entry.flags ?? 0x0800) | (entry.descriptor ? 0x0008 : 0)
    const localExtra = entry.localExtra ?? Buffer.alloc(0)
    const centralExtra = entry.centralExtra ?? Buffer.alloc(0)
    const comment = Buffer.from(entry.comment ?? '')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(entry.time ?? 0x6a2f, 10)
    local.writeUInt16LE(entry.date ?? 0x5b85, 12)
    if (!entry.descriptor) {
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(body.length, 18)
      local.writeUInt32LE(data.length, 22)
    }
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(localExtra.length, 28)
    const fields = Buffer.alloc(12)
    fields.writeUInt32LE(crc, 0)
    fields.writeUInt32LE(body.length, 4)
    fields.writeUInt32LE(data.length, 8)
    const descriptor =
      entry.descriptor === 'signed'
        ? Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), fields])
        : entry.descriptor === 'bare'
          ? fields
          : Buffer.alloc(0)
    const record = Buffer.concat([local, name, localExtra, body, descriptor])
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(0x031e, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(flags, 8)
    header.writeUInt16LE(method, 10)
    header.writeUInt16LE(entry.time ?? 0x6a2f, 12)
    header.writeUInt16LE(entry.date ?? 0x5b85, 14)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(body.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt16LE(centralExtra.length, 30)
    header.writeUInt16LE(comment.length, 32)
    header.writeUInt32LE(entry.externalAttrs ?? 0x81a40000, 38)
    header.writeUInt32LE(offset, 42)
    locals.push(record)
    centrals.push(Buffer.concat([header, name, centralExtra, comment]))
    const after = entry.after ?? Buffer.alloc(0)
    parts.push(record, after)
    offset += record.length + after.length
  }
  const directory = Buffer.concat(centrals)
  const archiveComment = Buffer.from(options.comment ?? '')
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(archiveComment.length, 20)
  return {
    zip: Buffer.concat([...parts, directory, eocd, archiveComment]),
    locals,
    centrals,
  }
}

async function collect(iterable: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return { chunks, bytes: Buffer.concat(chunks) }
}

async function rewrite(
  zip: Buffer | ZipSource,
  name: string,
  replacement: Buffer,
  options?: ZipRewriteOptions,
) {
  const source = Buffer.isBuffer(zip) ? bufferSource(zip) : zip
  const result = await rewriteZipEntry(source, name, replacement, options)
  const out = await collect(result.archive)
  expect(out.bytes.length).toBe(result.size)
  return { ...out, result }
}

async function refusal(
  promise: Promise<unknown>,
): Promise<ZipRewriteErrorCode> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ZipRewriteError)
  expect((error as ZipRewriteError).message.length).toBeGreaterThan(10)
  return (error as ZipRewriteError).code
}

/** Parses a produced archive's raw records independently of the writer. */
function records(zip: Buffer) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = zip.readUInt16LE(eocd + 10)
  let cursor = zip.readUInt32LE(eocd + 16)
  const out: { central: Buffer; offset: number; localStart: number }[] = []
  for (let i = 0; i < count; i++) {
    const length =
      46 +
      zip.readUInt16LE(cursor + 28) +
      zip.readUInt16LE(cursor + 30) +
      zip.readUInt16LE(cursor + 32)
    out.push({
      central: zip.subarray(cursor, cursor + length),
      offset: cursor,
      localStart: zip.readUInt32LE(cursor + 42),
    })
    cursor += length
  }
  return out
}

/** Central record with the offset field blanked, for verbatim comparison. */
const withoutOffset = (central: Buffer) => {
  const copy = Buffer.from(central)
  copy.writeUInt32LE(0, 42)
  return copy
}

const payload = (label: string, size: number) =>
  Buffer.from(label.repeat(Math.ceil(size / label.length)).slice(0, size))

const ENTRIES: Entry[] = [
  {
    name: '[Content_Types].xml',
    data: payload('<Types/>', 300),
    method: 8,
    localExtra: TIMESTAMP,
    centralExtra: TIMESTAMP,
    comment: 'tipos',
  },
  {
    name: '3D/3dmodel.model',
    data: payload('<model unit="millimeter"/>', 5000),
    method: 8,
    descriptor: 'signed',
    time: 0x1234,
    date: 0x5678,
    localExtra: TIMESTAMP,
    centralExtra: TIMESTAMP,
    comment: 'modelo raiz',
    externalAttrs: 0x81800000,
  },
  { name: 'Metadata/', method: 0 },
  {
    name: 'Metadata/plate_1.png',
    data: payload('\x89PNG', 70_000),
    method: 0,
    descriptor: 'bare',
    localExtra: UNKNOWN,
    centralExtra: UNKNOWN,
  },
  {
    name: 'Metadata/slice_info.config',
    data: payload('<config/>', 900),
    method: 8,
    comment: 'último',
  },
]

describe('ZIP32 single-entry rewrite', () => {
  for (const [index, label] of [
    [0, 'first'],
    [1, 'middle'],
    [4, 'last'],
  ] as const) {
    it(`replaces the ${label} entry and copies every other record verbatim`, async () => {
      const built = build(ENTRIES, { comment: 'comentário do arquivo' })
      const original = Buffer.from(built.zip)
      const name = ENTRIES[index]!.name
      const replacement = payload('<model edited="sim"/>', 7777 + index)
      const { bytes, result } = await rewrite(built.zip, name, replacement)

      expect(built.zip.equals(original)).toBe(true)
      expect(result.entryCount).toBe(ENTRIES.length)
      const reopened = await ZipArchive.open(bufferSource(bytes))
      expect(reopened.entries.map((entry) => entry.name)).toEqual(
        ENTRIES.map((entry) => entry.name),
      )
      for (const [i, entry] of ENTRIES.entries()) {
        if (entry.name.endsWith('/')) continue
        const read = Buffer.from(await reopened.read(entry.name))
        expect(read.equals(i === index ? replacement : entry.data!)).toBe(true)
      }

      const produced = records(bytes)
      const delta =
        30 +
        Buffer.byteLength(name) +
        (ENTRIES[index]!.localExtra?.length ?? 0) +
        replacement.length -
        built.locals[index]!.length
      for (const [i, record] of produced.entries()) {
        const expectedStart =
          built.centrals[i]!.readUInt32LE(42) + (i > index ? delta : 0)
        expect(record.localStart).toBe(expectedStart)
        if (i === index) continue
        expect(
          withoutOffset(record.central).equals(
            withoutOffset(built.centrals[i]!),
          ),
        ).toBe(true)
        const local = bytes.subarray(
          record.localStart,
          record.localStart + built.locals[i]!.length,
        )
        expect(local.equals(built.locals[i]!)).toBe(true)
      }

      const central = produced[index]!.central
      const source = built.centrals[index]!
      expect(central.readUInt16LE(8)).toBe(0x0800)
      expect(central.readUInt16LE(10)).toBe(0)
      expect(central.readUInt32LE(16)).toBe(crc32(replacement))
      expect(central.readUInt32LE(20)).toBe(replacement.length)
      expect(central.readUInt32LE(24)).toBe(replacement.length)
      // Version made by/needed, time, date, attributes, name, extra, comment.
      expect(central.subarray(4, 8).equals(source.subarray(4, 8))).toBe(true)
      expect(central.subarray(12, 16).equals(source.subarray(12, 16))).toBe(
        true,
      )
      expect(central.subarray(28, 42).equals(source.subarray(28, 42))).toBe(
        true,
      )
      expect(central.subarray(46).equals(source.subarray(46))).toBe(true)

      const start = produced[index]!.localStart
      const local = bytes.subarray(start, start + 30)
      expect(local.readUInt16LE(6)).toBe(0x0800)
      expect(local.readUInt16LE(8)).toBe(0)
      expect(local.readUInt32LE(14)).toBe(crc32(replacement))
      expect(local.readUInt32LE(18)).toBe(replacement.length)
      expect(local.readUInt32LE(22)).toBe(replacement.length)
      expect(
        local.subarray(10, 14).equals(built.locals[index]!.subarray(10, 14)),
      ).toBe(true)

      const comment = Buffer.from('comentário do arquivo')
      expect(
        bytes.subarray(bytes.length - comment.length).equals(comment),
      ).toBe(true)
      expect(bytes.readUInt16LE(bytes.length - comment.length - 2)).toBe(
        comment.length,
      )
    })
  }

  it('keeps output chunks independent of source and replacement buffers', async () => {
    const built = build(ENTRIES)
    const original = Buffer.from(built.zip)
    const replacement = payload('abc', 200_000)
    const kept = Buffer.from(replacement)
    const result = await rewriteZipEntry(
      bufferSource(built.zip),
      '3D/3dmodel.model',
      replacement,
    )
    replacement.fill(0)
    const first = await collect(result.archive)
    const snapshot = Buffer.from(first.bytes)
    for (const chunk of first.chunks) chunk.fill(0xee)
    expect(built.zip.equals(original)).toBe(true)
    const second = await collect(result.archive)
    expect(second.bytes.equals(snapshot)).toBe(true)
    const reopened = await ZipArchive.open(bufferSource(second.bytes))
    expect(
      Buffer.from(await reopened.read('3D/3dmodel.model')).equals(kept),
    ).toBe(true)
  })

  it('throws while streaming when the source changes after planning', async () => {
    const built = build(ENTRIES)
    const result = await rewriteZipEntry(
      bufferSource(built.zip),
      '3D/3dmodel.model',
      Buffer.from('<model/>'),
    )
    built.zip[built.locals[0]!.length - 5]! ^= 0xff
    expect(await refusal(collect(result.archive))).toBe('source-changed')
  })

  it('refuses a copied payload changed to bytes with the same CRC-32', async () => {
    const original = Buffer.from('6f726967696e616c30303030', 'hex')
    const changed = Buffer.from('6d6f646966696564192c2940', 'hex')
    expect(crc32(changed)).toBe(crc32(original))
    expect(crc32(original)).toBe(0x3435cc06)
    const built = build([
      { name: 'copied.bin', data: original, method: 0 },
      { name: 'replaced.txt', data: Buffer.from('old'), method: 0 },
    ])
    const result = await rewriteZipEntry(
      bufferSource(built.zip),
      'replaced.txt',
      Buffer.from('new'),
    )
    const at = built.locals[0]!.length - original.length
    expect(built.zip.subarray(at, at + 12).equals(original)).toBe(true)
    changed.copy(built.zip, at)
    const chunks: Uint8Array[] = []
    const consume = (async () => {
      for await (const chunk of result.archive) chunks.push(chunk)
    })()
    expect(await refusal(consume)).toBe('source-changed')
    const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06])
    expect(Buffer.concat(chunks).includes(eocd)).toBe(false)
    expect(Buffer.concat(chunks).includes(changed)).toBe(false)
  })

  it('refuses to plan when SHA-256 source evidence is unavailable', async () => {
    const { zip } = build(ENTRIES)
    vi.stubGlobal('crypto', undefined)
    try {
      expect(
        await refusal(rewrite(zip, '3D/3dmodel.model', Buffer.from('x'))),
      ).toBe('integrity-unavailable')
    } finally {
      vi.unstubAllGlobals()
    }
    expect(
      (await rewrite(zip, '3D/3dmodel.model', Buffer.from('x'))).result.size,
    ).toBeGreaterThan(0)
  })

  it('refuses names that are missing, directories or differ in case', async () => {
    const { zip } = build(ENTRIES)
    const replacement = Buffer.from('x')
    expect(await refusal(rewrite(zip, 'missing.xml', replacement))).toBe(
      'entry-not-found',
    )
    expect(await refusal(rewrite(zip, 'Metadata/', replacement))).toBe(
      'entry-not-found',
    )
    expect(await refusal(rewrite(zip, '3d/3DMODEL.model', replacement))).toBe(
      'entry-not-found',
    )
  })

  it('refuses malformed, truncated and corrupt archives', async () => {
    const { zip, locals } = build(ENTRIES)
    const r = Buffer.from('x')
    const name = '3D/3dmodel.model'
    expect(
      await refusal(rewrite(Buffer.from('not a zip at all, sorry!'), name, r)),
    ).toBe('unreadable-archive')
    expect(await refusal(rewrite(zip.subarray(10), name, r))).toBe(
      'unreadable-archive',
    )
    const corrupt = Buffer.from(zip)
    corrupt[
      locals[0]!.length + locals[1]!.length + locals[2]!.length + 1000
    ]! ^= 0xff
    expect(await refusal(rewrite(corrupt, name, r))).toBe('unreadable-archive')
    const badDescriptor = build([
      { name: 'a.txt', data: Buffer.from('hello'), descriptor: 'signed' },
    ]).zip
    badDescriptor[
      badDescriptor.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08])) + 8
    ]! ^= 1
    expect(await refusal(rewrite(badDescriptor, 'a.txt', r))).toBe(
      'unsupported-layout',
    )
    const localMismatch = build([
      { name: 'a.txt', data: Buffer.from('hello') },
    ]).zip
    localMismatch.writeUInt16LE(0x0000, 10)
    expect(await refusal(rewrite(localMismatch, 'a.txt', r))).toBe(
      'unsupported-layout',
    )
  })

  it('refuses prefix data, gaps between records and overlapping records', async () => {
    const r = Buffer.from('x')
    const prefixed = build(ENTRIES, { prefix: Buffer.from('MZ-stub') }).zip
    expect(await refusal(rewrite(prefixed, '3D/3dmodel.model', r))).toBe(
      'unsupported-layout',
    )
    const gap = build([
      {
        name: 'a.txt',
        data: Buffer.from('aaaa'),
        after: Buffer.from('hidden'),
      },
      { name: 'b.txt', data: Buffer.from('bbbb') },
    ]).zip
    expect(await refusal(rewrite(gap, 'b.txt', r))).toBe('unsupported-layout')
    const overlap = build([
      { name: 'a.txt', data: Buffer.from('aaaa'), method: 0 },
      { name: 'b.txt', data: Buffer.from('bbbb'), method: 0 },
    ])
    const zip = overlap.zip
    const secondCentral = zip.length - 22 - overlap.centrals[1]!.length
    zip.writeUInt32LE(0, secondCentral + 42)
    expect(await refusal(rewrite(zip, 'a.txt', r))).toBe('unsupported-layout')
  })

  it('refuses ZIP64, unsupported flags and unpreservable metadata', async () => {
    const r = Buffer.from('x')
    const zip64 = build([
      {
        name: 'a.txt',
        data: Buffer.from('a'),
        localExtra: extra(0x0001, Buffer.alloc(16)),
      },
    ]).zip
    expect(await refusal(rewrite(zip64, 'a.txt', r))).toBe('zip64-unsupported')
    const eocd64 = build([{ name: 'a.txt', data: Buffer.from('a') }]).zip
    eocd64.writeUInt32LE(0xffffffff, eocd64.length - 6)
    expect(await refusal(rewrite(eocd64, 'a.txt', r))).toBe('zip64-unsupported')
    const patched = build([
      { name: 'a.txt', data: Buffer.from('a'), flags: 0x0020 },
    ]).zip
    expect(await refusal(rewrite(patched, 'a.txt', r))).toBe(
      'unsupported-flags',
    )
    const encrypted = build([
      { name: 'a.txt', data: Buffer.from('a'), flags: 0x0001 },
    ]).zip
    expect(await refusal(rewrite(encrypted, 'a.txt', r))).toBe(
      'unreadable-archive',
    )
    const aligned = build([
      {
        name: 'a.txt',
        data: Buffer.from('a'),
        localExtra: extra(0xd935, Buffer.alloc(2)),
      },
      { name: 'b.txt', data: Buffer.from('b') },
    ]).zip
    expect(await refusal(rewrite(aligned, 'b.txt', r))).toBe(
      'unsupported-metadata',
    )
    const malformed = build([
      {
        name: 'a.txt',
        data: Buffer.from('a'),
        centralExtra: Buffer.from([1, 2, 3]),
      },
    ]).zip
    expect(await refusal(rewrite(malformed, 'a.txt', r))).toBe(
      'unsupported-metadata',
    )
    // Unknown extras survive on copied entries but block rewriting their owner.
    const unknown = build([
      { name: 'a.txt', data: Buffer.from('a'), localExtra: UNKNOWN },
      { name: 'b.txt', data: Buffer.from('b') },
    ]).zip
    expect(await refusal(rewrite(unknown, 'a.txt', r))).toBe(
      'unsupported-metadata',
    )
    const kept = await rewrite(unknown, 'b.txt', r)
    expect(kept.bytes.includes(UNKNOWN)).toBe(true)
  })

  it('applies limits only downward and refuses outputs over them', async () => {
    const { zip } = build(ENTRIES)
    const name = '3D/3dmodel.model'
    expect(
      await refusal(
        rewrite(zip, name, Buffer.alloc(100), {
          limits: { maxReplacementBytes: 99 },
        }),
      ),
    ).toBe('limit-exceeded')
    expect(
      await refusal(
        rewrite(zip, name, Buffer.alloc(100), {
          limits: { maxOutputBytes: 1000 },
        }),
      ),
    ).toBe('limit-exceeded')
    expect(
      await refusal(
        rewrite(zip, name, Buffer.alloc(80 * 1024 * 1024), {
          limits: { maxReplacementBytes: 1024 * 1024 * 1024 },
        }),
      ),
    ).toBe('limit-exceeded')
    expect(
      await refusal(
        rewrite(zip, name, Buffer.alloc(1), { zipLimits: { maxEntries: 2 } }),
      ),
    ).toBe('unreadable-archive')
    expect(
      await refusal(
        rewrite(zip, name, Buffer.alloc(1), { limits: { maxOutputBytes: -1 } }),
      ),
    ).toBe('invalid-option')
  })

  it('honours cancellation before planning and while streaming', async () => {
    const { zip } = build(ENTRIES)
    const name = '3D/3dmodel.model'
    const aborted = new AbortController()
    aborted.abort()
    expect(
      await refusal(
        rewrite(zip, name, Buffer.from('x'), { signal: aborted.signal }),
      ),
    ).toBe('cancelled')
    const controller = new AbortController()
    const result = await rewriteZipEntry(
      bufferSource(zip),
      name,
      Buffer.from('x'),
      {
        signal: controller.signal,
      },
    )
    const chunks: Uint8Array[] = []
    const consume = (async () => {
      for await (const chunk of result.archive) {
        chunks.push(chunk)
        controller.abort()
      }
    })()
    expect(await refusal(consume)).toBe('cancelled')
    expect(chunks.length).toBe(1)
  })

  it('refuses to emit the end record when cancelled after the central directory', async () => {
    const { zip } = build(ENTRIES)
    const controller = new AbortController()
    const result = await rewriteZipEntry(
      bufferSource(zip),
      '3D/3dmodel.model',
      Buffer.from('x'),
      { signal: controller.signal },
    )
    const iterator = result.archive[Symbol.asyncIterator]()
    const central = Buffer.from([0x50, 0x4b, 0x01, 0x02])
    const seen: Buffer[] = []
    for (;;) {
      const step = await iterator.next()
      expect(step.done).toBe(false)
      const chunk = Buffer.from(step.value as Uint8Array)
      seen.push(chunk)
      if (chunk.subarray(0, 4).equals(central)) break
    }
    controller.abort()
    expect(await refusal(iterator.next())).toBe('cancelled')
    const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06])
    expect(seen.some((chunk) => chunk.includes(eocd))).toBe(false)
    expect((await iterator.next()).done).toBe(true)
  })

  it('stops a validation scan after the first payload chunk when cancelled', async () => {
    const big = payload('scan', 200_000)
    const built = build([
      { name: 'big.bin', data: big, method: 0 },
      { name: 'replaced.txt', data: Buffer.from('old'), method: 0 },
    ])
    const dataStart = built.locals[0]!.length - big.length
    const dataEnd = dataStart + big.length
    const inner = bufferSource(built.zip)
    const controller = new AbortController()
    const payloadReads: number[] = []
    const source: ZipSource = {
      size: inner.size,
      read: async (offset, length) => {
        if (offset >= dataStart && offset + length <= dataEnd) {
          payloadReads.push(offset)
          controller.abort()
        }
        return inner.read(offset, length)
      },
    }
    expect(
      await refusal(
        rewriteZipEntry(source, 'replaced.txt', Buffer.from('new'), {
          signal: controller.signal,
        }),
      ),
    ).toBe('cancelled')
    expect(payloadReads).toEqual([dataStart])

    // The reader honours the same signal directly, without changing callers
    // that pass none.
    const archive = await ZipArchive.open(bufferSource(built.zip))
    expect((await archive.scan('big.bin', 4, 4)).size).toBe(big.length)
    const direct = new AbortController()
    payloadReads.length = 0
    const watched = await ZipArchive.open({
      size: inner.size,
      read: async (offset, length) => {
        if (offset >= dataStart && offset + length <= dataEnd) {
          payloadReads.push(offset)
          direct.abort()
        }
        return inner.read(offset, length)
      },
    })
    const error = await watched
      .scan('big.bin', 0, 0, { signal: direct.signal })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      )
    expect(error).toBeInstanceOf(ZipError)
    expect((error as ZipError).code).toBe('cancelled')
    expect(payloadReads).toEqual([dataStart])
  })
})
