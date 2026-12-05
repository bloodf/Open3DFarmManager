import { crc32 } from 'node:zlib'
import {
  DEFAULT_ZIP_LIMITS,
  ZipArchive,
  ZipError,
  type ZipLimits,
  type ZipSource,
} from './zip.ts'

/**
 * Private ZIP32 single-entry rewriter. Not exported from the package root.
 *
 * Supported subset: single-disk ZIP32 archives that the strict ZipArchive
 * reader accepts, whose bytes are tiled exactly, with no prefix, gap or
 * overlap, by local records (header, data, optional data descriptor), then
 * the central directory, then the end record. Entries use STORE or DEFLATE.
 * Flags limited to deflate options (bits 1-2), data descriptor (bit 3) and
 * UTF-8 names (bit 11). Extra fields must be well-formed and free of ZIP64,
 * encryption and alignment records; the replaced entry's extras must also be
 * on a small allow-list whose meaning does not depend on data or offsets.
 *
 * Output: untouched local records are copied byte for byte in their original
 * physical order; central records are copied byte for byte in their original
 * order with only the local offset changed; the archive comment is kept. The
 * replaced entry keeps its name, version fields, time, date and extras, is
 * stored with method 0, gets a fresh CRC and sizes, keeps only the UTF-8 flag
 * and loses its data descriptor because sizes are written in the header.
 *
 * Output chunks are fresh copies, never views of source or caller buffers.
 * Copied spans are read in fixed 64 KiB chunks during planning and a SHA-256
 * digest of each chunk is kept (32 bytes per chunk, no archive buffer). While
 * streaming, every reread chunk must match its planned digest before it is
 * yielded. This detects source changes with collision-resistant evidence
 * rather than CRC-32; it is not a mathematical guarantee and does not replace
 * an immutable, digest-bound source or independent verification of the
 * result. Without WebCrypto SHA-256 the rewrite is refused. Any mismatch,
 * cancellation or read failure throws before the end record is produced, so
 * an incomplete stream never forms a valid ZIP. Callers must only publish
 * after the iterable completes without throwing.
 *
 * Cancellation is checked between source reads and before every emitted
 * chunk, including the end record. A pending ZipSource.read promise cannot be
 * interrupted; cancellation takes effect once it settles.
 */

export interface ZipRewriteLimits {
  /** Total bytes of the produced archive. */
  maxOutputBytes: number
  /** Bytes of the replacement entry, held in memory. */
  maxReplacementBytes: number
}

export const DEFAULT_ZIP_REWRITE_LIMITS: ZipRewriteLimits = {
  maxOutputBytes: 512 * 1024 * 1024,
  maxReplacementBytes: 64 * 1024 * 1024,
}

export type ZipRewriteErrorCode =
  | 'unreadable-archive'
  | 'invalid-option'
  | 'entry-not-found'
  | 'unsupported-layout'
  | 'unsupported-flags'
  | 'unsupported-metadata'
  | 'zip64-unsupported'
  | 'limit-exceeded'
  | 'source-changed'
  | 'cancelled'
  | 'integrity-unavailable'

/** A refused rewrite. code is stable for callers, message is a pt-BR reason. */
export class ZipRewriteError extends Error {
  readonly code: ZipRewriteErrorCode
  constructor(code: ZipRewriteErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ZipRewriteError'
    this.code = code
  }
}

export interface ZipRewriteOptions {
  /** Lower-only overrides of DEFAULT_ZIP_REWRITE_LIMITS. */
  limits?: Partial<ZipRewriteLimits>
  /** Lower-only overrides of DEFAULT_ZIP_LIMITS for the validating reader. */
  zipLimits?: Partial<ZipLimits>
  signal?: AbortSignal
}

export interface ZipRewriteResult {
  /** Exact byte length the archive stream will produce. */
  readonly size: number
  readonly entryCount: number
  /** Each iteration re-reads the source and re-checks every copied span. */
  readonly archive: AsyncIterable<Uint8Array>
}

