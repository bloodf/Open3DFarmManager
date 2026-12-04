// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
// Source: src/orca_print_calculator/core.py (_decode, _read_head, read_gcode_parts)

/** First head read, in bytes (source HEAD_BYTES). */
export const GCODE_WINDOW_HEAD_BYTES = 4096
/** Head text never covers more than this many bytes (source HEAD_CAP). */
export const GCODE_WINDOW_HEAD_CAP = 512 * 1024
/** Each head extension read, in bytes (source literal 64 * 1024). */
export const GCODE_WINDOW_HEAD_STEP = 64 * 1024
/** Tail window, in bytes (source TAIL_BYTES). */
export const GCODE_WINDOW_TAIL_BYTES = 192 * 1024
/**
 * Most bytes the source head loop can read before stopping: one first read
 * plus extensions until the buffer reaches HEAD_CAP.
 */
export const GCODE_WINDOW_HEAD_READ_MAX =
  GCODE_WINDOW_HEAD_BYTES +
  Math.ceil(
    (GCODE_WINDOW_HEAD_CAP - GCODE_WINDOW_HEAD_BYTES) / GCODE_WINDOW_HEAD_STEP,
  ) *
    GCODE_WINDOW_HEAD_STEP
/** Local bound on supplied chunk lists; not a source constant. */
export const GCODE_WINDOW_MAX_CHUNKS = 1024

/**
 * Explicit byte snapshot of one G-code file. `headChunks` are contiguous bytes
 * from offset 0; `tailChunks` are contiguous bytes that end at `sizeBytes`.
 * The caller performs any I/O; this module never touches the filesystem.
 */
export type GcodeWindowSnapshot = {
  readonly kind: 'snapshot'
  readonly sizeBytes: number
  readonly headChunks: readonly Uint8Array[]
  readonly tailChunks: readonly Uint8Array[]
}

/** Source `open`/`read` failure, supplied as data (PermissionError, FileNotFoundError, OSError). */
export type GcodeReadFailure = {
  readonly kind: 'read-failed'
  readonly code: 'denied' | 'missing' | 'io'
}

export type GcodeWindowsInput = GcodeWindowSnapshot | GcodeReadFailure

export type GcodeWindowsRefusalReason =
  | 'denied'
  | 'missing'
  | 'io'
  | 'invalid-snapshot'
  | 'oversized-window'
  | 'head-incomplete'
  | 'tail-incomplete'
  | 'inconsistent-snapshot'

export type GcodeWindowsResult =
  | {
      readonly ok: true
      /** Decoded head text, cut after the CONFIG_BLOCK_END line when present. */
      readonly head: string
      /** Decoded last TAIL_BYTES of the file (or the whole file when shorter). */
      readonly tail: string
      /** Bytes the source head loop read before stopping. */
      readonly headBytesRead: number
    }
  | {
      readonly ok: false
      readonly reason: GcodeWindowsRefusalReason
      /** Accessible pt-BR copy for the refusal. */
      readonly message: string
      /** For `head-incomplete`: head bytes needed from offset 0. */
      readonly requiredHeadBytes?: number
    }

const REFUSAL_COPY: Readonly<Record<GcodeWindowsRefusalReason, string>> = {
  denied: 'Sem permissão para ler o arquivo G-code.',
  missing: 'Arquivo G-code não encontrado.',
  io: 'Não foi possível ler o arquivo G-code.',
  'invalid-snapshot': 'Os dados do arquivo G-code são inválidos.',
  'oversized-window':
    'Os trechos enviados do arquivo G-code excedem o limite permitido.',
  'head-incomplete':
    'O início do arquivo G-code está incompleto. Envie mais bytes do começo.',
  'tail-incomplete':
    'O final do arquivo G-code está incompleto. Envie o trecho final completo.',
  'inconsistent-snapshot':
    'O início e o final enviados do arquivo G-code não coincidem.',
}

function refuse(
  reason: GcodeWindowsRefusalReason,
  requiredHeadBytes?: number,
): GcodeWindowsResult {
  return requiredHeadBytes === undefined
    ? { ok: false, reason, message: REFUSAL_COPY[reason] }
    : { ok: false, reason, message: REFUSAL_COPY[reason], requiredHeadBytes }
}

/** Source `_decode`: UTF-8 with U+FFFD replacement; a leading BOM is kept. */
function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

/** Call only after `chunksLength` accepted the same list. */
function joinChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function chunksLength(chunks: readonly Uint8Array[]): number | null {
  if (!Array.isArray(chunks) || chunks.length > GCODE_WINDOW_MAX_CHUNKS)
    return null
  let total = 0
  for (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) return null
    total += chunk.length
  }
  return total
}

type HeadOutcome =
  | { readonly ok: true; readonly text: string; readonly bytesRead: number }
  | { readonly ok: false; readonly required: number }

