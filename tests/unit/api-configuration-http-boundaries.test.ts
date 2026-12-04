import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createError } from 'nuxt/server'
import {
  configurationAuthorityRequest,
  configurationBootstrapRequest,
  configurationReceiptRequest,
  readConfigurationBody,
  type ConfigurationHttpRuntime,
} from '../../apps/farm/server/services/configuration-http.ts'

// Pure in-process double: no cookie unsealing, password hashing or database.
const session = vi.hoisted(() => ({
  authResponse: vi.fn(),
  authenticatedSession: vi.fn(),
  sealedSessionRecordId: vi.fn(),
}))
vi.mock(
  '../../apps/farm/server/services/authenticated-session.ts',
  () => session,
)

const origin = 'https://farm.example.invalid'
const farmId = '22222222-2222-4222-8222-222222222222'
const agentId = '33333333-3333-4333-8333-333333333333'
const keyId = '44444444-4444-4444-8444-444444444444'
const otherId = '55555555-5555-4555-8555-555555555555'
const sessionRecordId = 'sealed-session'
const digest = 'A'.repeat(43)

const challengeBody = {
  browserProofWire: 'browser-proof',
  connectorProofWire: 'connector-proof',
  admissionNonce: digest,
  action: 'prepare',
  operationId: otherId,
  expectedRevision: 0,
  targetSha256: digest,
}
const receiptBody = { keyId, receiptWire: 'signed-receipt' }
const registered = {
  ok: true,
  assignmentId: otherId,
  printerKey: 'printer-synthetic',
  receiptSha256: digest,
  status: 'active',
  replayed: false,
  inventoryAckWire: 'ack',
}

function fixture() {
  const consumeLimit = vi.fn(async () => true)
  const authority = {
    issuerKid: 'issuer-1',
    issueChallenge: vi.fn(),
    issueCapability: vi.fn(),
  }
  const registration = { register: vi.fn(), bootstrap: vi.fn() }
  const runtime = {
    auth: { origin, credentials: { consumeLimit } },
    authority,
    registration,
  } as unknown as ConfigurationHttpRuntime
  const services = [
    authority.issueChallenge,
    authority.issueCapability,
    registration.register,
    registration.bootstrap,
  ]
  return { runtime, authority, registration, consumeLimit, services }
}
function post(body: unknown, headers: Record<string, string> = {}) {
  return {
    req: new Request(origin + '/api/configuration', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    res: { headers: new Headers() },
  }
}
const get = (query: string) => ({
  req: new Request(origin + '/api/configuration' + query),
  res: { headers: new Headers() },
})
function streamed(
  source: UnderlyingDefaultSource<Uint8Array>,
  headers: Record<string, string> = {},
) {
  return new Request(origin + '/api/configuration', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: new ReadableStream(source),
    duplex: 'half',
  } as RequestInit)
}
const bytes = (...chunks: Uint8Array[]) => ({
  start(controller: ReadableStreamDefaultController<Uint8Array>) {
    for (const chunk of chunks) controller.enqueue(chunk)
    controller.close()
  },
})

beforeEach(() => {
  vi.resetAllMocks()
  session.authenticatedSession.mockResolvedValue({ accountId: 'owner' })
  session.sealedSessionRecordId.mockResolvedValue(sessionRecordId)
})
afterEach(() => {
  vi.useRealTimers()
})

test('receipt identity comes only from the sealed session and the route farm', async () => {
  const f = fixture()
  f.registration.register.mockResolvedValue(registered)
  const send = (body: unknown, farm = farmId) =>
    configurationReceiptRequest(post(body), f.runtime, { farmId: farm })
  for (const injected of [
    { farmId: otherId },
    { sessionRecordId: 'attacker' },
    { agentId },
    { status: 'active' },
    { expectedRevision: 1 },
  ])
    await expect(send({ ...receiptBody, ...injected })).rejects.toMatchObject({
      status: 400,
    })
  for (const body of [
    { keyId },
    { receiptWire: 'signed-receipt' },
    { keyId, receiptWire: '' },
    { keyId, receiptWire: 'x'.repeat(8193) },
    { keyId, receiptWire: { wire: 'nested' } },
    [receiptBody],
    'null',
  ])
    await expect(send(body)).rejects.toMatchObject({ status: 400 })
  for (const farm of ['', 'farm', 'AAAAAAAA-2222-4222-8222-222222222222'])
    await expect(send(receiptBody, farm)).rejects.toMatchObject({
      status: 400,
    })
  expect(f.registration.register).not.toHaveBeenCalled()

  await send(receiptBody)
  expect(f.registration.register.mock.calls).toEqual([
    [{ sessionRecordId, farmId, request: receiptBody }],
  ])
})