const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const EOCD_SIGNATURE = 0x06054b50
const DESCRIPTOR_SIGNATURE = 0x08074b50
const LOCAL_HEADER = 30
const CENTRAL_HEADER = 46
const EOCD_MIN = 22
const MAX_COMMENT = 0xffff
const ZIP32_MAX = 0xffffffff
const CHUNK = 64 * 1024
const FLAG_DESCRIPTOR = 0x0008
const FLAG_UTF8 = 0x0800
const ALLOWED_FLAGS = 0x0002 | 0x0004 | FLAG_DESCRIPTOR | FLAG_UTF8
/** ZIP64, PKWARE strong encryption and certificates, AES, alignment padding. */
const REFUSED_EXTRAS = new Set([
  0x0001, 0x0014, 0x0015, 0x0016, 0x0017, 0x0018, 0x0019, 0x9901, 0xa220,
  0xd935,
])
/** Extended timestamp, Unix UID/GID, NTFS times, Unicode path, JAR marker. */
const REPLACEABLE_EXTRAS = new Set([0x5455, 0x7875, 0x000a, 0x7075, 0xcafe])

interface CentralRecord {
  readonly name: string
  readonly bytes: Buffer
  readonly flags: number
  readonly method: number
  readonly crc: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localOffset: number
}

interface Span {
  readonly record: CentralRecord
  readonly start: number
  readonly end: number
  readonly localExtra: Buffer
  readonly headerLength: number
}

const refuse = (code: ZipRewriteErrorCode, message: string): never => {
  throw new ZipRewriteError(code, message)
}

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    refuse('cancelled', 'A regravação do arquivo ZIP foi cancelada.')
}

function lowerOnly<T extends object>(
  defaults: T,
  overrides: Partial<T> | undefined,
): T {
  const result = { ...defaults }
  for (const key of Object.keys(overrides ?? {}) as (keyof T)[]) {
    const value = overrides![key] as unknown
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
      refuse('invalid-option', 'Limite inválido para a regravação do ZIP.')
    result[key] = Math.min(
      value as number,
      defaults[key] as number,
    ) as T[keyof T]
  }
  return result
}

async function readCopy(
  source: ZipSource,
  offset: number,
  length: number,
): Promise<Buffer> {
  if (length === 0) return Buffer.alloc(0)
  let bytes: Uint8Array
  try {
    bytes = await source.read(offset, length)
  } catch (error) {
    throw new ZipRewriteError(
      'unreadable-archive',
      'Não foi possível ler o arquivo ZIP.',
      error,
    )
  }
  if (bytes.byteLength !== length)
    refuse('unsupported-layout', 'O arquivo ZIP está truncado.')
  // Copy so later changes to the source buffer never reach callers.
  return Buffer.from(bytes)
}

function checkExtras(extra: Buffer, name: string, replaced: boolean): void {
  let cursor = 0
  while (cursor < extra.length) {
    if (cursor + 4 > extra.length)
      refuse('unsupported-metadata', `Campo extra malformado em "${name}".`)
    const id = extra.readUInt16LE(cursor)
    const size = extra.readUInt16LE(cursor + 2)
    if (cursor + 4 + size > extra.length)
      refuse('unsupported-metadata', `Campo extra malformado em "${name}".`)
    if (id === 0x0001) refuse('zip64-unsupported', 'ZIP64 não é suportado.')
    if (REFUSED_EXTRAS.has(id) || (replaced && !REPLACEABLE_EXTRAS.has(id)))
      refuse(
        'unsupported-metadata',
        `A entrada "${name}" tem metadados que não podem ser preservados.`,
      )
    cursor += 4 + size
  }
}

function findEnd(tail: Buffer): number {
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (
      tail.readUInt32LE(i) === EOCD_SIGNATURE &&
      i + EOCD_MIN + tail.readUInt16LE(i + 20) === tail.length
    )
      return i
  }
  return refuse('unreadable-archive', 'O arquivo não é um ZIP válido.')
}

