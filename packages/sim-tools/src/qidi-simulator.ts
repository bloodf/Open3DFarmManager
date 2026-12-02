import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

type Upload =
  | { ok: true; key: string; path: string; size: number; content: Buffer }
  | { ok: false; status: number; body?: string }

/**
 * Reads Moonraker's upload form: a file part plus the optional root, path and
 * checksum fields. The checksum carries the SHA256 of the file bytes and is
 * verified before the file is committed.
 * https://moonraker.readthedocs.io/en/latest/external_api/file_manager/
 */
async function readUpload(contentType: string, bytes: Buffer): Promise<Upload> {
  const form = await new Response(new Uint8Array(bytes), {
    headers: { 'content-type': contentType },
  })
    .formData()
    .catch(() => undefined)
  if (!form) return { ok: false, status: 400 }
  const file = form.get('file')
  if (
    form.get('root') !== 'gcodes' ||
    form.has('print') ||
    !(file instanceof File)
  ) {
    return { ok: false, status: 400 }
  }
  const content = Buffer.from(await file.arrayBuffer())
  const directory = form.get('path')
  const path =
    typeof directory === 'string' && directory
      ? `${directory.replace(/^\/+/, '')}/${file.name}`
      : file.name
  const parts = path.split('/')
  // A path that walks out of the root is refused before anything is stored.
  if (parts.some((part) => part === '' || part === '.' || part === '..'))
    return { ok: false, status: 400 }
  const checksum = form.get('checksum') ?? form.get('sha256')
  if (typeof checksum === 'string' && checksum) {
    const digest = createHash('sha256').update(content).digest('hex')
    if (checksum.toLowerCase() !== digest)
      return {
        ok: false,
        status: 422,
        body: JSON.stringify({
          code: 422,
          message: 'File checksum mismatch',
        }),
      }
  }
  return {
    ok: true,
    key: parts.map((part) => encodeURIComponent(part)).join('/'),
    path,
    size: content.byteLength,
    content,
  }
}

/** Moonraker HTTP simulator. Its ephemeral listener is loopback-only. */
export async function startQidiSimulator(fixtures: {
  info: unknown
  state: unknown
  history: unknown
  snapshot: Uint8Array
}) {
  // 'incomplete-receipt' only affects the upload response: the file is
  // stored, but its confirmation never arrives intact.
  let fault:
    'disconnect' | 'timeout' | 'malformed' | 'incomplete-receipt' | undefined
  const requests: string[] = []
  const uploads: string[] = []
  const files = new Map<string, Buffer>()
  let origin = ''
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push(`${request.method} ${request.url}`)
    if (
      request.headers['x-api-key'] !== 'fixture-key' &&
      request.headers.authorization !== 'Bearer fixture-token'
    ) {
      response.writeHead(401).end()
      return
    }
    switch (fault) {
      case 'disconnect':
        request.socket.destroy()
        return
      case 'timeout':
        return
      case 'malformed':
        response.writeHead(200, { 'content-type': 'application/json' }).end('{')
        return
    }
    if (request.method === 'POST' && request.url === '/server/files/upload') {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const bytes = Buffer.concat(chunks)
      const upload = await readUpload(
        request.headers['content-type'] ?? '',
        bytes,
      )
      if (!upload.ok) {
        if (upload.body)
          response
            .writeHead(upload.status, { 'content-type': 'application/json' })
            .end(upload.body)
        else response.writeHead(upload.status).end()
        return
      }
      files.set(upload.key, upload.content)
      uploads.push(bytes.toString())
      if (fault === 'incomplete-receipt') {
        response
          .writeHead(201, { 'content-type': 'application/json; charset=UTF-8' })
          .end('{"item":{"root":"gcodes"')
        return
      }
      // Moonraker answers a stored upload with 201 and the bare result, plus a
      // Location header that points at the stored file.
      response
        .writeHead(201, {
          'content-type': 'application/json; charset=UTF-8',
          location: `${origin}/server/files/gcodes/${upload.key}`,
        })
        .end(
          JSON.stringify({
            item: { root: 'gcodes', path: upload.path, size: upload.size },
            action: 'create_file',
            print_started: false,
            print_queued: false,
          }),
        )
      return
    }
    if (request.method !== 'GET') {
      response.writeHead(405).end()
      return
    }
    if (request.url === '/webcam/?action=snapshot') {
      response
        .writeHead(200, { 'content-type': 'image/jpeg' })
        .end(fixtures.snapshot)
      return
    }
    // https://moonraker.readthedocs.io/en/latest/external_api/file_manager/
    if (url.pathname.startsWith('/server/files/gcodes/')) {
      const encodedName = url.pathname.slice('/server/files/gcodes/'.length)
      const file = files.get(encodedName)
      if (!file) response.writeHead(404).end()
      else
        response
          .writeHead(200, { 'content-type': 'application/octet-stream' })
          .end(file)
      return
    }
    if (
      url.pathname === '/printer/objects/query' &&
      fixtures.state !== undefined
    ) {
      const state = fixtures.state as {
        result?: { status?: Record<string, unknown> }
      }
      if (
        state?.result?.status &&
        typeof state.result.status === 'object' &&
        !Array.isArray(state.result.status)
      ) {
        const status = Object.fromEntries(
          Object.entries(state.result.status).filter(([name]) =>
            url.searchParams.has(name),
          ),
        )
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({ ...state, result: { ...state.result, status } }),
          )
        return
      }
    }
    const payloads: Record<string, unknown> = {
      '/server/info': fixtures.info,
      '/printer/objects/query': fixtures.state,
      '/server/history/list?limit=50&order=desc': fixtures.history,
    }
    const path =
      url.pathname === '/printer/objects/query'
        ? url.pathname
        : (request.url ?? '')
    const payload = Object.hasOwn(payloads, path) ? payloads[path] : undefined
    if (payload === undefined) {
      response.writeHead(404).end()
      return
    }
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(payload))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Expected TCP listener')
  origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    requests,
    uploads,
    setFault(value: typeof fault) {
      fault = value
    },
    close() {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
      server.closeAllConnections()
      return closed
    },
  }
}