/** Source `_read_head` over a byte prefix instead of a file handle. */
function readHead(prefix: Uint8Array, sizeBytes: number): HeadOutcome {
  let position = 0
  const read = (n: number): Uint8Array | number => {
    const end = Math.min(position + n, sizeBytes)
    if (end > prefix.length) return end
    const bytes = prefix.subarray(position, end)
    position = end
    return bytes
  }

  const first = read(GCODE_WINDOW_HEAD_BYTES)
  if (typeof first === 'number') return { ok: false, required: first }
  let length = first.length
  while (length < GCODE_WINDOW_HEAD_CAP) {
    const text = decode(prefix.subarray(0, length))
    if (text.includes('CONFIG_BLOCK_END')) break
    if (text.includes('EXECUTABLE_BLOCK_START')) break
    if (
      text.includes('HEADER_BLOCK_END') &&
      !text.includes('CONFIG_BLOCK_START')
    )
      break // Orca layout: config is at the end of the file, not here
    const more = read(GCODE_WINDOW_HEAD_STEP)
    if (typeof more === 'number') return { ok: false, required: more }
    if (more.length === 0) break
    length += more.length
  }

  let cut = decode(prefix.subarray(0, Math.min(length, GCODE_WINDOW_HEAD_CAP)))
  const end = cut.indexOf('CONFIG_BLOCK_END')
  if (end !== -1) {
    const nl = cut.indexOf('\n', end)
    cut = cut.slice(0, nl !== -1 ? nl : cut.length)
  }
  return { ok: true, text: cut, bytesRead: length }
}

/**
 * Port of `read_gcode_parts`: returns the bounded (head, tail) text of one
 * G-code file from an explicit byte snapshot. Short files and invalid UTF-8
 * bytes succeed, as in the source. Read failures arrive as data and map to the
 * source `CoreError` codes; the source exception detail is not carried.
 */
export function extractGcodeWindows(
  input: GcodeWindowsInput,
): GcodeWindowsResult {
  if (typeof input !== 'object' || input === null)
    return refuse('invalid-snapshot')
  if (input.kind === 'read-failed') {
    const { code } = input
    return code === 'denied' || code === 'missing' || code === 'io'
      ? refuse(code)
      : refuse('invalid-snapshot')
  }
  if (input.kind !== 'snapshot') return refuse('invalid-snapshot')

  const { sizeBytes } = input
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0)
    return refuse('invalid-snapshot')
  const headLength = chunksLength(input.headChunks)
  const tailLength = chunksLength(input.tailChunks)
  if (headLength === null || tailLength === null)
    return refuse('invalid-snapshot')
  if (headLength > sizeBytes || tailLength > sizeBytes)
    return refuse('invalid-snapshot')
  if (headLength > GCODE_WINDOW_HEAD_READ_MAX) return refuse('oversized-window')
  const tailWanted = Math.min(sizeBytes, GCODE_WINDOW_TAIL_BYTES)
  if (tailLength > tailWanted) return refuse('oversized-window')
  if (tailLength < tailWanted) return refuse('tail-incomplete')

  const head = joinChunks(input.headChunks, headLength)
  const tail = joinChunks(input.tailChunks, tailLength)

  const tailStart = sizeBytes - tailLength
  for (let offset = tailStart; offset < headLength; offset += 1) {
    if (head[offset] !== tail[offset - tailStart])
      return refuse('inconsistent-snapshot')
  }

  const headOutcome = readHead(head, sizeBytes)
  if (!headOutcome.ok) return refuse('head-incomplete', headOutcome.required)
  return {
    ok: true,
    head: headOutcome.text,
    tail: decode(tail),
    headBytesRead: headOutcome.bytesRead,
  }
}

/**
 * Builds a bounded snapshot from complete file content already held by the
 * caller, copying only the head and tail windows the source can read.
 * Returns null for malformed or oversized chunk lists.
 */
export function gcodeWindowSnapshotFromContent(
  chunks: readonly Uint8Array[],
): GcodeWindowSnapshot | null {
  const total = chunksLength(chunks)
  if (total === null) return null
  const headEnd = Math.min(total, GCODE_WINDOW_HEAD_READ_MAX)
  const tailStart = total - Math.min(total, GCODE_WINDOW_TAIL_BYTES)
  const head = new Uint8Array(headEnd)
  const tail = new Uint8Array(total - tailStart)
  let offset = 0
  for (const chunk of chunks) {
    const chunkEnd = offset + chunk.length
    if (offset < headEnd)
      head.set(
        chunk.subarray(0, Math.min(chunk.length, headEnd - offset)),
        offset,
      )
    if (chunkEnd > tailStart) {
      const from = Math.max(0, tailStart - offset)
      tail.set(chunk.subarray(from), offset + from - tailStart)
    }
    offset = chunkEnd
  }
  return {
    kind: 'snapshot',
    sizeBytes: total,
    headChunks: [head],
    tailChunks: [tail],
  }
}
