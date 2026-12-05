import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import {
  lstat,
  mkdtemp,
  open,
  rmdir,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BlobStore } from './blob-store.ts'
import type { LibraryVersion } from './store.ts'

/**
 * Server-only verified organizer source (first apply profile).
 *
 * Authority comes only from bytes this module copied itself: the configured
 * blob store's stream for an internally selected live server 3MF version is
 * copied in bounded chunks into a fresh private snapshot (0700 directory, 0600
 * exclusive file) and hashed from the exact private bytes written. A request
 * digest, a version row digest or a content-addressed pathname is never proof
 * on its own; only an exact byte count plus a matching SHA-256 registers a
 * token in the module-private registry.
 *
 * Trust boundary: the server process, its configured storage and operating
 * system file isolation. Code with the same process authority, or an
 * administrator able to alter private files or open other writable handles,
 * is outside this guarantee. Rehashing detects damage; it does not prevent it.
 * Real ZIP validity is checked later by the archive reader.
 */

/** Writer output ceiling; per-request limits may only lower it. */
export const ORGANIZER_SOURCE_MAX_BYTES = 512 * 1024 * 1024
/** Stream chunk, copy and read buffer size. */
export const ORGANIZER_SOURCE_CHUNK_BYTES = 64 * 1024
/** Largest single range one internal read may return (ZIP central directory). */
export const ORGANIZER_SOURCE_MAX_READ_BYTES = 4 * 1024 * 1024

const SHA256 = /^[0-9a-f]{64}$/

declare const authority: unique symbol
export type VerifiedSource = { readonly [authority]: true }

export type SourceRefusalCode =
  | 'source-changed'
  | 'unsupported-for-apply'
  | 'cancelled'
  | 'storage-unavailable'
export type SourceRefusal = {
  readonly ok: false
  readonly code: SourceRefusalCode
  readonly reason: string
}
export type SourceResult =
  { readonly ok: true; readonly source: VerifiedSource } | SourceRefusal

/** Internal storage lookup result selected by the route; never a request DTO. */
export type LiveServerVersion = Pick<
  LibraryVersion,
  | 'id'
  | 'sha256'
  | 'sizeBytes'
  | 'storageLocation'
  | 'kind'
  | 'deletedAt'
  | 'purgedAt'
>

export interface OpenVerifiedSourceOptions {
  readonly signal?: AbortSignal
  /** Lower-only: values above the production ceiling are rejected. */
  readonly maxBytes?: number
}

const REASONS: Record<SourceRefusalCode, string> = {
  'source-changed':
    'O arquivo original mudou ou não confere com a versão revisada.',
  'unsupported-for-apply': 'Esta versão não pode ser organizada no servidor.',
  cancelled: 'A operação foi cancelada.',
  'storage-unavailable':
    'O armazenamento da biblioteca não está disponível no momento.',
}

const refusal = (code: SourceRefusalCode): SourceRefusal =>
  Object.freeze({ ok: false, code, reason: REASONS[code] })

/** Thrown by internal reads; carries only a domain code and pt-BR message. */
export class OrganizerSourceError extends Error {
  readonly code: SourceRefusalCode
  constructor(code: SourceRefusalCode) {
    super(REASONS[code])
    this.name = 'OrganizerSourceError'
    this.code = code
  }
}

interface SnapshotState {
  readonly versionId: string
  readonly sha256: string
  readonly size: number
  handle: FileHandle | null
  /** Pathnames still owned; null once unlinked after the read handle opened. */
  paths: OwnedPaths | null
  status: 'open' | 'invalid' | 'closed'
  tail: Promise<unknown>
  disposal: Promise<void> | null
}

/** Runtime authority: only tokens created by this module are members. */
const registry = new WeakMap<object, SnapshotState>()

const checkSignal = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) throw new OrganizerSourceError('cancelled')
}

function resolveLimit(maxBytes: number | undefined): number {
  if (maxBytes === undefined) return ORGANIZER_SOURCE_MAX_BYTES
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > ORGANIZER_SOURCE_MAX_BYTES
  )
    throw new RangeError('maxBytes may only lower the organizer source limit')
  return maxBytes
}

