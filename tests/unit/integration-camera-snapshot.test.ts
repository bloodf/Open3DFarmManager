import { readFileSync } from 'node:fs'
import { describe, expect, test, vi } from 'vitest'
import { parse } from 'yaml'
import { integrationPolicy } from '../../apps/farm/server/utils/integration-auth-http.ts'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  buildSnapshotResponseHeaders,
  createCameraSnapshotHandler,
  validateJpegSnapshot,
} from '../../apps/farm/server/utils/integration-camera-snapshot.ts'

const FARM_A = '11111111-1111-4111-8111-111111111111'
const FARM_B = '22222222-2222-4222-8222-222222222222'
const PRINTER_A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PRINTER_B1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const GRANT_A = '33333333-3333-4333-8333-333333333333'
const APP_ID = '44444444-4444-4444-8444-444444444444'
const AGENT_A = '55555555-5555-4555-8555-555555555555'

const VALID_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
])

function makePrinter(
  overrides: Partial<IntegrationPrinterRow> = {},
): IntegrationPrinterRow {
  return {
    id: PRINTER_A1,
    farmId: FARM_A,
    agentId: AGENT_A,
    printerKey: 'printer-a1',
    sandbox: false,
    state: null,
    observedAt: Date.now(),
    ...overrides,
  }
}

function makePrincipal(
  overrides: Partial<IntegrationPrincipal> = {},
): IntegrationPrincipal {
  return {
    appId: APP_ID,
    scopes: ['camera:view'],
    grants: [
      {
        id: GRANT_A,
        appId: APP_ID,
        farmId: FARM_A,
        printerAssignmentId: null,
        scopes: ['camera:view'],
        requiresApproval: false,
        createdAt: 1_700_000_000_000,
        disabledAt: null,
        disabledReason: null,
      },
    ],
    ...overrides,
  }
}

function makeRequest(printerId = PRINTER_A1, query = ''): Request {
  return new Request(
    `https://farm.example.invalid/api/integrations/v1/camera/${printerId}/snapshot${query}`,
    { method: 'GET' },
  )
}

describe('integrationPolicy camera snapshot routing', () => {
  test('registers GET /camera/:id/snapshot with camera:view scope', () => {
    const policy = integrationPolicy(`/camera/${PRINTER_A1}/snapshot`, 'GET')
    expect(policy).toBeDefined()
    expect(policy?.scopes).toEqual(['camera:view'])
    expect(
      integrationPolicy(`/camera/${PRINTER_A1}/snapshot`, 'POST'),
    ).toBeUndefined()
  })
})

describe('validateJpegSnapshot', () => {
  test('accepts valid JPEG bytes within the size cap', () => {
    const result = validateJpegSnapshot(VALID_JPEG)
    expect(result).toEqual({
      ok: true,
      bytes: VALID_JPEG,
      byteLength: VALID_JPEG.byteLength,
    })
  })

  test('rejects empty byte arrays', () => {
    expect(validateJpegSnapshot(new Uint8Array())).toEqual({
      ok: false,
      reason: 'empty',
    })
  })

  test('rejects non-JPEG bytes and truncated JPEGs missing EOI', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    expect(validateJpegSnapshot(pngBytes)).toEqual({
      ok: false,
      reason: 'invalid-jpeg',
    })

    const truncatedJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    expect(validateJpegSnapshot(truncatedJpeg)).toEqual({
      ok: false,
      reason: 'invalid-jpeg',
    })
  })

  test('rejects oversized JPEGs exceeding maxBytes', () => {
    const oversized = new Uint8Array(64)
    oversized[0] = 0xff
    oversized[1] = 0xd8
    oversized[oversized.length - 2] = 0xff
    oversized[oversized.length - 1] = 0xd9

    expect(validateJpegSnapshot(oversized, 32)).toEqual({
      ok: false,
      reason: 'oversized',
    })
    expect(validateJpegSnapshot(oversized, 64).ok).toBe(true)
  })
})

describe('buildSnapshotResponseHeaders', () => {
  test('sets strict JPEG snapshot headers and preserves non-conflicting headers', () => {
    const headers = buildSnapshotResponseHeaders(
      '2026-12-09T04:15:00.000Z',
      VALID_JPEG.byteLength,
      {
        'x-ratelimit-remaining': '59',
        'content-type': 'text/html',
      },
    )
    expect(headers.get('content-type')).toBe('image/jpeg')
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('x-snapshot-captured-at')).toBe(
      '2026-12-09T04:15:00.000Z',
    )
    expect(headers.get('content-length')).toBe(String(VALID_JPEG.byteLength))
    expect(headers.get('x-ratelimit-remaining')).toBe('59')
  })
})

