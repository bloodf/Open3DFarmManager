import {
  integrationGrantFor,
  integrationProblem,
} from './integration-auth-http.ts'
import {
  uuidPattern,
  type IntegrationPrincipal,
  type IntegrationPrinterRow,
} from './integration-auth.ts'
import { authorizedPrinterForScope } from './integration-telemetry.ts'

export const DEFAULT_MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024

export type JpegValidationFailureReason = 'empty' | 'oversized' | 'invalid-jpeg'

export type JpegValidationResult =
  | { ok: true; bytes: Uint8Array; byteLength: number }
  | { ok: false; reason: JpegValidationFailureReason }

export interface CameraSnapshotFrame {
  bytes: Uint8Array
  capturedAt: string | Date
}

export interface CameraSnapshotProvider {
  capture(printer: IntegrationPrinterRow): Promise<CameraSnapshotFrame | null>
}

export interface CameraSnapshotDeps {
  readPrinter: (printerId: string) => Promise<IntegrationPrinterRow | null>
  isCameraEnabled: (printer: IntegrationPrinterRow) => Promise<boolean>
  snapshotProvider: CameraSnapshotProvider
  maxBytes?: number
}

export interface CameraSnapshotRequest {
  request: Request
  principal: IntegrationPrincipal | undefined
  printerId: string
  headers?: HeadersInit
}

export function validateJpegSnapshot(
  bytes: Uint8Array,
  maxBytes = DEFAULT_MAX_SNAPSHOT_BYTES,
): JpegValidationResult {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)
    return { ok: false, reason: 'empty' }
  if (
    !Number.isInteger(maxBytes) ||
    maxBytes < 4 ||
    bytes.byteLength > maxBytes
  )
    return { ok: false, reason: 'oversized' }
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[bytes.byteLength - 2] !== 0xff ||
    bytes[bytes.byteLength - 1] !== 0xd9
  )
    return { ok: false, reason: 'invalid-jpeg' }
  return { ok: true, bytes, byteLength: bytes.byteLength }
}

export function buildSnapshotResponseHeaders(
  capturedAtIso: string,
  byteLength: number,
  baseHeaders?: HeadersInit,
): Headers {
  const headers = new Headers(baseHeaders)
  headers.set('content-type', 'image/jpeg')
  headers.set('cache-control', 'no-store')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('x-snapshot-captured-at', capturedAtIso)
  headers.set('content-length', String(byteLength))
  return headers
}

function badGatewayProblem(headers?: HeadersInit, detail?: string) {
  const responseHeaders = new Headers(headers)
  responseHeaders.set('content-type', 'application/problem+json')
  responseHeaders.set('cache-control', 'no-store')
  responseHeaders.set('x-content-type-options', 'nosniff')
  return Response.json(
    {
      type: 'https://openfarm.dev/problems/camera-snapshot-invalid',
      title: 'Resposta de imagem inválida da câmera.',
      status: 502,
      code: 'camera-snapshot-invalid',
      ...(detail ? { detail } : {}),
    },
    { status: 502, headers: responseHeaders },
  )
}

function normalizeCapturedAt(value: string | Date): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
}

function toResponseBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  return new Uint8Array(bytes)
}

export function createCameraSnapshotHandler(deps: CameraSnapshotDeps) {
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES

  return async function handleCameraSnapshot(
    input: CameraSnapshotRequest,
  ): Promise<Response> {
    if (new URL(input.request.url).searchParams.size)
      return integrationProblem('invalid-request', input.headers)

    if (!input.principal)
      return integrationProblem('invalid-token', input.headers)

    if (!input.principal.scopes.includes('camera:view'))
      return integrationProblem('insufficient-scope', input.headers)

    const printerId = input.printerId.toLowerCase()
    if (!uuidPattern.test(printerId))
      return integrationProblem('not-found', input.headers)

    try {
      const printer = authorizedPrinterForScope(
        input.principal,
        await deps.readPrinter(printerId),
        printerId,
        'camera:view',
      )
      if (!printer) return integrationProblem('not-found', input.headers)

      const grant = integrationGrantFor(
        input.principal,
        'camera:view',
        printer.farmId,
        printer.id,
      )
      if (!grant) return integrationProblem('not-found', input.headers)

      const enabled = await deps.isCameraEnabled(printer)
      if (!enabled)
        return integrationProblem('service-unavailable', input.headers)

      const frame = await deps.snapshotProvider.capture(printer)
      if (!frame)
        return integrationProblem('service-unavailable', input.headers)

      const validation = validateJpegSnapshot(frame.bytes, maxBytes)
      if (!validation.ok) {
        return badGatewayProblem(
          input.headers,
          validation.reason === 'oversized'
            ? 'Snapshot exceeds maximum allowed JPEG size.'
            : 'Camera returned invalid or non-JPEG snapshot bytes.',
        )
      }

      const capturedAtIso = normalizeCapturedAt(frame.capturedAt)
      if (!capturedAtIso) {
        return badGatewayProblem(
          input.headers,
          'Camera returned an invalid snapshot capture timestamp.',
        )
      }

      const responseHeaders = buildSnapshotResponseHeaders(
        capturedAtIso,
        validation.byteLength,
        input.headers,
      )
      return new Response(toResponseBody(validation.bytes), {
        status: 200,
        headers: responseHeaders,
      })
    } catch {
      return integrationProblem('service-unavailable', input.headers)
    }
  }
}
