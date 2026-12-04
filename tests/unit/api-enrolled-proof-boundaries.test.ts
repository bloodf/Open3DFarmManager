import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  EnrolledConnectorProof,
  type EnrollmentRecord,
  type EnrollmentScope,
  type EnrollmentSource,
} from '../../apps/farm/server/services/enrolled-connector-proof.ts'

// Synthetic identities, in-memory keys and an in-process enrollment double only.
// Nothing here is evidence about storage serialization or transport behaviour.
const uuid = (suffix: string) =>
  `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`
const CONNECTION = uuid('c1')
const OTHER_CONNECTION = uuid('c2')

const fingerprintOf = (spki: string) =>
  'SHA256:' +
  createHash('sha256')
    .update(Buffer.from(spki, 'base64url'))
    .digest('base64url')

function connector(id: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeySpki = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const record: EnrollmentRecord = {
    farmId: uuid(`f${id}`),
    agentId: uuid(`a${id}`),
    status: 'approved',
    publicKeySpki,
    fingerprint: fingerprintOf(publicKeySpki),
  }
  const scope: EnrollmentScope = {
    farmId: record.farmId,
    agentId: record.agentId,
  }
  const prove = (nonce: string) =>
    sign(
      null,
      Buffer.concat([
        Buffer.from('Open3DFarmManager/connector-proof/v1\0'),
        Buffer.from(nonce, 'base64url'),
      ]),
      privateKey,
    ).toString('base64url')
  return { record, scope, prove }
}

/** Looks records up by the requested scope and logs every lookup. */
function enrollment(...records: EnrollmentRecord[]) {
  const rows = new Map(records.map((row) => [row.agentId, { ...row }]))
  const lookups: EnrollmentScope[] = []
  const source: EnrollmentSource = {
    async withEnrollment(scope, check) {
      lookups.push({ ...scope })
      const row = rows.get(scope.agentId)
      check(row ? { ...row } : null)
    },
  }
  return { rows, lookups, service: new EnrolledConnectorProof(source) }
}

const clock = (value: number) => () => value

async function challengeFor(
  service: EnrolledConnectorProof,
  scope: EnrollmentScope,
  connectionId = CONNECTION,
  now = 1000,
) {
  const challenge = await service.issue(scope, connectionId, clock(now), 5000)
  expect(challenge).not.toBeNull()
  return challenge!
}

function gate() {
  let release!: () => void
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  return { opened, release }
}

const malformedIds: unknown[] = [
  undefined,
  null,
  '',
  'agent',
  uuid('ab').toUpperCase(),
  `${uuid('1')}\n`,
  ` ${uuid('1')}`,
  uuid('1').replaceAll('-', ''),
  [uuid('1')],
  { toString: () => uuid('1') },
]

