// Input boundaries of owner-issued reset links (issue #576). Pure unit tests with
// injected doubles: no database, HTTP service, browser or real account.
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { MembersError } from '../../apps/farm/server/services/members.ts'
import {
  issueResetLink,
  resetLinkUrl,
  type ResetLinkDeps,
  type ResetLinkStore,
} from '../../apps/farm/server/services/password-reset-links.ts'

const origin = 'https://farm.example.invalid'
const farmId = '11111111-1111-4111-8111-aaaaaaaaaaaa'
const memberId = 'member-account'
const actorId = 'owner-account'
const expiresAt = new Date('2030-01-01T00:15:00.000Z')

type Outcome = Awaited<ReturnType<ResetLinkStore['issueForMember']>>

function fixture(
  outcome: Outcome = { username: 'member_user', expiresAt },
  trusted = origin,
) {
  const issueForMember = vi.fn<ResetLinkStore['issueForMember']>(
    async () => outcome,
  )
  const authenticate = vi.fn<ResetLinkDeps['authenticate']>(async () => ({
    accountId: actorId,
  }))
  const limit = vi.fn<ResetLinkDeps['limit']>(async () => {})
  const deps: ResetLinkDeps = {
    origin: trusted,
    store: { issueForMember },
    authenticate,
    limit,
  }
  return { deps, issueForMember, authenticate, limit }
}

function post(headers: Record<string, string> = { origin }, url = origin) {
  return new Request(url + '/x', { method: 'POST', headers })
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.unreachable('expected a rejection'),
    (error: unknown) => error,
  )
}

/** Splits a link the way the reset page does and asserts nothing else is in it. */
function parts(link: string) {
  const url = new URL(link)
  const fragment = new URLSearchParams(url.hash.slice(1))
  expect(url.username + url.password + url.search).toBe('')
  expect([...fragment.keys()]).toEqual(['usuario', 'codigo'])
  return {
    url,
    username: fragment.get('usuario'),
    token: fragment.get('codigo') ?? '',
  }
}

describe('request origin boundary', () => {
  it.each([
    ['trailing slash', origin + '/'],
    ['path', origin + '/redefinir-senha'],
    ['query', origin + '?a=1'],
    ['userinfo', 'https://user@farm.example.invalid'],
    ['plain http', 'http://farm.example.invalid'],
    ['other port', origin + ':8443'],
    ['explicit default port', origin + ':443'],
    ['subdomain', 'https://x.farm.example.invalid'],
    ['suffix host', origin + '.attacker.invalid'],
    ['uppercase host', 'https://FARM.example.invalid'],
    ['comma list', `${origin}, https://attacker.invalid`],
    ['space list', `${origin} https://attacker.invalid`],
    ['opaque origin', 'null'],
    ['empty', ''],
    ['oversized', 'https://' + 'a'.repeat(4096) + '.invalid'],
  ])('refuses %s before any lookup', async (_name, header) => {
    const f = fixture()
    const error = await rejection(
      issueResetLink(f.deps, post({ origin: header }), farmId, memberId),
    )
    expect(error).toBeInstanceOf(MembersError)
    expect(error).toMatchObject({
      status: 403,
      message: 'Origem da solicitação não permitida.',
    })
    expect(f.authenticate).not.toHaveBeenCalled()
    expect(f.limit).not.toHaveBeenCalled()
    expect(f.issueForMember).not.toHaveBeenCalled()
  })

  it('builds the link from configuration, never from request headers or URL', async () => {
    const f = fixture()
    const issued = await issueResetLink(
      f.deps,
      post(
        {
          origin,
          host: 'attacker.invalid',
          forwarded: 'host=attacker.invalid;proto=https',
          'x-forwarded-host': 'attacker.invalid',
          referer: 'https://attacker.invalid/',
        },
        'https://attacker.invalid',
      ),
      farmId,
      memberId,
    )
    expect(parts(issued.url).url.origin).toBe(origin)
    expect(issued.url).not.toContain('attacker')
  })

  it.each([
    'http://farm.example.invalid',
    'https://user:secret@farm.example.invalid',
    'https://farm.example.invalid/base',
    'https://farm.example.invalid?next=x',
    'https://farm.example.invalid#x',
    '',
  ])('issues nothing under misconfigured origin %j', async (trusted) => {
    const f = fixture(undefined, trusted)
    await expect(
      issueResetLink(f.deps, post(), farmId, memberId),
    ).rejects.toThrow('Invalid authentication origin configuration')
    expect(f.authenticate).not.toHaveBeenCalled()
    expect(f.issueForMember).not.toHaveBeenCalled()
  })
})

describe('gates ahead of the lookup', () => {
  it('a disabled feature touches neither session nor budget', async () => {
    const f = fixture()
    await expect(
      issueResetLink({ ...f.deps, store: undefined }, post(), farmId, memberId),
    ).rejects.toMatchObject({ status: 404 })
    expect(f.authenticate).not.toHaveBeenCalled()
    expect(f.limit).not.toHaveBeenCalled()
  })

  it('a failed authentication spends no budget and issues nothing', async () => {
    const f = fixture()
    const refused = new MembersError(401, 'unauthorized')
    f.authenticate.mockRejectedValue(refused)
    expect(
      await rejection(issueResetLink(f.deps, post(), farmId, memberId)),
    ).toBe(refused)
    expect(f.limit).not.toHaveBeenCalled()
    expect(f.issueForMember).not.toHaveBeenCalled()
  })

  it('a spent budget issues nothing', async () => {
    const f = fixture()
    const spent = new MembersError(429, 'limited')
    f.limit.mockRejectedValue(spent)
    expect(
      await rejection(issueResetLink(f.deps, post(), farmId, memberId)),
    ).toBe(spent)
    expect(f.issueForMember).not.toHaveBeenCalled()
  })
})