test('no receipt is reported applied before registration resolves', async () => {
  const f = fixture()
  let commit!: (value: unknown) => void
  f.registration.register.mockReturnValue(
    new Promise((resolve) => (commit = resolve)),
  )
  let settled = false
  const response = configurationReceiptRequest(post(receiptBody), f.runtime, {
    farmId,
  }).finally(() => (settled = true))
  await vi.waitFor(() => expect(f.registration.register).toHaveBeenCalled())
  await new Promise((resolve) => setImmediate(resolve))
  expect(settled).toBe(false)
  commit({ ...registered, internalRow: 'not for the browser' })
  const { ok: _ok, ...published } = registered
  expect(await response).toStrictEqual(published)
})

test('service refusals and crashes become errors after exactly one attempt', async () => {
  const f = fixture()
  const send = () =>
    configurationReceiptRequest(post(receiptBody), f.runtime, { farmId })
  for (const [reason, status] of [
    ['invalid-input', 400],
    ['denied', 403],
    ['conflict', 409],
    ['capacity', 503],
    ['storage-unavailable', 503],
  ] as const) {
    f.registration.register.mockReset().mockResolvedValue({ ok: false, reason })
    await expect(send(), reason).rejects.toMatchObject({ status })
    expect(f.registration.register).toHaveBeenCalledTimes(1)
  }
  f.registration.register
    .mockReset()
    .mockRejectedValue(new Error('private storage detail'))
  const error = await send().catch((value: unknown) => value)
  expect(error).toMatchObject({
    status: 503,
    message:
      'Configuração de impressoras indisponível. Não repita automaticamente.',
  })
  expect(f.registration.register).toHaveBeenCalledTimes(1)
})

test('malformed staged changes never reach the authority', async () => {
  const f = fixture()
  const { targetSha256: _omitted, ...untargeted } = challengeBody
  for (const body of [
    untargeted,
    { ...challengeBody, expectedRevision: -1 },
    { ...challengeBody, expectedRevision: 0.5 },
    { ...challengeBody, expectedRevision: '0' },
    { ...challengeBody, expectedRevision: 2_147_483_647 },
    { ...challengeBody, operationId: 'operation' },
    { ...challengeBody, targetSha256: digest + 'A' },
    { ...challengeBody, target: { endpoint: '192.168.77.50' } },
    { ...challengeBody, farmId },
    { admissionProofWire: 'proof' },
  ])
    await expect(
      configurationAuthorityRequest(post(body), f.runtime, 'challenges'),
    ).rejects.toMatchObject({ status: 400 })
  for (const body of [
    challengeBody,
    {},
    { admissionProofWire: '' },
    { admissionProofWire: 'proof', operationId: otherId },
  ])
    await expect(
      configurationAuthorityRequest(post(body), f.runtime, 'capabilities'),
    ).rejects.toMatchObject({ status: 400 })
  for (const service of f.services) expect(service).not.toHaveBeenCalled()
})

test('a malformed authority success is never forwarded as a grant', async () => {
  const f = fixture()
  f.authority.issueChallenge.mockResolvedValue({
    ok: true,
    challenge: { challenge_id: otherId },
  })
  f.authority.issueCapability.mockResolvedValue({
    ok: true,
    capability: { capability_id: otherId },
  })
  await expect(
    configurationAuthorityRequest(post(challengeBody), f.runtime, 'challenges'),
  ).rejects.toMatchObject({ status: 503 })
  await expect(
    configurationAuthorityRequest(
      post({ admissionProofWire: 'proof' }),
      f.runtime,
      'capabilities',
    ),
  ).rejects.toMatchObject({ status: 503 })
  expect(f.authority.issueChallenge).toHaveBeenCalledTimes(1)
  expect(f.authority.issueCapability).toHaveBeenCalledTimes(1)
})

test('bootstrap binds exactly one farm, connector and key to the session', async () => {
  const f = fixture()
  f.registration.bootstrap.mockResolvedValue({
    ok: true,
    revision: 7,
    issuerKid: 'not-the-runtime-issuer',
  })
  const scope = { farmId, agentId }
  for (const query of [
    `?keyId=${keyId}&keyId=${otherId}`,
    `?keyId=${keyId}&farmId=${otherId}`,
    `?farmId=${otherId}`,
  ])
    await expect(
      configurationBootstrapRequest(get(query), f.runtime, scope),
    ).rejects.toMatchObject({ status: 400 })
  for (const target of [
    { farmId: 'farm', agentId },
    { farmId, agentId: 'agent' },
  ])
    await expect(
      configurationBootstrapRequest(get(`?keyId=${keyId}`), f.runtime, target),
    ).rejects.toMatchObject({ status: 400 })
  expect(f.registration.bootstrap).not.toHaveBeenCalled()

  expect(
    await configurationBootstrapRequest(
      get(`?keyId=${keyId}`),
      f.runtime,
      scope,
    ),
  ).toStrictEqual({ revision: 7, issuerKid: 'issuer-1' })
  expect(f.registration.bootstrap.mock.calls).toEqual([
    [{ sessionRecordId, farmId, agentId, keyId }],
  ])
})

