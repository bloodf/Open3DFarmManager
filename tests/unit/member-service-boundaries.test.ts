// Refusal boundaries of the owner member service (issue #576). The store is a spy:
// farm membership, owner role and last-owner decisions belong to the store, so only
// the service's handling of those answers is covered here.
import { describe, expect, it, vi } from 'vitest'
import {
  changeMemberRole,
  listInvites,
  listMembers,
  MembersError,
  removeMember,
  revokeInvite,
  type MembersDeps,
  type MembersStore,
} from '../../apps/farm/server/services/members.ts'

const origin = 'https://farm.example.invalid'
const farmId = 'aaaaaaaa-1111-4111-8111-111111111111'
const inviteId = 'bbbbbbbb-2222-4222-8222-222222222222'
const actor = 'synthetic_actor'
const target = 'synthetic_target'

const notFound = { status: 404, message: 'Recurso não encontrado.' }
const invalidRole = { status: 400, message: 'Função inválida.' }
const notJson = { status: 415, message: 'Envie os dados em JSON.' }
const lastOwner = {
  status: 409,
  message:
    'A farm precisa de pelo menos um proprietário. Não é possível remover ou rebaixar o último.',
}

function fixture() {
  const store = {
    listMembers: vi.fn<MembersStore['listMembers']>(async () => []),
    changeRole: vi.fn<MembersStore['changeRole']>(async () => 'ok'),
    removeMember: vi.fn<MembersStore['removeMember']>(async () => 'ok'),
    listInvites: vi.fn<MembersStore['listInvites']>(async () => []),
    revokeInvite: vi.fn<MembersStore['revokeInvite']>(async () => 'ok'),
  }
  const authenticate = vi.fn<MembersDeps['authenticate']>(async () => ({
    accountId: actor,
  }))
  const limit = vi.fn<MembersDeps['limit']>(async () => {})
  const deps: MembersDeps = {
    origin,
    store,
    authenticate,
    limit,
    now: () => 1234,
  }
  const untouched = () => {
    for (const method of Object.values(store))
      expect(method).not.toHaveBeenCalled()
  }
  return { store, deps, authenticate, limit, untouched }
}

function post(
  body?: string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  return new Request(origin + '/x', {
    method: 'POST',
    headers: { origin, ...headers },
    ...(body === undefined ? {} : { body: new TextEncoder().encode(body) }),
  })
}
const roleBody = (role: unknown) => post(JSON.stringify({ role }))
const get = (from?: string) =>
  new Request(origin + '/x', {
    headers: from === undefined ? {} : { origin: from },
  })

type Call = (deps: MembersDeps, request: Request) => Promise<unknown>
const mutations: [string, Call][] = [
  [
    'changeMemberRole',
    (deps, request) => changeMemberRole(deps, request, farmId, target),
  ],
  [
    'removeMember',
    (deps, request) => removeMember(deps, request, farmId, target),
  ],
  [
    'revokeInvite',
    (deps, request) => revokeInvite(deps, request, farmId, inviteId),
  ],
]
const reads: [string, Call][] = [
  ['listMembers', (deps, request) => listMembers(deps, request, farmId)],
  ['listInvites', (deps, request) => listInvites(deps, request, farmId)],
]