describe('farm and member identifiers', () => {
  it.each([
    ['empty farm', '', memberId],
    ['uppercase farm', farmId.toUpperCase(), memberId],
    ['braced farm', `{${farmId}}`, memberId],
    ['unhyphenated farm', farmId.replaceAll('-', ''), memberId],
    ['farm with newline', farmId + '\n', memberId],
    ['farm list', `${farmId},${farmId}`, memberId],
    ['farm with suffix', farmId + "' OR '1'='1", memberId],
    ['empty member', farmId, ''],
    ['oversized member', farmId, 'a'.repeat(129)],
    ['member with newline', farmId, memberId + '\n'],
    ['member with NUL', farmId, memberId + '\0'],
    ['member list', farmId, 'one,two'],
    ['member wildcard', farmId, '%'],
    ['encoded traversal', farmId, '..%2Fowner'],
    ['member path', farmId, 'one/two'],
    ['member with space', farmId, ' ' + memberId],
  ])('refuses %s without a lookup', async (_name, farm, member) => {
    const f = fixture()
    await expect(
      issueResetLink(f.deps, post(), farm, member),
    ).rejects.toMatchObject({
      status: 404,
      message: 'Recurso não encontrado.',
    })
    expect(f.issueForMember).not.toHaveBeenCalled()
    // Malformed input still costs the caller, under a key the input cannot vary.
    expect(f.limit.mock.calls).toEqual([['reset-link:' + actorId]])
  })

  it.each(['a', 'A_b-9', 'a'.repeat(128)])(
    'looks up accepted member id %j exactly once and unchanged',
    async (member) => {
      const f = fixture()
      await issueResetLink(f.deps, post(), farmId, member)
      expect(f.issueForMember.mock.calls).toEqual([
        [actorId, farmId, member, expect.stringMatching(/^[0-9a-f]{64}$/)],
      ])
    },
  )
})

describe('secret handling and store outcomes', () => {
  it('hands the store only the digest of the one token it returns', async () => {
    const f = fixture()
    const issued = await issueResetLink(f.deps, post(), farmId, memberId)
    expect(Object.keys(issued).sort()).toEqual(['expiresAt', 'url', 'username'])
    expect(issued.username).toBe('member_user')
    expect(issued.expiresAt).toBe('2030-01-01T00:15:00.000Z')
    const { url, username, token } = parts(issued.url)
    expect(url.origin + url.pathname).toBe(origin + '/redefinir-senha')
    expect(username).toBe('member_user')
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(issued.url).toBe(
      `${origin}/redefinir-senha#usuario=member_user&codigo=${token}`,
    )
    expect(f.issueForMember.mock.calls[0]?.[3]).toBe(
      createHash('sha256').update(token).digest('hex'),
    )
    expect(JSON.stringify(f.issueForMember.mock.calls)).not.toContain(token)
  })

  it('never reuses a token', async () => {
    const f = fixture()
    const first = await issueResetLink(f.deps, post(), farmId, memberId)
    const second = await issueResetLink(f.deps, post(), farmId, memberId)
    expect(parts(first.url).token).not.toBe(parts(second.url).token)
  })

  it.each<[string, Outcome, number, string]>([
    ['no match', null, 404, 'Recurso não encontrado.'],
    [
      'self',
      { refused: 'self' },
      409,
      'Use a alteração de senha da sua conta em vez de um link de redefinição.',
    ],
    [
      'shared account',
      { refused: 'shared-account' },
      409,
      'Esta conta também participa de outra fazenda; só ela pode redefinir a própria senha.',
    ],
  ])(
    'returns no link when the store answers %s',
    async (_name, outcome, status, message) => {
      const f = fixture(outcome)
      const error = await rejection(
        issueResetLink(f.deps, post(), farmId, memberId),
      )
      expect(error).toBeInstanceOf(MembersError)
      expect(error).toMatchObject({ status, message })
      // The refusal carries nothing beyond its status and fixed copy.
      expect(Object.keys(error as object)).toEqual(['status'])
      expect(f.issueForMember).toHaveBeenCalledTimes(1)
    },
  )

  it('propagates an uncertain store failure without retrying', async () => {
    const f = fixture()
    const failure = new Error('connection lost')
    f.issueForMember.mockRejectedValue(failure)
    expect(
      await rejection(issueResetLink(f.deps, post(), farmId, memberId)),
    ).toBe(failure)
    expect(f.issueForMember).toHaveBeenCalledTimes(1)
  })
})

describe('link encoding', () => {
  it.each([
    'a&codigo=other',
    'a#b?c=d',
    'a%26codigo%3Dother',
    '@attacker.invalid',
    '../../outro',
    'a b+c',
    'a\r\nb',
    'josé',
  ])('keeps %j inside its own fragment field', (value) => {
    const asUser = parts(resetLinkUrl(origin, value, 'token'))
    expect(asUser.username).toBe(value)
    expect(asUser.token).toBe('token')
    const asToken = parts(resetLinkUrl(origin, 'user', value))
    expect(asToken.username).toBe('user')
    expect(asToken.token).toBe(value)
    for (const { url } of [asUser, asToken])
      expect(url.origin + url.pathname).toBe(origin + '/redefinir-senha')
  })
})