test('no service runs without a session and an available rate limit', async () => {
  const f = fixture()
  const send = () =>
    configurationReceiptRequest(post(receiptBody), f.runtime, { farmId })
  const unauthorized = createError({ status: 401, message: 'sem sessão' })
  session.authenticatedSession.mockRejectedValueOnce(unauthorized)
  await expect(send()).rejects.toMatchObject({ status: 401 })
  session.sealedSessionRecordId.mockRejectedValueOnce(unauthorized)
  await expect(send()).rejects.toMatchObject({ status: 401 })
  expect(f.consumeLimit).not.toHaveBeenCalled()
  f.consumeLimit.mockRejectedValueOnce(new Error('limit storage down'))
  await expect(send()).rejects.toMatchObject({ status: 503 })
  f.consumeLimit.mockResolvedValueOnce(false)
  await expect(send()).rejects.toMatchObject({ status: 429 })
  expect(f.consumeLimit).toHaveBeenLastCalledWith(
    's',
    `configuration:v1:receipts:${sessionRecordId}`,
  )
  for (const service of f.services) expect(service).not.toHaveBeenCalled()
})

test('a ninth concurrent request is refused and finished slots are reused', async () => {
  const f = fixture()
  const release: (() => void)[] = []
  f.registration.register.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        const index = release.length
        release.push(() =>
          index % 2 ? reject(new Error('lost')) : resolve(registered),
        )
      }),
  )
  const send = () =>
    configurationReceiptRequest(post(receiptBody), f.runtime, { farmId })
  const held = Array.from({ length: 8 }, send)
  const outcomes = Promise.allSettled(held)
  await vi.waitFor(() => expect(release).toHaveLength(8))
  session.authenticatedSession.mockClear()
  await expect(send()).rejects.toMatchObject({ status: 503 })
  expect(session.authenticatedSession).not.toHaveBeenCalled()
  expect(f.registration.register).toHaveBeenCalledTimes(8)
  for (const finish of release) finish()
  await outcomes

  f.registration.register.mockResolvedValue(registered)
  const reused = await Promise.all(Array.from({ length: 8 }, send))
  expect(reused).toHaveLength(8)
})

test('body reads refuse lying lengths, invalid UTF-8 and fragmented input', async () => {
  const json = new TextEncoder().encode('{"a":1}')
  const read = (request: Request, limit = 4096) =>
    readConfigurationBody(request, limit)
  expect(
    await read(streamed(bytes(json), { 'content-length': '7' }), 7),
  ).toEqual({ a: 1 })
  for (const length of ['6', '8', '07', '-1', '7, 7'])
    await expect(
      read(streamed(bytes(json), { 'content-length': length })),
      length,
    ).rejects.toMatchObject({ status: 400 })
  // A declared oversize is refused before the body is consumed.
  const declared = streamed(bytes(json), { 'content-length': '8' })
  await expect(read(declared, 7)).rejects.toMatchObject({ status: 413 })
  expect(declared.bodyUsed).toBe(false)
  // Actual bytes are bounded even when no length is declared.
  await expect(read(streamed(bytes(json)), 6)).rejects.toMatchObject({
    status: 413,
  })
  await expect(
    read(streamed(bytes(Uint8Array.of(0x22, 0xc3, 0x28, 0x22)))),
  ).rejects.toMatchObject({ status: 400 })
  await expect(
    read(streamed(bytes(...Array(1025).fill(Uint8Array.of(0x20))))),
  ).rejects.toMatchObject({ status: 413 })
})

test('a stalled body times out after five seconds and reaches no service', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const cancel = vi.fn()
  const event = {
    req: streamed({ cancel }, { origin }),
    res: { headers: new Headers() },
  }
  let outcome: unknown
  const response = configurationReceiptRequest(event, f.runtime, {
    farmId,
  }).catch((error: unknown) => (outcome = error))
  await vi.advanceTimersByTimeAsync(4999)
  expect(outcome).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  await response
  expect(outcome).toMatchObject({ status: 408 })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(f.registration.register).not.toHaveBeenCalled()
})