function parseCentral(central: Buffer, total: number): CentralRecord[] {
  const records: CentralRecord[] = []
  let cursor = 0
  for (let index = 0; index < total; index++) {
    if (
      cursor + CENTRAL_HEADER > central.length ||
      central.readUInt32LE(cursor) !== CENTRAL_SIGNATURE
    )
      refuse('unsupported-layout', 'O diretório central do ZIP é inválido.')
    const nameLength = central.readUInt16LE(cursor + 28)
    const extraLength = central.readUInt16LE(cursor + 30)
    const commentLength = central.readUInt16LE(cursor + 32)
    const next =
      cursor + CENTRAL_HEADER + nameLength + extraLength + commentLength
    if (next > central.length)
      refuse('unsupported-layout', 'O diretório central do ZIP é inválido.')
    const bytes = Buffer.from(central.subarray(cursor, next))
    const name = bytes.toString(
      'utf8',
      CENTRAL_HEADER,
      CENTRAL_HEADER + nameLength,
    )
    const flags = bytes.readUInt16LE(8)
    if (flags & ~ALLOWED_FLAGS)
      refuse(
        'unsupported-flags',
        `A entrada "${name}" usa opções ZIP não suportadas.`,
      )
    if (bytes.readUInt16LE(34) !== 0)
      refuse('unsupported-layout', 'ZIP em vários volumes não é suportado.')
    checkExtras(
      bytes.subarray(
        CENTRAL_HEADER + nameLength,
        CENTRAL_HEADER + nameLength + extraLength,
      ),
      name,
      false,
    )
    records.push({
      name,
      bytes,
      flags,
      method: bytes.readUInt16LE(10),
      crc: bytes.readUInt32LE(16),
      compressedSize: bytes.readUInt32LE(20),
      uncompressedSize: bytes.readUInt32LE(24),
      localOffset: bytes.readUInt32LE(42),
    })
    cursor = next
  }
  if (cursor !== central.length)
    refuse('unsupported-layout', 'O diretório central do ZIP tem dados extras.')
  return records
}

async function readSpan(
  source: ZipSource,
  record: CentralRecord,
  limit: number,
): Promise<Span> {
  const start = record.localOffset
  const header = await readCopy(source, start, LOCAL_HEADER)
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE)
    refuse(
      'unsupported-layout',
      `Cabeçalho local inválido em "${record.name}".`,
    )
  const nameLength = header.readUInt16LE(26)
  const extraLength = header.readUInt16LE(28)
  const tail = await readCopy(
    source,
    start + LOCAL_HEADER,
    nameLength + extraLength,
  )
  const central = record.bytes
  const centralName = central.subarray(
    CENTRAL_HEADER,
    CENTRAL_HEADER + central.readUInt16LE(28),
  )
  // Version needed, flags, method, time and date must match the central record.
  if (
    !header.subarray(4, 14).equals(central.subarray(6, 16)) ||
    !tail.subarray(0, nameLength).equals(centralName)
  )
    refuse(
      'unsupported-layout',
      `O cabeçalho local de "${record.name}" não confere com o diretório central.`,
    )
  const descriptor = (record.flags & FLAG_DESCRIPTOR) !== 0
  const localCrc = header.readUInt32LE(14)
  const localCompressed = header.readUInt32LE(18)
  const localUncompressed = header.readUInt32LE(22)
  const matches =
    localCrc === record.crc &&
    localCompressed === record.compressedSize &&
    localUncompressed === record.uncompressedSize
  const zeroed =
    localCrc === 0 && localCompressed === 0 && localUncompressed === 0
  if (!matches && !(descriptor && zeroed))
    refuse(
      'unsupported-layout',
      `O cabeçalho local de "${record.name}" não confere com o diretório central.`,
    )
  if (localCompressed === ZIP32_MAX || localUncompressed === ZIP32_MAX)
    refuse('zip64-unsupported', 'ZIP64 não é suportado.')
  const localExtra = tail.subarray(nameLength)
  checkExtras(localExtra, record.name, false)
  const headerLength = LOCAL_HEADER + nameLength + extraLength
  let end = start + headerLength + record.compressedSize
  if (end > limit)
    refuse(
      'unsupported-layout',
      `Os dados de "${record.name}" estão truncados.`,
    )
  if (descriptor) {
    const fields = Buffer.alloc(12)
    fields.writeUInt32LE(record.crc, 0)
    fields.writeUInt32LE(record.compressedSize, 4)
    fields.writeUInt32LE(record.uncompressedSize, 8)
    const available = Math.min(16, limit - end)
    const bytes = await readCopy(source, end, available)
    if (
      available >= 16 &&
      bytes.readUInt32LE(0) === DESCRIPTOR_SIGNATURE &&
      bytes.subarray(4, 16).equals(fields)
    )
      end += 16
    else if (available >= 12 && bytes.subarray(0, 12).equals(fields)) end += 12
    else
      refuse(
        'unsupported-layout',
        `O descritor de dados de "${record.name}" é inválido.`,
      )
  }
  return { record, start, end, localExtra, headerLength }
}

