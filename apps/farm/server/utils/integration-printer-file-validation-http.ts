import {
  integrationGrantFor,
  integrationProblem,
} from './integration-auth-http.ts'
import {
  uuidPattern,
  type IntegrationPrincipal,
  type IntegrationPrinterRow,
} from './integration-auth.ts'
import {
  DEFAULT_MAX_PRINTER_FILE_BYTES,
  validatePrinterFileUpload,
} from './integration-printer-files.ts'

const MAX_BODY_BYTES = 16 * 1024
class BodyTooLarge extends Error {}

async function readBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) throw new SyntaxError('Empty body')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > MAX_BODY_BYTES) throw new BodyTooLarge()
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode()) as unknown
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

export async function validateIntegrationPrinterFileRequest(
  request: Request,
  principal: IntegrationPrincipal,
  printerId: string,
  reader: { readPrinter(id: string): Promise<IntegrationPrinterRow | null> },
  headers?: HeadersInit,
): Promise<Response> {
  try {
    if (!uuidPattern.test(printerId))
      return integrationProblem('not-found', headers)
    const printer = await reader.readPrinter(printerId)
    if (
      !printer ||
      !integrationGrantFor(principal, 'files:read', printer.farmId, printer.id)
    )
      return integrationProblem('not-found', headers)
    if (
      request.headers
        .get('content-type')
        ?.split(';')[0]
        ?.trim()
        .toLowerCase() !== 'application/json' ||
      request.headers.has('content-encoding')
    )
      return integrationProblem('unsupported-media-type', headers)
    let body: unknown
    try {
      body = await readBody(request)
    } catch (error) {
      return integrationProblem(
        error instanceof BodyTooLarge ? 'payload-too-large' : 'invalid-request',
        headers,
      )
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return integrationProblem('invalid-request', headers)
    const value = body as Record<string, unknown>
    if (
      Object.keys(value).some(
        (key) =>
          !['path', 'sizeBytes', 'sha256', 'autoStart', 'storeOnly'].includes(
            key,
          ),
      ) ||
      typeof value.path !== 'string' ||
      typeof value.sizeBytes !== 'number' ||
      typeof value.sha256 !== 'string' ||
      (value.autoStart !== undefined && value.autoStart !== false) ||
      (value.storeOnly !== undefined && value.storeOnly !== true)
    )
      return integrationProblem('invalid-request', headers)
    const result = validatePrinterFileUpload({
      path: value.path,
      sizeBytes: value.sizeBytes,
      sha256: value.sha256,
      maxBytes: DEFAULT_MAX_PRINTER_FILE_BYTES,
    })
    if (!result.ok)
      return integrationProblem('invalid-request', headers, [
        { pointer: '/body', detail: result.reason },
      ])
    const responseHeaders = new Headers(headers)
    responseHeaders.set('cache-control', 'no-store')
    return Response.json(
      { valid: true, file: result.file },
      { headers: responseHeaders },
    )
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}