describe('role payload', () => {
  it.each([
    ['owner', '{"role":"owner"}'],
    ['capitalised', '{"role":"Admin"}'],
    ['padded', '{"role":" viewer"}'],
    ['empty', '{"role":""}'],
    ['role list', '{"role":"admin,viewer"}'],
    ['array role', '{"role":["viewer"]}'],
    ['object role', '{"role":{"name":"viewer"}}'],
    ['null role', '{"role":null}'],
    ['numeric role', '{"role":1}'],
    ['wrong key', '{"Role":"viewer"}'],
    ['inherited role', '{"__proto__":{"role":"viewer"}}'],
    ['later duplicate wins', '{"role":"viewer","role":"owner"}'],
    ['smuggled account', '{"role":"viewer","accountId":"other"}'],
    ['array body', '["viewer"]'],
    ['null body', 'null'],
    ['truncated JSON', '{"role":"viewer"'],
    ['empty body', ''],
    ['257 characters', '{"role":"viewer"}'.padEnd(257)],
  ])('refuses %s without touching the store', async (_name, body) => {
    const f = fixture()
    await expect(
      changeMemberRole(f.deps, post(body), farmId, target),
    ).rejects.toMatchObject(invalidRole)
    f.untouched()
  })

  it('accepts a body of exactly 256 characters', async () => {
    const f = fixture()
    await changeMemberRole(
      f.deps,
      post('{"role":"viewer"}'.padEnd(256)),
      farmId,
      target,
    )
    expect(f.store.changeRole).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Record<string, string>]>([
    ['no content type', {}],
    ['plain text', { 'content-type': 'text/plain' }],
    ['form data', { 'content-type': 'application/x-www-form-urlencoded' }],
    ['JSON suffix type', { 'content-type': 'application/json-patch+json' }],
    [
      'encoded body',
      { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    ],
  ])('refuses %s before reading it', async (_name, headers) => {
    const f = fixture()
    const request = post('{"role":"viewer"}', headers)
    await expect(
      changeMemberRole(f.deps, request, farmId, target),
    ).rejects.toMatchObject(notJson)
    expect(request.bodyUsed).toBe(false)
    f.untouched()
  })

  it.each(['admin', 'operator', 'viewer'] as const)(
    'passes %s to the store once, with the session account as actor',
    async (role) => {
      const f = fixture()
      const request = post(JSON.stringify({ role }), {
        'content-type': 'application/json; charset=utf-8',
        'x-account-id': 'spoofed_owner',
      })
      await expect(
        changeMemberRole(f.deps, request, farmId, target),
      ).resolves.toEqual({ accountId: target, role })
      expect(f.store.changeRole.mock.calls).toEqual([
        [actor, farmId, target, role],
      ])
      expect(f.limit.mock.calls).toEqual([['members:' + actor]])
    },
  )
})

describe('identifiers', () => {
  const badAccounts = [
    '',
    'a'.repeat(129),
    'a b',
    'a/b',
    '%2e',
    'a\n',
    'conta.1',
  ]

  it.each(badAccounts)(
    'refuses member id %j for role change and removal',
    async (memberId) => {
      const f = fixture()
      await expect(
        changeMemberRole(f.deps, roleBody('viewer'), farmId, memberId),
      ).rejects.toMatchObject(notFound)
      await expect(
        removeMember(f.deps, post(), farmId, memberId),
      ).rejects.toMatchObject(notFound)
      f.untouched()
    },
  )

  it('accepts a member id of 128 characters', async () => {
    const f = fixture()
    const memberId = 'a'.repeat(128)
    await removeMember(f.deps, post(), farmId, memberId)
    expect(f.store.removeMember.mock.calls).toEqual([
      [actor, farmId, memberId, 1234],
    ])
  })

  const badUuids = [
    '',
    farmId.toUpperCase(),
    farmId + '\n',
    ' ' + farmId,
    farmId.replaceAll('-', ''),
    `{${farmId}}`,
  ]

  it.each(badUuids)('refuses farm id %j on every operation', async (farm) => {
    const f = fixture()
    for (const call of [
      () => listMembers(f.deps, get(), farm),
      () => listInvites(f.deps, get(), farm),
      () => changeMemberRole(f.deps, roleBody('viewer'), farm, target),
      () => removeMember(f.deps, post(), farm, target),
      () => revokeInvite(f.deps, post(), farm, inviteId),
    ])
      await expect(call()).rejects.toMatchObject(notFound)
    f.untouched()
  })

  it.each(badUuids)('refuses invite id %j', async (invite) => {
    const f = fixture()
    await expect(
      revokeInvite(f.deps, post(), farmId, invite),
    ).rejects.toMatchObject(notFound)
    f.untouched()
  })
})

describe('refusal order', () => {
  const badOrigins = [
    'null',
    '',
    'http://farm.example.invalid',
    'https://farm.example.invalid.evil.example.invalid',
    'https://farm.example.invalid:8443',
    'https://farm.example.invalid/',
    `${origin}, ${origin}`,
  ]

  it.each([...reads, ...mutations])(
    '%s refuses untrusted origins before authentication',
    async (_name, call) => {
      const f = fixture()
      for (const from of badOrigins)
        await expect(
          call(
            f.deps,
            new Request(origin + '/x', { headers: { origin: from } }),
          ),
        ).rejects.toMatchObject({
          status: 403,
          message: 'Origem da solicitação não permitida.',
        })
      expect(f.authenticate).not.toHaveBeenCalled()
      expect(f.limit).not.toHaveBeenCalled()
      f.untouched()
    },
  )

  it.each([...reads, ...mutations])(
    '%s keeps the authentication error and stops there',
    async (_name, call) => {
      const f = fixture()
      const failure = new MembersError(503, 'synthetic')
      f.authenticate.mockRejectedValue(failure)
      const request = roleBody('viewer')
      await expect(call(f.deps, request)).rejects.toBe(failure)
      expect(request.bodyUsed).toBe(false)
      expect(f.limit).not.toHaveBeenCalled()
      f.untouched()
    },
  )

  it.each(mutations)(
    '%s does nothing once the rate limit refuses',
    async (_name, call) => {
      const f = fixture()
      const failure = new MembersError(429, 'synthetic')
      f.limit.mockRejectedValue(failure)
      const request = roleBody('viewer')
      await expect(call(f.deps, request)).rejects.toBe(failure)
      expect(request.bodyUsed).toBe(false)
      f.untouched()
    },
  )

  it.each(reads)('%s spends no mutation budget', async (_name, call) => {
    const f = fixture()
    await call(f.deps, get(origin))
    expect(f.limit).not.toHaveBeenCalled()
  })
})

describe('store answers', () => {
  it.each([
    ['not-found', notFound],
    ['last-owner', lastOwner],
  ] as const)(
    'turns %s into a refusal for demotion and removal, without retrying',
    async (answer, refusal) => {
      const f = fixture()
      f.store.changeRole.mockResolvedValue(answer)
      f.store.removeMember.mockResolvedValue(answer)
      // The actor targeting their own account gets the same guard as any target.
      for (const memberId of [target, actor]) {
        await expect(
          changeMemberRole(f.deps, roleBody('admin'), farmId, memberId),
        ).rejects.toMatchObject(refusal)
        await expect(
          removeMember(f.deps, post(), farmId, memberId),
        ).rejects.toMatchObject(refusal)
      }
      expect(f.store.changeRole).toHaveBeenCalledTimes(2)
      expect(f.store.removeMember).toHaveBeenCalledTimes(2)
    },
  )

  it.each([
    ['not-found', notFound],
    ['consumed', { status: 409, message: 'Este convite já foi usado.' }],
  ] as const)(
    'turns invite revocation %s into a refusal, without retrying',
    async (answer, refusal) => {
      const f = fixture()
      f.store.revokeInvite.mockResolvedValue(answer)
      await expect(
        revokeInvite(f.deps, post(), farmId, inviteId),
      ).rejects.toMatchObject(refusal)
      expect(f.store.revokeInvite.mock.calls).toEqual([
        [actor, farmId, inviteId],
      ])
    },
  )

  it('hides lists the store withholds but returns empty ones', async () => {
    const f = fixture()
    await expect(listMembers(f.deps, get(), farmId)).resolves.toEqual({
      members: [],
    })
    await expect(listInvites(f.deps, get(), farmId)).resolves.toEqual({
      invites: [],
    })
    f.store.listMembers.mockResolvedValue(null)
    f.store.listInvites.mockResolvedValue(null)
    await expect(listMembers(f.deps, get(), farmId)).rejects.toMatchObject(
      notFound,
    )
    await expect(listInvites(f.deps, get(), farmId)).rejects.toMatchObject(
      notFound,
    )
  })

  it.each([
    ['changeRole', mutations[0]![1]],
    ['removeMember', mutations[1]![1]],
    ['revokeInvite', mutations[2]![1]],
  ] as const)(
    'does not report success or retry when %s fails uncertainly',
    async (method, call) => {
      const f = fixture()
      const failure = new Error('synthetic commit outcome unknown')
      f.store[method].mockRejectedValue(failure)
      await expect(call(f.deps, roleBody('viewer'))).rejects.toBe(failure)
      expect(f.store[method]).toHaveBeenCalledTimes(1)
    },
  )
})