function precheck(
  version: LiveServerVersion,
  requestSha256: string,
  limit: number,
): SourceRefusal | null {
  if (version.kind !== '3mf' || version.storageLocation !== 'server')
    return refusal('unsupported-for-apply')
  if (version.deletedAt !== null || version.purgedAt !== null)
    return refusal('source-changed')
  if (
    typeof requestSha256 !== 'string' ||
    !SHA256.test(requestSha256) ||
    !SHA256.test(version.sha256) ||
    requestSha256 !== version.sha256
  )
    return refusal('source-changed')
  if (!Number.isSafeInteger(version.sizeBytes) || version.sizeBytes <= 0)
    return refusal('unsupported-for-apply')
  if (version.sizeBytes > limit) return refusal('unsupported-for-apply')
  return null
}

async function writeAll(
  handle: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<void> {
  let offset = 0
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    )
    if (bytesWritten <= 0) throw new OrganizerSourceError('storage-unavailable')
    offset += bytesWritten
  }
}

interface OwnedPaths {
  readonly dir: string
  file: string | null
  directoryIdentity: { dev: number; ino: number } | null
  fileIdentity: { dev: number; ino: number } | null
  pending: boolean
  removal: Promise<boolean> | null
}

/**
 * At most 16 private directories and 8 GiB of snapshot bytes, including copies
 * in progress. Failed cleanup holds its slot until explicit recovery succeeds.
 */
export const ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS = 16
const ownedPaths = new Set<OwnedPaths>()
let constructors = 0

async function sameIdentity(
  path: string,
  identity: { dev: number; ino: number } | null,
): Promise<'same' | 'missing' | 'unknown'> {
  try {
    const stat = await lstat(path)
    return identity && stat.dev === identity.dev && stat.ino === identity.ino
      ? 'same'
      : 'unknown'
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'missing'
      : 'unknown'
  }
}

/** Removes only recorded identities; unknown contents remain owned and visible. */
function removeOwnedPaths(paths: OwnedPaths | null): Promise<boolean> {
  if (!paths) return Promise.resolve(true)
  if (paths.removal) return paths.removal
  paths.removal = removeRecordedPaths(paths).finally(() => {
    paths.removal = null
  })
  return paths.removal
}

async function removeRecordedPaths(paths: OwnedPaths): Promise<boolean> {
  if (!ownedPaths.has(paths)) return true
  paths.pending = true
  const directory = await sameIdentity(paths.dir, paths.directoryIdentity)
  if (directory === 'unknown') return false
  try {
    if (directory === 'same') {
      if (paths.file) {
        const file = await sameIdentity(paths.file, paths.fileIdentity)
        if (file === 'unknown') return false
        if (file === 'same') await unlink(paths.file)
        paths.file = null
      }
      await rmdir(paths.dir)
    }
    ownedPaths.delete(paths)
    return true
  } catch {
    // The caller retains ownership and exposes failure; never forget a path.
    return false
  }
}

let cleanup: Promise<{ readonly pending: number }> | null = null
/** Explicit server-owned recovery; never reopens a source or retries commands. */
export function retryOrganizerSourceCleanup(): Promise<{
  readonly pending: number
}> {
  if (cleanup) return cleanup
  cleanup = (async () => {
    for (const paths of ownedPaths) {
      if (paths.pending) await removeOwnedPaths(paths)
    }
    return { pending: [...ownedPaths].filter((paths) => paths.pending).length }
  })().finally(() => {
    cleanup = null
  })
  return cleanup
}

interface CopyOutcome {
  readonly sha256: string
  readonly size: number
}

/** Streams the original into the private writer; no archive-wide buffering. */
async function copyAndHash(
  stream: Readable,
  writer: FileHandle,
  expectedSize: number,
  signal: AbortSignal | undefined,
): Promise<CopyOutcome | SourceRefusal> {
  const hash = createHash('sha256')
  const scratch = new Uint8Array(ORGANIZER_SOURCE_CHUNK_BYTES)
  let size = 0
  for await (const chunk of stream as AsyncIterable<Uint8Array>) {
    checkSignal(signal)
    if (!(chunk instanceof Uint8Array))
      throw new OrganizerSourceError('storage-unavailable')
    if (chunk.byteLength > ORGANIZER_SOURCE_CHUNK_BYTES)
      throw new OrganizerSourceError('storage-unavailable')
    // Count actual bytes before writing or hashing; never trust a declared size.
    if (size + chunk.byteLength > expectedSize) return refusal('source-changed')
    scratch.set(chunk)
    const own = scratch.subarray(0, chunk.byteLength)
    await writeAll(writer, own, size)
    checkSignal(signal)
    hash.update(own)
    size += own.byteLength
  }
  checkSignal(signal)
  return { sha256: hash.digest('hex'), size }
}

