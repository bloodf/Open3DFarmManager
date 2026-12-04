// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import type { Stats } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

/**
 * Port of `threemf._publish`: publish a finished temporary file to a new
 * destination without ever replacing an existing one. A hard link is atomic and
 * refuses to clobber; where links are not supported an exclusive create does
 * the same job. The temporary source stays in place for its owner to remove.
 *
 * Deviation from upstream, for safety: upstream closes the exclusive descriptor
 * and reopens the destination by path for the copy. This port writes through
 * the descriptor it created, so a destination swapped after creation cannot
 * receive the bytes, and cleanup unlinks the destination only while the path
 * still resolves to that same inode.
 *
 * This is a plain filesystem publication. It transforms no archive, sends
 * nothing to a printer and exposes no HTTP surface: callers pass trusted
 * internal absolute paths. It does not fsync, matching upstream.
 */

/** Copy chunk of the fallback; one reusable buffer for the whole file. */
const CHUNK_BYTES = 64 * 1024

export type PreparedArtifactPublishErrorCode = 'exists' | 'invalid-path'

/** A refusal of the no-overwrite contract, or of an unusable path pair. */
export class PreparedArtifactPublishError extends Error {
  readonly code: PreparedArtifactPublishErrorCode
  constructor(code: PreparedArtifactPublishErrorCode, message: string) {
    super(message)
    this.name = 'PreparedArtifactPublishError'
    this.code = code
  }
}

export interface PreparedArtifactPublication {
  /** `hard-link` shares the source inode; `copy` wrote a new one. */
  readonly method: 'hard-link' | 'copy'
  /** Bytes the fallback wrote; a hard link writes none. */
  readonly bytes: number
}

/** Narrow failure seams; both default to real filesystem behaviour. */
export interface PreparedArtifactPublishSeams {
  /** The hard-link attempt. Throw an errno error to exercise the fallback. */
  link?: (existingPath: string, newPath: string) => Promise<void>
  /** Runs before each fallback write with the bytes written so far. */
  beforeWrite?: (bytesWritten: number) => void | Promise<void>
}

const codeOf = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error))
    return undefined
  const { code } = error
  return typeof code === 'string' ? code : undefined
}

/**
 * Unlinks `path` only while it is still the inode this invocation created, so a
 * destination replaced after creation is never removed. Without descriptor
 * metadata nothing can be proven, and the destination is left for review.
 */
const removeOwned = async (
  path: string,
  created: Stats | null,
): Promise<void> => {
  if (!created) return
  const current = await lstat(path).catch(() => null)
  if (!current || current.dev !== created.dev || current.ino !== created.ino)
    return
  await unlink(path).catch(() => {})
}

/** Streams `source` into the exclusively created `handle`. */
const copyInto = async (
  handle: FileHandle,
  source: string,
  seams: PreparedArtifactPublishSeams,
): Promise<number> => {
  const input = await open(source, 'r')
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
    let total = 0
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) return total
      await seams.beforeWrite?.(total)
      let written = 0
      while (written < bytesRead) {
        const { bytesWritten } = await handle.write(
          buffer,
          written,
          bytesRead - written,
          null,
        )
        // A zero-length write would spin here forever.
        if (bytesWritten <= 0) throw new Error('Prepared artifact copy stalled')
        written += bytesWritten
      }
      total += bytesRead
    }
  } finally {
    await input.close()
  }
}

export async function publishPreparedArtifact(
  input: { readonly source: string; readonly destination: string },
  seams: PreparedArtifactPublishSeams = {},
): Promise<PreparedArtifactPublication> {
  const { source, destination: target } = input
  if (!isAbsolute(source) || !isAbsolute(target) || source === target)
    throw new PreparedArtifactPublishError(
      'invalid-path',
      'Prepared artifact paths must be distinct absolute paths',
    )
  const exists = () =>
    new PreparedArtifactPublishError(
      'exists',
      `Prepared artifact destination already exists: ${target}`,
    )

  try {
    await (seams.link ?? link)(source, target)
    return { method: 'hard-link', bytes: 0 }
  } catch (error) {
    if (codeOf(error) === 'EEXIST') throw exists()
    // Upstream falls back on any other OSError; a non-errno failure is a bug.
    if (codeOf(error) === undefined) throw error
  }

  // The exclusive create proves this invocation owns the destination.
  const handle = await open(target, 'wx', 0o644).catch((error: unknown) => {
    if (codeOf(error) === 'EEXIST') throw exists()
    throw error
  })
  let published = false
  let created: Stats | null = null
  try {
    created = await handle.stat()
    const bytes = await copyInto(handle, source, seams)
    published = true
    return { method: 'copy', bytes }
  } finally {
    await handle.close()
    if (!published) await removeOwned(target, created)
  }
}
