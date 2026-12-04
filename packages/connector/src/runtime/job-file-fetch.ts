import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { get } from 'node:https'
import dns from 'node:dns/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MAX_FILE_SIZE } from '../../../farm-protocol/src/file-transfer.ts'
import type { ApiEnvelopeJob } from '../../../farm-protocol/src/api-envelope.ts'
import {
  supportsFileUpload,
  uploadFile,
  type FileUploadTarget,
} from './file-upload.ts'

export class JobFileError extends Error {
  readonly reason:
    | 'unsupported'
    | 'checksum-mismatch'
    | 'too-large'
    | 'download-failed'
    | 'download-refused'
  constructor(reason: JobFileError['reason']) {
    super(reason)
    this.reason = reason
  }
}

/** A destination that cannot be parsed is refused before it is ever used. */
function parseDestination(
  value: string,
  base: string | undefined,
  reason: JobFileError['reason'],
): URL {
  try {
    return base ? new URL(value, base) : new URL(value)
  } catch {
    throw new JobFileError(reason)
  }
}

function isUnsafeAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) {
    const [a = 0, b = 0, c = 0] = address.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    )
  }
  if (version === 6) {
    // WHATWG URL serialization canonicalizes compressed and embedded IPv4 forms.
    const canonical = new URL(`https://[${address}]/`).hostname.slice(1, -1)
    const first = Number.parseInt(canonical.split(':')[0] ?? '', 16)
    // Only native global unicast; exclude mapped, NAT64, local and multicast
    // ranges, plus special-purpose and documentation global prefixes.
    return (
      !(first >= 0x2000 && first <= 0x3fff) ||
      /^2001:(?:[01]?[0-9a-f]{1,2}|db8):/.test(canonical) ||
      canonical.startsWith('2002:') ||
      canonical.startsWith('3fff:')
    )
  }
  return true
}

/** Call only after validating the signed envelope and local printer authority. */
export async function fetchJobFile(input: {
  job: ApiEnvelopeJob
  target: FileUploadTarget
  directory: string
  signal: AbortSignal
  authorize(): boolean
  start(name: string): Promise<void>
  ca?: string | Buffer
  /** Locally provisioned control-plane origin, never derived from the job. */
  trustedControlPlaneOrigin?: string
  timeoutMs?: number
}): Promise<void> {
  const { job, target } = input
  if (
    !supportsFileUpload(target, job.display_name) ||
    /[\\/\x00-\x1f\x7f]/.test(job.display_name) ||
    job.display_name.includes('..')
  )
    throw new JobFileError('unsupported')
  if (job.size_bytes > MAX_FILE_SIZE) throw new JobFileError('too-large')
  await mkdir(input.directory, { recursive: true })
  const path = join(input.directory, randomUUID())
  const signal = AbortSignal.any([
    input.signal,
    AbortSignal.timeout(input.timeoutMs ?? 60_000),
  ])
  try {
    let url = parseDestination(job.file_url, undefined, 'download-failed')
    let redirects = 0
    for (;;) {
      if (url.protocol !== 'https:' || url.username || url.password)
        throw new JobFileError('download-failed')
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      let pinnedLookup: { address: string; family: number }
      try {
        const addresses = isIP(hostname)
          ? [{ address: hostname, family: isIP(hostname) }]
          : await dns.lookup(hostname, { all: true, verbatim: true })
        const trustedOrigin = input.trustedControlPlaneOrigin
          ? new URL(input.trustedControlPlaneOrigin)
          : undefined
        const locallyTrusted =
          trustedOrigin?.protocol === 'https:' &&
          !trustedOrigin.username &&
          !trustedOrigin.password &&
          trustedOrigin.origin === url.origin
        const first = addresses[0]
        if (
          !first ||
          addresses.some(
            ({ address, family }) =>
              isIP(address) !== family ||
              (!locallyTrusted && isUnsafeAddress(address)),
          )
        )
          throw new Error('unsafe address')
        pinnedLookup = first
      } catch {
        throw new JobFileError('download-refused')
      }
      const response = await new Promise<import('node:http').IncomingMessage>(
        (resolve, reject) => {
          const request = get(
            url,
            {
              signal,
              family: pinnedLookup.family,
              ...(input.ca ? { ca: input.ca } : {}),
              lookup: (
                _hostname: string,
                _options: unknown,
                callback: (
                  error: NodeJS.ErrnoException | null,
                  address: string,
                  family: number,
                ) => void,
              ) => callback(null, pinnedLookup.address, pinnedLookup.family),
            },
            resolve,
          )
          request.on('error', reject)
        },
      )
      const location = response.headers.location
      if (
        response.statusCode &&
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        location
      ) {
        response.destroy()
        if (++redirects > 5) throw new JobFileError('download-refused')
        url = parseDestination(location, url.href, 'download-refused')
        continue
      }
      if (response.statusCode !== 200) {
        response.destroy()
        throw new JobFileError('download-failed')
      }
      const length = response.headers['content-length']
      if (length && Number(length) > Math.min(job.size_bytes, MAX_FILE_SIZE)) {
        response.destroy()
        throw new JobFileError('too-large')
      }
      let size = 0
      const hash = createHash('sha256')
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length
          if (size > job.size_bytes || size > MAX_FILE_SIZE)
            return callback(new JobFileError('too-large'))
          hash.update(chunk)
          callback(null, chunk)
        },
      })
      await pipeline(
        response,
        meter,
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        { signal },
      )
      if (size !== job.size_bytes || hash.digest('hex') !== job.sha256)
        throw new JobFileError('checksum-mismatch')
      break
    }
    signal.throwIfAborted()
    if (!input.authorize()) throw new Error('unauthorized')
    await uploadFile({
      target,
      filePath: path,
      name: job.display_name,
      signal,
      authorize: input.authorize,
    })
    signal.throwIfAborted()
    if (!input.authorize()) throw new Error('unauthorized')
    await input.start(job.display_name)
  } finally {
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}