async function* spanChunks(
  source: ZipSource,
  span: Span,
  signal: AbortSignal | undefined,
): AsyncGenerator<Buffer> {
  for (let offset = span.start; offset < span.end; offset += CHUNK) {
    checkSignal(signal)
    yield await readCopy(source, offset, Math.min(CHUNK, span.end - offset))
  }
}

function requireDigest(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (typeof subtle?.digest !== 'function')
    refuse(
      'integrity-unavailable',
      'Não foi possível verificar a integridade do arquivo ZIP neste ambiente.',
    )
  return subtle!
}

async function chunkDigest(subtle: SubtleCrypto, chunk: Buffer) {
  let digest: ArrayBuffer
  try {
    digest = await subtle.digest('SHA-256', new Uint8Array(chunk))
  } catch (error) {
    throw new ZipRewriteError(
      'integrity-unavailable',
      'Não foi possível verificar a integridade do arquivo ZIP neste ambiente.',
      error,
    )
  }
  return Buffer.from(digest)
}

/** SHA-256 of each fixed 64 KiB chunk of a copied span, in order. */
async function fingerprint(
  subtle: SubtleCrypto,
  source: ZipSource,
  span: Span,
  signal: AbortSignal | undefined,
): Promise<readonly Buffer[]> {
  const digests: Buffer[] = []
  for await (const chunk of spanChunks(source, span, signal))
    digests.push(await chunkDigest(subtle, chunk))
  return digests
}

/**
 * Plans a copy of source with entry name replaced by replacement, stored
 * uncompressed. Planning reads and validates the whole source; the returned
 * stream re-reads it lazily and throws on any change.
 */