describe('Enrolled proof target refusals', () => {
  it('refuses a malformed target without reading enrollment or the clock', async () => {
    const own = connector('1')
    const { service, lookups } = enrollment(own.record)
    let clockReads = 0
    const now = () => {
      clockReads++
      return 1000
    }
    const targets: [unknown, unknown][] = [
      [undefined, CONNECTION],
      [null, CONNECTION],
      [{}, CONNECTION],
      ...malformedIds.flatMap((bad): [unknown, unknown][] => [
        [{ ...own.scope, farmId: bad }, CONNECTION],
        [{ ...own.scope, agentId: bad }, CONNECTION],
        [own.scope, bad],
      ]),
    ]
    for (const [scope, connectionId] of targets) {
      await expect(
        service.issue(
          scope as EnrollmentScope,
          connectionId as string,
          now,
          5000,
        ),
      ).resolves.toBeNull()
      await expect(
        service.complete(
          scope as EnrollmentScope,
          connectionId as string,
          'A'.repeat(43),
          'A'.repeat(86),
          now,
        ),
      ).resolves.toBe(false)
    }
    expect(lookups).toEqual([])
    expect(clockReads).toBe(0)
  })

  it('forwards only the target ids and never takes key material from the caller', async () => {
    const own = connector('1')
    const intruder = connector('2')
    const { service, lookups } = enrollment(own.record)
    const scope = {
      ...own.scope,
      status: 'approved',
      publicKeySpki: intruder.record.publicKeySpki,
      fingerprint: intruder.record.fingerprint,
    }
    const refused = await challengeFor(service, scope)
    expect(
      await service.complete(
        scope,
        CONNECTION,
        refused.nonce,
        intruder.prove(refused.nonce),
        clock(1001),
      ),
    ).toBe(false)
    // The service clock is monotonic, so this issue cannot use an earlier time.
    const accepted = await challengeFor(service, scope, CONNECTION, 1001)
    expect(
      await service.complete(
        scope,
        CONNECTION,
        accepted.nonce,
        own.prove(accepted.nonce),
        clock(1001),
      ),
    ).toBe(true)
    for (const lookup of lookups) expect(lookup).toEqual(own.scope)
  })

  it('holds the target fixed when the source or caller rewrites the scope', async () => {
    const asked = connector('1')
    const foreign = connector('2')
    const rewriting = new EnrolledConnectorProof({
      async withEnrollment(scope, check) {
        Object.assign(scope, foreign.scope)
        check(foreign.record)
      },
    })
    expect(
      await rewriting.issue(asked.scope, CONNECTION, clock(1000), 5000),
    ).toBeNull()

    const held = gate()
    const delayed = new EnrolledConnectorProof({
      async withEnrollment(_scope, check) {
        await held.opened
        check(foreign.record)
      },
    })
    const scope = { ...asked.scope }
    const pending = delayed.issue(scope, CONNECTION, clock(1000), 5000)
    Object.assign(scope, foreign.scope)
    held.release()
    expect(await pending).toBeNull()
  })

  it('spends a nonce presented on another connection of the same Connector', async () => {
    const own = connector('1')
    const { service } = enrollment(own.record)
    const { nonce } = await challengeFor(service, own.scope)
    const proof = own.prove(nonce)

    expect(
      await service.complete(
        own.scope,
        OTHER_CONNECTION,
        nonce,
        proof,
        clock(1001),
      ),
    ).toBe(false)
    expect(
      await service.complete(own.scope, CONNECTION, nonce, proof, clock(1001)),
    ).toBe(false)
  })

  it('does not accept a nonce under another approved enrollment', async () => {
    const victim = connector('1')
    const intruder = connector('2')
    const { service } = enrollment(victim.record, intruder.record)
    const { nonce } = await challengeFor(service, victim.scope)

    expect(
      await service.complete(
        intruder.scope,
        CONNECTION,
        nonce,
        intruder.prove(nonce),
        clock(1001),
      ),
    ).toBe(false)
    expect(
      await service.complete(
        victim.scope,
        CONNECTION,
        nonce,
        victim.prove(nonce),
        clock(1001),
      ),
    ).toBe(false)
  })
})

describe('Enrolled proof state and key refusals', () => {
  const replacement = connector('9').record
  const x25519 = generateKeyPairSync('x25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const changes: [string, Record<string, unknown> | null][] = [
    ['removed', null],
    ['pending', { status: 'pending' }],
    ['revoked', { status: 'revoked' }],
    ['miscased status', { status: 'Approved' }],
    ['unknown status', { status: 'suspended' }],
    ['missing status', { status: undefined }],
    ['other farm', { farmId: uuid('dead') }],
    ['other agent', { agentId: uuid('dead') }],
    ['missing key', { publicKeySpki: undefined }],
    ['empty key', { publicKeySpki: '' }],
    [
      'non-signing key',
      { publicKeySpki: x25519, fingerprint: fingerprintOf(x25519) },
    ],
    ['missing fingerprint', { fingerprint: undefined }],
    ['foreign fingerprint', { fingerprint: replacement.fingerprint }],
    [
      'rotated key',
      {
        publicKeySpki: replacement.publicKeySpki,
        fingerprint: replacement.fingerprint,
      },
    ],
  ]

  it.each(changes.filter(([name]) => name !== 'rotated key'))(
    'issues nothing for an enrollment that is %s',
    async (_name, patch) => {
      const own = connector('1')
      const record = patch && ({ ...own.record, ...patch } as EnrollmentRecord)
      const service = new EnrolledConnectorProof({
        withEnrollment: async (_scope, check) => check(record),
      })
      expect(
        await service.issue(own.scope, CONNECTION, clock(1000), 5000),
      ).toBeNull()
    },
  )

  it.each(changes)(
    'spends the challenge when the enrollment is %s at completion',
    async (_name, patch) => {
      const own = connector('1')
      let current: EnrollmentRecord | null = own.record
      const service = new EnrolledConnectorProof({
        withEnrollment: async (_scope, check) => check(current),
      })
      const { nonce } = await challengeFor(service, own.scope)
      const proof = own.prove(nonce)
      current = patch && ({ ...own.record, ...patch } as EnrollmentRecord)
      expect(
        await service.complete(
          own.scope,
          CONNECTION,
          nonce,
          proof,
          clock(1001),
        ),
      ).toBe(false)
      current = own.record
      expect(
        await service.complete(
          own.scope,
          CONNECTION,
          nonce,
          proof,
          clock(1001),
        ),
      ).toBe(false)
    },
  )
})

