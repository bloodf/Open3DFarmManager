/**
 * HTTP boundaries of the approval handlers, in front of the real approval
 * service with an in-process store and a fake signed issuer. No listener,
 * session store or database: role, farm and row-lock checks are the store's.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  decideApprovalRequest,
  listApprovalsRequest,
} from '../../apps/farm/server/services/integration-approval-http.ts'
import {
  IntegrationApprovalService,
  type ApprovalEnvelopes,
  type DecideOutcome,
  type HeldItem,
  type IntegrationApprovalStore,
} from '../../apps/farm/server/services/integration-approval.ts'
import type { EnvelopeRecord } from '../../apps/farm/server/services/integration-delivery.ts'

const ORIGIN = 'https://farm.example.invalid'
const account = 'synthetic-session-account'
const farm = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa'
const id = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb'

const item: HeldItem = {
  kind: 'job',
  id,
  farmId: farm,
  appId: 'cccccccc-3333-4ccc-8ccc-cccccccccccc',
  appName: 'Aplicativo sintético',
  grantId: 'dddddddd-4444-4ddd-8ddd-dddddddddddd',
  printerAssignmentId: 'ffffffff-6666-4fff-8fff-ffffffffffff',
  printerKey: 'printer-synthetic',
  agentId: 'eeeeeeee-5555-4eee-8eee-eeeeeeeeeeee',
  summary: 'peca.gcode',
  createdAt: 1,
  expiresAt: 2,
  command: {
    kind: 'job',
    job: {
      file_url: 'https://files.example.invalid/private/peca.gcode',
      sha256: 'ab'.repeat(32),
      size_bytes: 42,
      display_name: 'peca.gcode',
    },
  },
}

function setup() {
  const store = {
    list: vi.fn<IntegrationApprovalStore['list']>(async () => [item]),
    decide: vi.fn<IntegrationApprovalStore['decide']>(async (input) => ({
      kind: 'decided',
      item,
      decision: input.decision,
    })),
    rejectApproved: vi.fn<IntegrationApprovalStore['rejectApproved']>(
      async () => {},
    ),
    expireHeld: vi.fn<IntegrationApprovalStore['expireHeld']>(async () => 0),
  }
  const record = { cmdId: 'synthetic-command', status: 'pending' }
  const envelopes = {
    issue: vi.fn<ApprovalEnvelopes['issue']>(async () => ({
      ok: true,
      record: record as EnvelopeRecord,
      created: true,
    })),
    deliver: vi.fn<ApprovalEnvelopes['deliver']>(async () => 'sent'),
    get: vi.fn<ApprovalEnvelopes['get']>(async () => record as EnvelopeRecord),
  }
  const deps = {
    origin: ORIGIN,
    authenticate: vi.fn(async () => ({ accountId: account })),
    limit: vi.fn(async (_key: string) => {}),
    service: new IntegrationApprovalService({ store, envelopes }),
  }
  const nothingReleased = () => {
    expect(envelopes.issue).not.toHaveBeenCalled()
    expect(envelopes.deliver).not.toHaveBeenCalled()
    expect(store.rejectApproved).not.toHaveBeenCalled()
  }
  return { deps, store, envelopes, nothingReleased }
}

type Body = string | Uint8Array | ReadableStream<Uint8Array> | null

function post(body: Body, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/decision?accountId=intruder`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...headers,
    },
    body: body as BodyInit | null,
    duplex: 'half',
  } as RequestInit)
}

const chunked = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts)
        controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    },
  })

const approve = '{"decision":"approve"}'
const decide = (f: ReturnType<typeof setup>, request: Request) =>
  decideApprovalRequest(request, f.deps, farm, id)

async function expectInvalid(f: ReturnType<typeof setup>, request: Request) {
  const response = await decide(f, request)
  expect(response.status).toBe(400)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({
    code: 'validation-failed',
    message: 'Decisão inválida.',
  })
  expect(f.store.decide).not.toHaveBeenCalled()
  f.nothingReleased()
}

describe('ambiguous or malformed decision bodies', () => {
  it.each([
    ['reject then approve', '{"decision":"reject","decision":"approve"}'],
    ['approve then reject', '{"decision":"approve","decision":"reject"}'],
    ['the same value twice', '{"decision":"approve","decision":"approve"}'],
    ['an escaped name', '{"decision":"reject","d\\u0065cision":"approve"}'],
    ['an invalid first value', '{"decision":null,"decision":"approve"}'],
  ])('refuses a duplicated decision member: %s', async (_name, body) => {
    await expectInvalid(setup(), post(body))
  })

  it.each([
    ['an actor override', '{"decision":"approve","accountId":"intruder"}'],
    ['a farm override', '{"decision":"approve","farmId":"other"}'],
    ['a prototype member', '{"decision":"approve","__proto__":{}}'],
    ['an array', '["approve"]'],
    ['a bare string', '"approve"'],
    ['a second document', `${approve}${approve}`],
    ['an empty body', ''],
    // Valid JSON, one byte over the 1 KiB cap.
    ['an oversized body', approve.padEnd(1025, ' ')],
  ])('refuses %s', async (_name, body) => {
    await expectInvalid(setup(), post(body))
  })

  it('counts the byte cap across chunks', async () => {
    await expectInvalid(
      setup(),
      post(chunked(approve, ' '.repeat(600), ' '.repeat(600))),
    )
  })

  it('refuses invalid UTF-8, a missing body and a compressed body', async () => {
    await expectInvalid(
      setup(),
      post(new Uint8Array([...new TextEncoder().encode(approve), 0xff])),
    )
    await expectInvalid(setup(), post(null))
    await expectInvalid(
      setup(),
      post(approve, { 'content-encoding': 'identity' }),
    )
  })

  it('refuses a body whose stream fails after a complete decision', async () => {
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) controller.enqueue(new TextEncoder().encode(approve))
        else controller.error(new Error('synthetic disconnect'))
      },
    })
    await expectInvalid(setup(), post(body))
  })
})

describe('actor, farm and item binding', () => {
  it('binds the session actor and route ids, then releases once', async () => {
    const f = setup()
    // The cap itself is accepted, split across chunks, with a charset.
    const response = await decide(
      f,
      post(chunked('{"decision":', '"approve"}'.padEnd(1012, ' ')), {
        'content-type': 'Application/JSON; charset=utf-8',
        'x-account-id': 'intruder',
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    // Only the operator-facing view: no file URL, agent or grant.
    expect(await response.json()).toEqual({
      kind: 'job',
      id,
      decision: 'approve',
      status: 'queued',
    })
    expect(f.deps.limit.mock.calls).toEqual([[`approval:${account}`]])
    expect(f.store.decide.mock.calls).toEqual([
      [
        expect.objectContaining({
          accountId: account,
          farmId: farm,
          id,
          decision: 'approve',
        }),
      ],
    ])
    expect(f.envelopes.issue).toHaveBeenCalledTimes(1)
    expect(f.envelopes.issue.mock.calls[0]![0]).toMatchObject({
      farmId: farm,
      resourceId: id,
    })
    expect(f.envelopes.deliver.mock.calls).toEqual([['synthetic-command']])
  })

  it('lists for the session actor without command fields, or refuses', async () => {
    const f = setup()
    const response = await listApprovalsRequest(f.deps, farm)
    expect(response.status).toBe(200)
    const text = await response.text()
    for (const hidden of ['files.example.invalid', item.agentId, item.grantId])
      expect(text).not.toContain(hidden)
    expect(f.store.list.mock.calls[0]!.slice(0, 2)).toEqual([account, farm])

    f.store.list.mockResolvedValue(null)
    const refused = await listApprovalsRequest(f.deps, farm)
    expect(refused.status).toBe(403)
    expect(refused.headers.get('cache-control')).toBe('no-store')
    expect(Object.keys(await refused.json())).toEqual(['code', 'message'])
    f.nothingReleased()
  })
})

describe('refusals release nothing', () => {
  it.each([null, 'null', `${ORIGIN}/`, 'https://evil.example.invalid'])(
    'stops at origin %j before the session or body is touched',
    async (origin) => {
      const f = setup()
      const request = post(approve)
      if (origin === null) request.headers.delete('origin')
      else request.headers.set('origin', origin)
      const response = await decide(f, request)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'forbidden-origin' })
      expect(request.bodyUsed).toBe(false)
      expect(f.deps.authenticate).not.toHaveBeenCalled()
      expect(f.deps.limit).not.toHaveBeenCalled()
      expect(f.store.decide).not.toHaveBeenCalled()
      f.nothingReleased()
    },
  )

  it.each(['authenticate', 'limit'] as const)(
    'propagates a %s refusal without reading the decision',
    async (step) => {
      const f = setup()
      f.deps[step].mockRejectedValue(new Error('synthetic refusal'))
      const request = post(approve)
      await expect(decide(f, request)).rejects.toThrow('synthetic refusal')
      expect(request.bodyUsed).toBe(false)
      expect(f.store.decide).not.toHaveBeenCalled()
      f.nothingReleased()
    },
  )

  it('does not list without a session', async () => {
    const f = setup()
    f.deps.authenticate.mockRejectedValue(new Error('synthetic refusal'))
    await expect(listApprovalsRequest(f.deps, farm)).rejects.toThrow(
      'synthetic refusal',
    )
    expect(f.store.list).not.toHaveBeenCalled()
  })

  it.each<[DecideOutcome, number]>([
    [{ kind: 'forbidden' }, 403],
    [{ kind: 'not-found' }, 404],
    [{ kind: 'conflict' }, 409],
    [{ kind: 'expired', item }, 410],
    [{ kind: 'authority-lost', item }, 409],
    [{ kind: 'version-unavailable', item }, 409],
  ])(
    'answers a stored refusal without item data: %j',
    async (outcome, status) => {
      const f = setup()
      f.store.decide.mockResolvedValue(outcome)
      const response = await decide(f, post(approve))
      expect(response.status).toBe(status)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const body = (await response.json()) as Record<string, string>
      expect(Object.keys(body)).toEqual(['code', 'message'])
      expect(body.code).toBe(outcome.kind)
      f.nothingReleased()
    },
  )
})