export async function rewriteZipEntry(
  source: ZipSource,
  name: string,
  replacement: Uint8Array,
  options: ZipRewriteOptions = {},
): Promise<ZipRewriteResult> {
  const { signal } = options
  checkSignal(signal)
  const subtle = requireDigest()
  const limits = lowerOnly(DEFAULT_ZIP_REWRITE_LIMITS, options.limits)
  const zipLimits = lowerOnly(DEFAULT_ZIP_LIMITS, options.zipLimits)
  if (replacement.byteLength > limits.maxReplacementBytes)
    refuse('limit-exceeded', 'O conteúdo substituto é grande demais.')
  const data = Buffer.from(replacement)

  let archive: ZipArchive
  try {
    archive = await ZipArchive.open(source, zipLimits)
  } catch (error) {
    if (error instanceof ZipError && error.code === 'zip64-unsupported')
      refuse('zip64-unsupported', 'ZIP64 não é suportado.')
    throw new ZipRewriteError(
      'unreadable-archive',
      'O arquivo ZIP é inválido.',
      error,
    )
  }
  const target = archive.get(name)
  if (!target || target.directory || target.name !== name)
    refuse(
      'entry-not-found',
      `A entrada "${name.slice(0, 80)}" não existe no ZIP.`,
    )

  const window = Math.min(source.size, EOCD_MIN + MAX_COMMENT)
  const tail = await readCopy(source, source.size - window, window)
  const end = findEnd(tail)
  const eocd = Buffer.from(tail.subarray(end))
  const eocdOffset = source.size - window + end
  const total = eocd.readUInt16LE(10)
  const cdSize = eocd.readUInt32LE(12)
  const cdOffset = eocd.readUInt32LE(16)
  if (cdOffset + cdSize !== eocdOffset)
    refuse('unsupported-layout', 'Há dados desconhecidos antes do fim do ZIP.')
  const records = parseCentral(await readCopy(source, cdOffset, cdSize), total)
  if (records.length !== archive.entries.length)
    refuse('unsupported-layout', 'O diretório central do ZIP é inválido.')

  const spans: Span[] = []
  for (const record of records) {
    checkSignal(signal)
    spans.push(await readSpan(source, record, cdOffset))
  }
  const physical = [...spans].sort((a, b) => a.start - b.start)
  let cursor = 0
  for (const span of physical) {
    if (span.start !== cursor)
      refuse(
        'unsupported-layout',
        span.start < cursor
          ? 'Entradas do ZIP se sobrepõem.'
          : 'O ZIP contém dados desconhecidos entre entradas.',
      )
    cursor = span.end
  }
  if (cursor !== cdOffset)
    refuse(
      'unsupported-layout',
      'O ZIP contém dados desconhecidos entre entradas.',
    )

  const replaced = spans.find((span) => span.record.name === name)!
  checkExtras(replaced.localExtra, name, true)
  const replacedCentral = replaced.record.bytes
  checkExtras(
    replacedCentral.subarray(
      CENTRAL_HEADER + replacedCentral.readUInt16LE(28),
      CENTRAL_HEADER +
        replacedCentral.readUInt16LE(28) +
        replacedCentral.readUInt16LE(30),
    ),
    name,
    true,
  )

  // Validate every stored payload through the existing reader contract.
  for (const entry of archive.entries) {
    checkSignal(signal)
    if (entry.directory) continue
    try {
      await archive.scan(entry.name, 0, 0, signal ? { signal } : {})
    } catch (error) {
      if (error instanceof ZipError && error.code === 'cancelled')
        refuse('cancelled', 'A regravação do arquivo ZIP foi cancelada.')
      throw new ZipRewriteError(
        'unreadable-archive',
        `A entrada "${entry.name.slice(0, 80)}" é inválida.`,
        error,
      )
    }
  }
  // Per-chunk SHA-256 of each copied raw span, checked again while streaming.
  const fingerprints = new Map<Span, readonly Buffer[]>()
  for (const span of physical) {
    if (span !== replaced)
      fingerprints.set(span, await fingerprint(subtle, source, span, signal))
  }

  // New replaced local record: original fixed fields with method 0.
  const flags = replaced.record.flags & FLAG_UTF8
  const crc = crc32(data)
  const header = await readCopy(source, replaced.start, replaced.headerLength)
  header.writeUInt16LE(flags, 6)
  header.writeUInt16LE(0, 8)
  header.writeUInt32LE(crc, 14)
  header.writeUInt32LE(data.length, 18)
  header.writeUInt32LE(data.length, 22)

  const offsets = new Map<Span, number>()
  let size = 0
  for (const span of physical) {
    offsets.set(span, size)
    size +=
      span === replaced ? header.length + data.length : span.end - span.start
  }
  const centralOffset = size
  size += cdSize + eocd.length
  if (size > limits.maxOutputBytes || centralOffset >= ZIP32_MAX)
    refuse('limit-exceeded', 'O arquivo ZIP resultante é grande demais.')

  const central = Buffer.concat(
    spans.map((span) => {
      const bytes = Buffer.from(span.record.bytes)
      bytes.writeUInt32LE(offsets.get(span)!, 42)
      if (span === replaced) {
        bytes.writeUInt16LE(flags, 8)
        bytes.writeUInt16LE(0, 10)
        bytes.writeUInt32LE(crc, 16)
        bytes.writeUInt32LE(data.length, 20)
        bytes.writeUInt32LE(data.length, 24)
      }
      return bytes
    }),
  )
  eocd.writeUInt32LE(centralOffset, 16)

  async function* stream(): AsyncGenerator<Uint8Array> {
    let produced = 0
    const emit = (chunk: Buffer): Uint8Array => {
      produced += chunk.length
      if (produced > size)
        refuse('source-changed', 'O arquivo ZIP mudou durante a regravação.')
      return Buffer.from(chunk)
    }
    for (const span of physical) {
      if (span === replaced) {
        checkSignal(signal)
        yield emit(header)
        for (let offset = 0; offset < data.length; offset += CHUNK) {
          checkSignal(signal)
          yield emit(data.subarray(offset, offset + CHUNK))
        }
        continue
      }
      const expected = fingerprints.get(span)!
      let index = 0
      for await (const chunk of spanChunks(source, span, signal)) {
        const digest = await chunkDigest(subtle, chunk)
        if (index >= expected.length || !digest.equals(expected[index]!))
          refuse('source-changed', 'O arquivo ZIP mudou durante a regravação.')
        index++
        checkSignal(signal)
        yield emit(chunk)
      }
      if (index !== expected.length)
        refuse('source-changed', 'O arquivo ZIP mudou durante a regravação.')
    }
    checkSignal(signal)
    yield emit(central)
    if (produced + eocd.length !== size)
      refuse('source-changed', 'O arquivo ZIP mudou durante a regravação.')
    // A consumer may abort while suspended after the central directory.
    checkSignal(signal)
    yield emit(eocd)
  }

  return {
    size,
    entryCount: spans.length,
    archive: { [Symbol.asyncIterator]: stream },
  }
}