describe('Enrolled proof nonce refusals', () => {
  it('spends only the answered challenge on success', async () => {
    const own = connector('1')
    const { service } = enrollment(own.record)
    const first = await challengeFor(service, own.scope)
    const second = await challengeFor(service, own.scope)
    for (const { nonce } of [first, second])
      expect(
        await service.complete(
          own.scope,
          CONNECTION,
          nonce,
          own.prove(nonce),
          clock(1001),
        ),
      ).toBe(true)
  })

  it.each([
    ['unknown nonce', () => 'A'.repeat(43), (proof: string) => proof],
    ['malformed nonce', () => '', (proof: string) => proof],
    ['bad signature', (nonce: string) => nonce, () => 'A'.repeat(86)],
  ])(
    'drops every challenge on only the failing connection after an %s',
    async (_name, nonceFor, proofFor) => {
      const own = connector('1')
      const { service } = enrollment(own.record)
      const first = await challengeFor(service, own.scope)
      const sibling = await challengeFor(service, own.scope)
      const elsewhere = await challengeFor(service, own.scope, OTHER_CONNECTION)

      expect(
        await service.complete(
          own.scope,
          CONNECTION,
          nonceFor(first.nonce),
          proofFor(own.prove(first.nonce)),
          clock(1001),
        ),
      ).toBe(false)
      expect(
        await service.complete(
          own.scope,
          CONNECTION,
          sibling.nonce,
          own.prove(sibling.nonce),
          clock(1001),
        ),
      ).toBe(false)
      expect(
        await service.complete(
          own.scope,
          OTHER_CONNECTION,
          elsewhere.nonce,
          own.prove(elsewhere.nonce),
          clock(1001),
        ),
      ).toBe(true)
    },
  )

  it('does not honour a challenge issued by an earlier service instance', async () => {
    const own = connector('1')
    const before = enrollment(own.record).service
    const after = enrollment(own.record).service
    const { nonce } = await challengeFor(before, own.scope)
    expect(
      await after.complete(
        own.scope,
        CONNECTION,
        nonce,
        own.prove(nonce),
        clock(1001),
      ),
    ).toBe(false)
  })
})

