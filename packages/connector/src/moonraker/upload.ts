import { createReadStream } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'

export type MoonrakerUploadFailure =
  'unauthorized' | 'too-large' | 'timeout' | 'aborted' | 'offline'

export class MoonrakerUploadError extends Error {
  readonly reason: MoonrakerUploadFailure
  constructor(reason: MoonrakerUploadFailure) {
    super(`Moonraker upload failed: ${reason}`)
    this.name = 'MoonrakerUploadError'
    this.reason = reason
  }
}

const MAX_RECEIPT_BYTES = 64 * 1024
const UPLOAD_PREFIX = '/server/files/gcodes/'

// Relative path under the gcodes root; no absolute, empty, dot or control parts.
// A lone surrogate would be sent as U+FFFD and stored under another name.
function uploadPath(name: string): string[] | undefined {
  const filename = name.replace(/[\r\n"\\]/g, '_')
  const parts = filename.split('/')
  return /[\x00-\x1f\x7f]/.test(filename) ||
    /\p{Surrogate}/u.test(filename) ||
    parts.some((part) => part === '' || part === '.' || part === '..')
    ? undefined
    : parts
}

async function readReceipt(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > MAX_RECEIPT_BYTES) return undefined
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    )
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// Location must name the same origin and, decoded once per component, the same file.
function locationMatches(
  location: string | null,
  origin: string,
  parts: string[],
): boolean {
  if (!location || /(^|\/)(\.|%2e){1,2}(\/|$|[?#])/i.test(location))
    return false
  try {
    const url = new URL(location, origin)
    if (url.origin !== new URL(origin).origin || url.search || url.hash)
      return false
    if (!url.pathname.startsWith(UPLOAD_PREFIX)) return false
    const decoded = url.pathname
      .slice(UPLOAD_PREFIX.length)
      .split('/')
      .map((part) => decodeURIComponent(part))
    return (
      decoded.length === parts.length &&
      decoded.every((part, index) => part === parts[index])
    )
  } catch {
    return false
  }
}

function receiptMatches(receipt: unknown, path: string, size: number): boolean {
  if (typeof receipt !== 'object' || receipt === null) return false
  const body = receipt as Record<string, unknown>
  const item = body.item as Record<string, unknown> | null | undefined
  return (
    typeof item === 'object' &&
    item !== null &&
    item.root === 'gcodes' &&
    item.path === path &&
    item.size === size &&
    body.action === 'create_file' &&
    (body.print_started === undefined || body.print_started === false) &&
    (body.print_queued === undefined || body.print_queued === false)
  )
}

/**
 * Resolves only on a 201 receipt that names the exact stored path, byte count
 * and Location. A rejection after the request starts does not prove nothing
 * was stored; callers must not retry it automatically.
 */
export async function uploadMoonrakerFile(input: {
  origin: string
  apiKey?: string
  filePath: string
  name: string
  signal: AbortSignal
}): Promise<void> {
  const parts = uploadPath(input.name)
  if (!parts) throw new MoonrakerUploadError('offline')
  if (input.signal.aborted) throw new MoonrakerUploadError('aborted')
  const filename = parts.join('/')
  const directory = parts.slice(0, -1).join('/')
  const basename = parts.slice(-1).join('')
  const boundary = `----connector-${randomUUID()}`
  const file = createReadStream(input.filePath)
  // An open can fail before the body is read; the body iterator still throws it.
  file.on('error', () => {})
  const timeout = AbortSignal.timeout(30_000)
  const signal = AbortSignal.any([input.signal, timeout])
  const digest = createHash('sha256')
  let size = 0
  let streamed = false
  async function* form() {
    yield `--${boundary}\r\nContent-Disposition: form-data; name="root"\r\n\r\ngcodes\r\n`
    if (directory)
      yield `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n${directory}\r\n`
    yield `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${basename}"\r\nContent-Type: application/octet-stream\r\n\r\n`
    for await (const chunk of file as AsyncIterable<Buffer>) {
      size += chunk.byteLength
      digest.update(chunk)
      yield chunk
    }
    // Trailing checksum: Moonraker compares it to the streamed digest (422).
    yield `\r\n--${boundary}\r\nContent-Disposition: form-data; name="checksum"\r\n\r\n${digest.digest('hex')}\r\n--${boundary}--\r\n`
    streamed = true
  }
  const body = Readable.from(form())
  try {
    const response = await fetch(`${input.origin}/server/files/upload`, {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        ...(input.apiKey ? { 'X-Api-Key': input.apiKey } : {}),
      },
      body: body as unknown as BodyInit,
      duplex: 'half',
      signal,
      redirect: 'error',
    } as RequestInit & { duplex: 'half' })
    if (response.status !== 201) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403)
        throw new MoonrakerUploadError('unauthorized')
      if (response.status === 413) throw new MoonrakerUploadError('too-large')
      throw new MoonrakerUploadError('offline')
    }
    const receipt = await readReceipt(response)
    if (
      !streamed ||
      !receiptMatches(receipt, filename, size) ||
      !locationMatches(response.headers.get('location'), input.origin, parts)
    )
      throw new MoonrakerUploadError('offline')
  } catch (error) {
    if (error instanceof MoonrakerUploadError) throw error
    throw new MoonrakerUploadError(
      input.signal.aborted
        ? 'aborted'
        : timeout.aborted
          ? 'timeout'
          : 'offline',
    )
  } finally {
    body.destroy()
    file.destroy()
  }
}
