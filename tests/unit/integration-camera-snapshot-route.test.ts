import { beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runtime: vi.fn(),
  pool: vi.fn(),
  enabled: vi.fn(),
}))
vi.mock('nuxt/server', () => ({
  defineEventHandler: (handler: unknown) => handler,
}))
vi.mock('../../apps/farm/server/utils/integration-auth-runtime.ts', () => ({
  integrationAuthRuntime: mocks.runtime,
  integrationAuthPool: mocks.pool,
}))
vi.mock('../../apps/farm/server/utils/integration-telemetry-camera.ts', () => ({
  cameraEnabled: mocks.enabled,
}))
import route from '../../apps/farm/server/api/integrations/v1/camera/[id]/snapshot.get.ts'

const printerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const farmId = '11111111-1111-4111-8111-111111111111'
const principal = {
  appId: '44444444-4444-4444-8444-444444444444',
  scopes: ['camera:view'],
  grants: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      appId: '44444444-4444-4444-8444-444444444444',
      farmId,
      printerAssignmentId: null,
      scopes: ['camera:view'],
      requiresApproval: false,
      createdAt: 1,
      disabledAt: null,
      disabledReason: null,
    },
  ],
}
const printer = {
  id: printerId,
  farmId,
  agentId: '55555555-5555-4555-8555-555555555555',
  printerKey: 'printer',
  sandbox: false,
  state: null,
  observedAt: 1,
}
function event() {
  return {
    req: new Request(
      `https://farm.example.invalid/api/integrations/v1/camera/${printerId}/snapshot`,
    ),
    res: { headers: new Headers({ 'ratelimit-remaining': '4' }) },
    context: { params: { id: printerId }, integrationAuth: principal },
  }
}

describe('actual camera snapshot route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.runtime.mockReturnValue({
      store: { readPrinter: async () => printer },
    })
    mocks.enabled.mockResolvedValue(true)
  })
  test('returns unavailable with the default provider and preserves rate headers', async () => {
    const response = (await route(event() as never)) as Response
    expect(response.status).toBe(503)
    expect(response.headers.get('ratelimit-remaining')).toBe('4')
    expect(response.headers.get('retry-after')).toBe('30')
    expect(await response.json()).toMatchObject({ code: 'service-unavailable' })
    expect(mocks.enabled).toHaveBeenCalledOnce()
  })
  test('fails closed for disabled cameras and runtime failures', async () => {
    mocks.enabled.mockResolvedValue(false)
    expect(((await route(event() as never)) as Response).status).toBe(503)
    mocks.runtime.mockImplementation(() => {
      throw new Error('private')
    })
    const response = (await route(event() as never)) as Response
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private')
  })
})