describe('createCameraSnapshotHandler', () => {
  test('delivers valid JPEG snapshot bytes with strict security headers', async () => {
    const capture = vi.fn(async () => ({
      bytes: VALID_JPEG,
      capturedAt: '2026-12-09T04:15:00.000Z',
    }))
    const handler = createCameraSnapshotHandler({
      readPrinter: async (id) => (id === PRINTER_A1 ? makePrinter() : null),
      isCameraEnabled: async () => true,
      snapshotProvider: { capture },
    })

    const response = await handler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
      headers: { 'x-ratelimit-remaining': '42' },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-snapshot-captured-at')).toBe(
      '2026-12-09T04:15:00.000Z',
    )
    expect(response.headers.get('content-length')).toBe(
      String(VALID_JPEG.byteLength),
    )
    expect(response.headers.get('x-ratelimit-remaining')).toBe('42')

    const body = new Uint8Array(await response.arrayBuffer())
    expect(body).toEqual(VALID_JPEG)
    expect(capture).toHaveBeenCalledTimes(1)
  })

  test('returns 403 RFC 9457 problem+json when camera:view scope is missing', async () => {
    const readPrinter = vi.fn(async () => makePrinter())
    const capture = vi.fn(async () => ({
      bytes: VALID_JPEG,
      capturedAt: '2026-12-09T04:15:00.000Z',
    }))
    const handler = createCameraSnapshotHandler({
      readPrinter,
      isCameraEnabled: async () => true,
      snapshotProvider: { capture },
    })

    const response = await handler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal({
        scopes: ['printers:read'],
        grants: [
          {
            id: GRANT_A,
            appId: APP_ID,
            farmId: FARM_A,
            printerAssignmentId: null,
            scopes: ['printers:read'],
            requiresApproval: false,
            createdAt: 1_700_000_000_000,
            disabledAt: null,
            disabledReason: null,
          },
        ],
      }),
      printerId: PRINTER_A1,
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    await expect(response.json()).resolves.toMatchObject({
      type: 'https://openfarm.dev/problems/insufficient-scope',
      status: 403,
      code: 'insufficient-scope',
    })
    expect(readPrinter).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  test('returns 404 RFC 9457 problem+json for cross-tenant printer access', async () => {
    const capture = vi.fn(async () => ({
      bytes: VALID_JPEG,
      capturedAt: '2026-12-09T04:15:00.000Z',
    }))
    const handler = createCameraSnapshotHandler({
      readPrinter: async (id) =>
        id === PRINTER_B1
          ? makePrinter({ id: PRINTER_B1, farmId: FARM_B })
          : null,
      isCameraEnabled: async () => true,
      snapshotProvider: { capture },
    })

    const response = await handler({
      request: makeRequest(PRINTER_B1),
      principal: makePrincipal(),
      printerId: PRINTER_B1,
    })

    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    await expect(response.json()).resolves.toMatchObject({
      type: 'https://openfarm.dev/problems/not-found',
      status: 404,
      code: 'not-found',
    })
    expect(capture).not.toHaveBeenCalled()
  })

  test('returns 502 RFC 9457 problem+json when provider returns non-JPEG bytes', async () => {
    const handler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => true,
      snapshotProvider: {
        capture: async () => ({
          bytes: new TextEncoder().encode('<html>not a jpeg</html>'),
          capturedAt: '2026-12-09T04:15:00.000Z',
        }),
      },
    })

    const response = await handler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    })

    expect(response.status).toBe(502)
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    const problem = (await response.json()) as { code: string }
    expect(problem).toMatchObject({
      type: 'https://openfarm.dev/problems/camera-snapshot-invalid',
      status: 502,
      code: 'camera-snapshot-invalid',
    })
    const spec = parse(
      readFileSync(
        new URL('../../docs/api/openapi-v1.yaml', import.meta.url),
        'utf8',
      ),
    ) as { components: { schemas: { ProblemCode: { enum: string[] } } } }
    expect(spec.components.schemas.ProblemCode.enum).toContain(problem.code)
  })

  test('returns 502 RFC 9457 problem+json when provider returns oversized JPEG bytes', async () => {
    const oversized = new Uint8Array(128)
    oversized[0] = 0xff
    oversized[1] = 0xd8
    oversized[oversized.length - 2] = 0xff
    oversized[oversized.length - 1] = 0xd9

    const handler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => true,
      snapshotProvider: {
        capture: async () => ({
          bytes: oversized,
          capturedAt: '2026-12-09T04:15:00.000Z',
        }),
      },
      maxBytes: 64,
    })

    const response = await handler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    })

    expect(response.status).toBe(502)
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    await expect(response.json()).resolves.toMatchObject({
      type: 'https://openfarm.dev/problems/camera-snapshot-invalid',
      status: 502,
      code: 'camera-snapshot-invalid',
    })
  })

  test('returns 503 RFC 9457 problem+json when camera is offline or provider has no frame', async () => {
    const capture = vi.fn(async () => ({
      bytes: VALID_JPEG,
      capturedAt: '2026-12-09T04:15:00.000Z',
    }))
    const offlineHandler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => false,
      snapshotProvider: { capture },
    })

    const offlineResponse = await offlineHandler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    })

    expect(offlineResponse.status).toBe(503)
    expect(offlineResponse.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    expect(offlineResponse.headers.get('retry-after')).toBe('30')
    await expect(offlineResponse.json()).resolves.toMatchObject({
      type: 'https://openfarm.dev/problems/service-unavailable',
      status: 503,
      code: 'service-unavailable',
    })
    expect(capture).not.toHaveBeenCalled()

    const noFrameHandler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => true,
      snapshotProvider: { capture: async () => null },
    })

    const noFrameResponse = await noFrameHandler({
      request: makeRequest(PRINTER_A1),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    })

    expect(noFrameResponse.status).toBe(503)
    expect(noFrameResponse.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    expect(noFrameResponse.headers.get('retry-after')).toBe('30')
  })

  test('returns 400 when unexpected query parameters are passed', async () => {
    const handler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => true,
      snapshotProvider: { capture: async () => null },
    })

    const response = await handler({
      request: makeRequest(PRINTER_A1, '?quality=high'),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    })

    expect(response.status).toBe(400)
    expect(response.headers.get('content-type')).toBe(
      'application/problem+json',
    )
    await expect(response.json()).resolves.toMatchObject({
      type: 'https://openfarm.dev/problems/invalid-request',
      status: 400,
      code: 'invalid-request',
    })
  })
})