describe('Enrolled proof time refusals', () => {
  it('reads the clock only after the enrollment lookup yields a record', async () => {
    const own = connector('1')
    const held = gate()
    let wait = false
    const service = new EnrolledConnectorProof({
      async withEnrollment(_scope, check) {
        if (wait) await held.opened
        check(own.record)
      },
    })
    const challenge = await challengeFor(service, own.scope)
    expect(challenge.expiresAt).toBe(6000)

    wait = true
    let time = 1001
    const completion = service.complete(
      own.scope,
      CONNECTION,
      challenge.nonce,
      own.prove(challenge.nonce),
      () => time,
    )
    // The challenge expires while the lookup is still waiting.
    time = challenge.expiresAt
    held.release()
    expect(await completion).toBe(false)
  })

  it.each([
    [
      'throws',
      () => {
        throw new Error('Synthetic clock failure')
      },
    ],
    ['moves backwards', () => 999],
    ['is not an integer', () => Number.NaN],
    ['reaches expiry', () => 6000],
  ])('refuses completion when the clock %s', async (_name, now) => {
    const own = connector('1')
    const { service } = enrollment(own.record)
    const { nonce } = await challengeFor(service, own.scope)
    const proof = own.prove(nonce)
    await expect(
      service.complete(own.scope, CONNECTION, nonce, proof, now),
    ).resolves.toBe(false)
    expect(
      await service.complete(own.scope, CONNECTION, nonce, proof, clock(6000)),
    ).toBe(false)
  })

  it('issues nothing for an unusable lifetime', async () => {
    const own = connector('1')
    const { service } = enrollment(own.record)
    for (const ttlMs of [0, -1, 1.5, 60_001, Number.NaN, Infinity, undefined])
      await expect(
        service.issue(own.scope, CONNECTION, clock(1000), ttlMs as number),
      ).resolves.toBeNull()
    expect(
      await service.issue(own.scope, CONNECTION, clock(1000), 60_000),
    ).toMatchObject({ expiresAt: 61_000 })
  })

  it('returns no challenge when the connection closes during evaluation', async () => {
    const own = connector('1')
    const { service } = enrollment(own.record)
    expect(
      await service.issue(
        own.scope,
        CONNECTION,
        () => {
          service.discardConnection(CONNECTION)
          return 1000
        },
        5000,
      ),
    ).toBeNull()
  })
})

describe('Enrolled proof source misbehaviour', () => {
  it('resolves to a refusal when the source throws synchronously', async () => {
    const own = connector('1')
    const service = new EnrolledConnectorProof({
      withEnrollment: () => {
        throw new Error('Synthetic synchronous failure')
      },
    })
    await expect(
      service.issue(own.scope, CONNECTION, clock(1000), 5000),
    ).resolves.toBeNull()
    await expect(
      service.complete(
        own.scope,
        CONNECTION,
        'A'.repeat(43),
        'A'.repeat(86),
        clock(1001),
      ),
    ).resolves.toBe(false)
  })

  it('refuses an unreadable record even if the source swallows the error', async () => {
    const own = connector('1')
    const unreadable = {
      ...own.record,
      get status(): EnrollmentRecord['status'] {
        throw new Error('Synthetic record failure')
      },
    }
    const service = new EnrolledConnectorProof({
      async withEnrollment(_scope, check) {
        try {
          check(unreadable)
        } catch {
          // A faulty adapter that hides the failure must not grant anything.
        }
      },
    })
    expect(
      await service.issue(own.scope, CONNECTION, clock(1000), 5000),
    ).toBeNull()
  })

  it('refuses and spends a valid proof when the source evaluates it twice', async () => {
    const own = connector('1')
    let evaluations = 1
    const service = new EnrolledConnectorProof({
      async withEnrollment(_scope, check) {
        for (let index = 0; index < evaluations; index++) check(own.record)
      },
    })
    const { nonce } = await challengeFor(service, own.scope)
    const proof = own.prove(nonce)
    evaluations = 2
    expect(
      await service.complete(own.scope, CONNECTION, nonce, proof, clock(1001)),
    ).toBe(false)
    evaluations = 1
    expect(
      await service.complete(own.scope, CONNECTION, nonce, proof, clock(1001)),
    ).toBe(false)
  })

  it('bounds concurrent lookups and releases slots only once they settle', async () => {
    const own = connector('1')
    const held = gate()
    let lookups = 0
    const service = new EnrolledConnectorProof({
      async withEnrollment(_scope, check) {
        lookups++
        await held.opened
        check(own.record)
      },
    })
    const waiting = Array.from({ length: 1000 }, () =>
      service.issue(own.scope, CONNECTION, clock(1000), 5000),
    )
    const overflow = () =>
      service.issue(own.scope, OTHER_CONNECTION, clock(1000), 5000)
    expect(await overflow()).toBeNull()
    // Closing the connection cancels its attempts but cannot free unsettled lookups.
    service.discardConnection(CONNECTION)
    expect(await overflow()).toBeNull()
    expect(lookups).toBe(1000)

    held.release()
    expect(
      (await Promise.all(waiting)).every((result) => result === null),
    ).toBe(true)
    expect(await overflow()).not.toBeNull()
    expect(lookups).toBe(1001)
  })
})