/**
 * Copies the live server version into a private snapshot and issues authority
 * only when the exact byte count and streamed SHA-256 match the version digest
 * (which the request digest must already equal).
 */
export async function openVerifiedLibrarySource(
  blobs: Pick<BlobStore, 'read'>,
  version: LiveServerVersion,
  requestSha256: string,
  options: OpenVerifiedSourceOptions = {},
): Promise<SourceResult> {
  const { signal } = options
  const limit = resolveLimit(options.maxBytes)
  if (signal?.aborted) return refusal('cancelled')
  const rejected = precheck(version, requestSha256, limit)
  if (rejected) return rejected

  if (ownedPaths.size + constructors >= ORGANIZER_SOURCE_MAX_OWNED_SNAPSHOTS)
    return refusal('storage-unavailable')
  constructors++
  let paths: OwnedPaths | null = null
  let reserved = true
  let writer: FileHandle | null = null
  let reader: FileHandle | null = null
  let stream: Readable | null = null
  const onAbort = () => stream?.destroy(new OrganizerSourceError('cancelled'))
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    // mkdtemp creates the directory with mode 0700.
    const dir = await mkdtemp(join(tmpdir(), 'o3dfm-organizer-'))
    paths = {
      dir,
      file: null,
      directoryIdentity: null,
      fileIdentity: null,
      pending: false,
      removal: null,
    }
    ownedPaths.add(paths)
    constructors--
    reserved = false
    paths.directoryIdentity = await lstat(dir)
    const file = join(dir, 'snapshot')
    writer = await open(file, 'wx', 0o600)
    paths.file = file
    paths.fileIdentity = await writer.stat()
    checkSignal(signal)

    const read = await blobs.read(version.sha256, null)
    stream = read.stream
    checkSignal(signal)
    if (read.size !== version.sizeBytes) return refusal('source-changed')

    const copied = await copyAndHash(stream, writer, version.sizeBytes, signal)
    if ('ok' in copied) return copied
    if (copied.size !== version.sizeBytes || copied.sha256 !== version.sha256)
      return refusal('source-changed')

    await writer.sync()
    const written = await writer.stat()
    await writer.close()
    writer = null
    checkSignal(signal)

    reader = await open(file, 'r')
    const opened = await reader.stat()
    if (
      opened.dev !== written.dev ||
      opened.ino !== written.ino ||
      opened.size !== version.sizeBytes
    )
      return refusal('source-changed')
    checkSignal(signal)

    // Drop the pathname once the read handle is held; keep it when the
    // platform refuses, so disposal still removes it.
    if (await removeOwnedPaths(paths)) paths = null
    else paths.pending = false
    checkSignal(signal)

    const token = Object.freeze(Object.create(null)) as VerifiedSource
    registry.set(token, {
      versionId: version.id,
      sha256: copied.sha256,
      size: copied.size,
      handle: reader,
      paths,
      status: 'open',
      tail: Promise.resolve(),
      disposal: null,
    })
    reader = null
    paths = null
    return { ok: true, source: token }
  } catch (error) {
    if (error instanceof OrganizerSourceError) return refusal(error.code)
    if (signal?.aborted) return refusal('cancelled')
    return refusal('storage-unavailable')
  } finally {
    if (reserved) constructors--
    signal?.removeEventListener('abort', onAbort)
    stream?.destroy()
    await writer?.close().catch(() => {})
    await reader?.close().catch(() => {})
    await removeOwnedPaths(paths)
  }
}

function stateOf(source: VerifiedSource): SnapshotState {
  const state =
    typeof source === 'object' && source !== null
      ? registry.get(source)
      : undefined
  if (!state) throw new OrganizerSourceError('unsupported-for-apply')
  return state
}

/** Serializes snapshot I/O so disposal never races a read. */
function serialized<T>(
  state: SnapshotState,
  signal: AbortSignal | undefined,
  op: (handle: FileHandle) => Promise<T>,
): Promise<T> {
  if (state.status !== 'open')
    return Promise.reject(
      new OrganizerSourceError(
        state.status === 'closed' ? 'cancelled' : 'source-changed',
      ),
    )
  const run = state.tail.then(async () => {
    if (state.status !== 'open' || !state.handle)
      throw new OrganizerSourceError(
        state.status === 'invalid' ? 'source-changed' : 'cancelled',
      )
    checkSignal(signal)
    try {
      return await op(state.handle)
    } catch (error) {
      if (
        error instanceof OrganizerSourceError &&
        error.code === 'source-changed'
      )
        if (state.status === 'open') state.status = 'invalid'
      throw error
    }
  })
  state.tail = run.catch(() => {})
  return run
}