describe('snapshot contract boundaries', () => {
  test('rejects mismatched printer grants before checking camera or capturing', async () => {
    const isCameraEnabled = vi.fn(async () => true)
    const capture = vi.fn(async () => null)
    const principal = makePrincipal()
    principal.grants[0]!.printerAssignmentId = PRINTER_B1
    const handler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled,
      snapshotProvider: { capture },
    })
    const response = await handler({
      request: makeRequest(),
      principal,
      printerId: PRINTER_A1,
    })
    expect(response.status).toBe(404)
    expect(isCameraEnabled).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  test('maps dependency failures to 503 without leaking their details', async () => {
    for (const failure of ['read', 'enabled', 'capture']) {
      const fail = () => {
        throw new Error('private camera address')
      }
      const handler = createCameraSnapshotHandler({
        readPrinter: async () => (failure === 'read' ? fail() : makePrinter()),
        isCameraEnabled: async () => (failure === 'enabled' ? fail() : true),
        snapshotProvider: {
          capture: async () => (failure === 'capture' ? fail() : null),
        },
      })
      const response = await handler({
        request: makeRequest(),
        principal: makePrincipal(),
        printerId: PRINTER_A1,
      })
      expect(response.status).toBe(503)
      expect(await response.text()).not.toContain('private camera address')
    }
  })

  test('rejects invalid capture timestamps and returns only the selected byte view', async () => {
    const buffer = new Uint8Array([7, ...VALID_JPEG, 8])
    const frame = { bytes: buffer.subarray(1, -1), capturedAt: 'bad' }
    const handler = createCameraSnapshotHandler({
      readPrinter: async () => makePrinter(),
      isCameraEnabled: async () => true,
      snapshotProvider: { capture: async () => frame },
    })
    const input = {
      request: makeRequest(),
      principal: makePrincipal(),
      printerId: PRINTER_A1,
    }
    expect((await handler(input)).status).toBe(502)
    frame.capturedAt = '2026-12-09T04:15:00Z'
    const response = await handler(input)
    expect(response.headers.get('content-length')).toBe(
      String(VALID_JPEG.length),
    )
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(VALID_JPEG)
  })
})