async function readExactAt(
  handle: FileHandle,
  target: Uint8Array,
  position: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  let filled = 0
  while (filled < target.byteLength) {
    const length = Math.min(
      ORGANIZER_SOURCE_CHUNK_BYTES,
      target.byteLength - filled,
    )
    const { bytesRead } = await handle.read(
      target,
      filled,
      length,
      position + filled,
    )
    checkSignal(signal)
    if (bytesRead <= 0) throw new OrganizerSourceError('source-changed')
    filled += bytesRead
  }
}

async function assertSize(handle: FileHandle, size: number): Promise<void> {
  if ((await handle.stat()).size !== size)
    throw new OrganizerSourceError('source-changed')
}

/** Registered facts for a live token; refuses fabricated or closed tokens. */
export function verifiedSourceFacts(source: VerifiedSource): {
  readonly versionId: string
  readonly sha256: string
  readonly size: number
} {
  const state = stateOf(source)
  if (state.status !== 'open')
    throw new OrganizerSourceError(
      state.status === 'closed' ? 'cancelled' : 'source-changed',
    )
  return Object.freeze({
    versionId: state.versionId,
    sha256: state.sha256,
    size: state.size,
  })
}

/**
 * Returns a fresh copy of `length` snapshot bytes at `offset`. Short reads or
 * a changed snapshot size invalidate the token.
 */
export function readVerifiedRange(
  source: VerifiedSource,
  offset: number,
  length: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let state: SnapshotState
  try {
    state = stateOf(source)
  } catch (error) {
    return Promise.reject(error)
  }
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    length > ORGANIZER_SOURCE_MAX_READ_BYTES ||
    offset + length > state.size
  )
    return Promise.reject(new RangeError('Range outside the verified source'))
  return serialized(state, signal, async (handle) => {
    await assertSize(handle, state.size)
    const out = new Uint8Array(length)
    await readExactAt(handle, out, offset, signal)
    checkSignal(signal)
    return out
  })
}

/**
 * Bounded full rehash of the private snapshot against the registered digest,
 * used before build output begins and before a successful result check.
 */
export async function rehashVerifiedSource(
  source: VerifiedSource,
  signal?: AbortSignal,
): Promise<{ readonly ok: true } | SourceRefusal> {
  try {
    const state = stateOf(source)
    return await serialized(state, signal, async (handle) => {
      await assertSize(handle, state.size)
      const hash = createHash('sha256')
      const buffer = new Uint8Array(ORGANIZER_SOURCE_CHUNK_BYTES)
      for (let position = 0; position < state.size;) {
        const target = buffer.subarray(
          0,
          Math.min(buffer.byteLength, state.size - position),
        )
        await readExactAt(handle, target, position, signal)
        hash.update(target)
        position += target.byteLength
      }
      await assertSize(handle, state.size)
      checkSignal(signal)
      if (hash.digest('hex') !== state.sha256)
        throw new OrganizerSourceError('source-changed')
      return { ok: true } as const
    })
  } catch (error) {
    if (error instanceof OrganizerSourceError) return refusal(error.code)
    return refusal('storage-unavailable')
  }
}

/**
 * Idempotent: marks authority closed before awaiting, lets an in-flight read
 * settle, then closes the handle and removes only this snapshot's own paths.
 * Removal failure rejects and retains ownership for another disposal or
 * retryOrganizerSourceCleanup(). Authority stays closed even after recovery.
 * Unknown objects own nothing and are ignored.
 */
export function disposeVerifiedSource(source: VerifiedSource): Promise<void> {
  const state =
    typeof source === 'object' && source !== null
      ? registry.get(source)
      : undefined
  if (!state) return Promise.resolve()
  if (state.disposal) return state.disposal
  state.status = 'closed'
  state.disposal = (async () => {
    await state.tail
    const handle = state.handle
    await handle?.close()
    state.handle = null
    if (!(await removeOwnedPaths(state.paths)))
      throw new OrganizerSourceError('storage-unavailable')
    state.paths = null
  })().catch((error: unknown) => {
    state.disposal = null
    throw error
  })
  return state.disposal
}
