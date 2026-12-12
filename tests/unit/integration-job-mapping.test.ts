import { describe, expect, it, vi } from 'vitest'
import {
  BED_NOT_CONFIRMED_EMPTY,
  validateIntegrationJobMapping,
} from '../../apps/farm/server/utils/integration-job-mapping.ts'
import {
  IntegrationJobsService,
  jobRequestHash,
  parseJobRequest,
  parseLibraryJobRequest,
  type CreateJobOutcome,
  type IntegrationJobsStore,
  type JobEnvelopes,
  type JobRecord,
  type NewJob,
} from '../../apps/farm/server/services/integration-jobs.ts'
import { submitIntegrationJobRequest } from '../../apps/farm/server/utils/integration-jobs-http.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'

const FARM_ID = '11111111-1111-4111-8111-111111111111'
const PRINTER_ID = '22222222-2222-4222-8222-222222222222'
const AGENT_ID = '33333333-3333-4333-8333-333333333333'
const APP_ID = '44444444-4444-4444-8444-444444444444'
const GRANT_ID = '55555555-5555-4555-8555-555555555555'
const VERSION_ID = '66666666-6666-4666-8666-666666666666'

const baseUrlJob = {
  fileUrl: 'https://cdn.example.invalid/models/part.gcode.3mf',
  sha256: 'a'.repeat(64),
  sizeBytes: 4096,
  displayName: 'part.gcode.3mf',
}

function makePrincipal(): IntegrationPrincipal {
  return {
    appId: APP_ID,
    scopes: ['jobs:start', 'jobs:write'],
    grants: [
      {
        id: GRANT_ID,
        appId: APP_ID,
        farmId: FARM_ID,
        printerAssignmentId: PRINTER_ID,
        scopes: ['jobs:start', 'jobs:write'],
        requiresApproval: false,
        createdAt: 1_700_000_000_000,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  }
}

function makeServiceFixture() {
  const createdJobs: NewJob[] = []
  const recordsByKey = new Map<string, JobRecord>()
  const issuedEnvelopes: unknown[] = []

  const store: IntegrationJobsStore = {
    supportsJobMapping: true,
    async existing(appId, key) {
      const record = recordsByKey.get(`${appId}:${key}`)
      return record ? { record, envelope: null } : null
    },
    async target(printerId) {
      if (printerId !== PRINTER_ID) return null
      return { farmId: FARM_ID, agentId: AGENT_ID }
    },
    async create(job, now): Promise<CreateJobOutcome> {
      const k = `${job.appId}:${job.idempotencyKey}`
      const existing = recordsByKey.get(k)
      if (existing) return { kind: 'existing', record: existing, cmdId: null }
      createdJobs.push(job)
      const record: JobRecord = {
        ...job,
        createdAt: now,
        updatedAt: now,
      }
      recordsByKey.set(k, record)
      return { kind: 'created', record }
    },
    async get() {
      return null
    },
  }

  const envelopes: JobEnvelopes = {
    async issue(input) {
      issuedEnvelopes.push(input)
      return {
        ok: true,
        created: true,
        record: {
          cmdId: '77777777-7777-4777-8777-777777777777',
          appId: input.appId,
          grantId: input.grantId,
          farmId: input.farmId,
          agentId: input.agentId,
          printerAssignmentId: input.printerAssignmentId,
          kind: input.command.kind,
          resourceId: input.resourceId,
          requiredScope: 'jobs:start',
          nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
          wire: '{}',
          issuedAt: 1_700_000_000_000,
          expiresAt: 1_700_000_300_000,
          status: 'pending',
          refusalCode: null,
          resultDetail: null,
          historyEntryId: null,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
        },
      }
    },
    async deliver() {
      return 'sent' as const
    },
    async get() {
      return null
    },
  }

  const service = new IntegrationJobsService({
    store,
    envelopes,
    now: () => 1_700_000_000_000,
  })

  return { service, store, envelopes, createdJobs, issuedEnvelopes }
}

function makeJobRequest(body: unknown, key = 'idem-1') {
  return new Request(
    `https://farm.example.invalid/api/integrations/v1/printers/${PRINTER_ID}/jobs`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    },
  )
}

describe('validateIntegrationJobMapping', () => {
  it('requires older clients to supply explicit bed confirmation', () => {
    const result = validateIntegrationJobMapping(baseUrlJob)
    expect(result).toEqual({
      ok: false,
      error: {
        status: 400,
        code: BED_NOT_CONFIRMED_EMPTY,
        pointer: '/bedEmptyConfirmed',
        detail: BED_NOT_CONFIRMED_EMPTY,
      },
    })
  })

  it('accepts and normalizes valid amsMapping, toolheadMap, and bedEmptyConfirmed: true', () => {
    const result = validateIntegrationJobMapping({
      ...baseUrlJob,
      amsMapping: [0, 1, -1, 3],
      toolheadMap: { '1': 2, '0': 0 },
      bedEmptyConfirmed: true,
    })
    expect(result).toEqual({
      ok: true,
      mapping: {
        amsMapping: [0, 1, -1, 3],
        toolheadMap: { '0': 0, '1': 2 },
        bedEmptyConfirmed: true,
      },
    })
    if (result.ok) {
      expect(Object.keys(result.mapping.toolheadMap ?? {})).toEqual(['0', '1'])
    }
  })

  it('accepts boundary values for amsMapping (16 slots, -1 and 15) and toolheadMap ("15" -> 7)', () => {
    const result = validateIntegrationJobMapping({
      amsMapping: [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15],
      toolheadMap: { '0': 0, '15': 7 },
      bedEmptyConfirmed: true,
    })
    expect(result.ok).toBe(true)
  })

  it('rejects bedEmptyConfirmed: false with HTTP 400 BED_NOT_CONFIRMED_EMPTY', () => {
    const result = validateIntegrationJobMapping({
      ...baseUrlJob,
      bedEmptyConfirmed: false,
    })
    expect(result).toEqual({
      ok: false,
      error: {
        status: 400,
        code: BED_NOT_CONFIRMED_EMPTY,
        pointer: '/bedEmptyConfirmed',
        detail: BED_NOT_CONFIRMED_EMPTY,
      },
    })
  })

  it('rejects non-boolean bedEmptyConfirmed', () => {
    for (const bad of ['true', 1, 0, null, {}]) {
      const result = validateIntegrationJobMapping({
        ...baseUrlJob,
        bedEmptyConfirmed: bad,
      })
      expect(result.ok, String(bad)).toBe(false)
      if (!result.ok) {
        expect(result.error.status).toBe(400)
        expect(result.error.pointer).toBe('/bedEmptyConfirmed')
      }
    }
  })

  it('rejects invalid amsMapping (out of range 16 or -2, float 1.5, NaN, empty, >16 items, non-array)', () => {
    const cases: Array<[string, unknown]> = [
      ['out of range 16', [0, 16]],
      ['out of range -2', [-2, 0]],
      ['float 1.5', [0, 1.5]],
      ['NaN', [Number.NaN]],
      ['empty array', []],
      ['>16 items', Array.from({ length: 17 }, (_, i) => i % 16)],
      ['non-array object', { '0': 0 }],
      ['non-array string', '0,1'],
      ['null', null],
      ['string element', ['0']],
    ]
    for (const [label, amsMapping] of cases) {
      const result = validateIntegrationJobMapping({
        ...baseUrlJob,
        amsMapping,
      })
      expect(result.ok, label).toBe(false)
      if (!result.ok) {
        expect(result.error.status, label).toBe(400)
        expect(result.error.pointer.startsWith('/amsMapping'), label).toBe(true)
      }
    }
  })

  it('rejects invalid toolheadMap (negative toolhead, toolhead >7, float, non-numeric or out-of-range key, non-object)', () => {
    const cases: Array<[string, unknown]> = [
      ['negative toolhead', { '0': -1 }],
      ['toolhead >7', { '0': 8 }],
      ['float toolhead', { '0': 1.5 }],
      ['NaN toolhead', { '0': Number.NaN }],
      ['non-numeric key', { foo: 0 }],
      ['leading-zero key', { '01': 0 }],
      ['slot key >15', { '16': 0 }],
      ['negative slot key', { '-1': 0 }],
      ['array instead of map', [0, 1]],
      ['null', null],
      ['string', '0:0'],
    ]
    for (const [label, toolheadMap] of cases) {
      const result = validateIntegrationJobMapping({
        ...baseUrlJob,
        toolheadMap,
      })
      expect(result.ok, label).toBe(false)
      if (!result.ok) {
        expect(result.error.status, label).toBe(400)
        expect(result.error.pointer.startsWith('/toolheadMap'), label).toBe(
          true,
        )
      }
    }
  })
})

describe('POST /api/integrations/v1/printers/{id}/jobs v1.2 wiring', () => {
  it('accepts a URL job after explicit operator confirmation without optional mapping', async () => {
    const { service, createdJobs, issuedEnvelopes } = makeServiceFixture()
    const res = await submitIntegrationJobRequest(
      makeJobRequest(
        { ...baseUrlJob, bedEmptyConfirmed: true },
        'confirmed-key',
      ),
      makePrincipal(),
      PRINTER_ID,
      service,
    )
    expect(res.status).toBe(202)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.amsMapping).toBeUndefined()
    expect(body.toolheadMap).toBeUndefined()
    expect(body.bedEmptyConfirmed).toBe(true)
    expect(createdJobs).toHaveLength(1)
    expect(issuedEnvelopes).toHaveLength(1)
  })

  it('accepts v1.2 job with amsMapping, toolheadMap, and bedEmptyConfirmed: true and forwards metadata', async () => {
    const { service, createdJobs, issuedEnvelopes } = makeServiceFixture()
    const res = await submitIntegrationJobRequest(
      makeJobRequest(
        {
          ...baseUrlJob,
          amsMapping: [0, 1, -1, 3],
          toolheadMap: { '0': 0, '1': 2 },
          bedEmptyConfirmed: true,
        },
        'v12-key',
      ),
      makePrincipal(),
      PRINTER_ID,
      service,
    )
    expect(res.status).toBe(202)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.amsMapping).toEqual([0, 1, -1, 3])
    expect(body.toolheadMap).toEqual({ '0': 0, '1': 2 })
    expect(body.bedEmptyConfirmed).toBe(true)
    expect(createdJobs[0]?.amsMapping).toEqual([0, 1, -1, 3])
    expect(createdJobs[0]?.toolheadMap).toEqual({ '0': 0, '1': 2 })
    expect(createdJobs[0]?.bedEmptyConfirmed).toBe(true)
    expect(issuedEnvelopes).toHaveLength(1)
  })

  it('rejects bedEmptyConfirmed: false with HTTP 400 BED_NOT_CONFIRMED_EMPTY and never starts or stores a job', async () => {
    const { service, createdJobs, issuedEnvelopes } = makeServiceFixture()
    const res = await submitIntegrationJobRequest(
      makeJobRequest(
        {
          ...baseUrlJob,
          bedEmptyConfirmed: false,
        },
        'bed-false-key',
      ),
      makePrincipal(),
      PRINTER_ID,
      service,
    )
    expect(res.status).toBe(400)
    const problem = (await res.json()) as {
      code: string
      errors?: Array<{ pointer: string; detail: string }>
    }
    expect(problem.code).toBe('invalid-request')
    expect(problem.errors).toEqual([
      { pointer: '/bedEmptyConfirmed', detail: BED_NOT_CONFIRMED_EMPTY },
    ])
    expect(createdJobs).toHaveLength(0)
    expect(issuedEnvelopes).toHaveLength(0)
  })

  it('rejects invalid amsMapping and toolheadMap with HTTP 400 without issuing envelopes', async () => {
    const { service, createdJobs, issuedEnvelopes } = makeServiceFixture()
    const badAms = await submitIntegrationJobRequest(
      makeJobRequest({ ...baseUrlJob, amsMapping: [16] }, 'bad-ams'),
      makePrincipal(),
      PRINTER_ID,
      service,
    )
    expect(badAms.status).toBe(400)

    const badToolhead = await submitIntegrationJobRequest(
      makeJobRequest({ ...baseUrlJob, toolheadMap: { foo: 0 } }, 'bad-th'),
      makePrincipal(),
      PRINTER_ID,
      service,
    )
    expect(badToolhead.status).toBe(400)
    expect(createdJobs).toHaveLength(0)
    expect(issuedEnvelopes).toHaveLength(0)
  })

  it('supports v1.2 fields in parseJobRequest, parseLibraryJobRequest, and idempotency hash distinction', () => {
    const parsedUrl = parseJobRequest({
      ...baseUrlJob,
      amsMapping: [0, -1],
      toolheadMap: { '0': 1 },
      bedEmptyConfirmed: true,
    })
    expect(parsedUrl).toMatchObject({
      ...baseUrlJob,
      amsMapping: [0, -1],
      toolheadMap: { '0': 1 },
      bedEmptyConfirmed: true,
    })

    const parsedLib = parseLibraryJobRequest({
      libraryVersionId: VERSION_ID,
      plate: 2,
      amsMapping: [0, 1],
      toolheadMap: { '0': 0, '1': 1 },
      bedEmptyConfirmed: true,
    })
    expect(parsedLib).toEqual({
      libraryVersionId: VERSION_ID,
      plate: 2,
      amsMapping: [0, 1],
      toolheadMap: { '0': 0, '1': 1 },
      bedEmptyConfirmed: true,
    })

    const hashV11 = jobRequestHash(PRINTER_ID, baseUrlJob)
    const hashV12 = jobRequestHash(PRINTER_ID, {
      ...baseUrlJob,
      bedEmptyConfirmed: true,
    })
    expect(hashV12).not.toBe(hashV11)
  })
})

describe('required confirmation at the submission boundary', () => {
  for (const requiresApproval of [false, true]) {
    for (const source of [
      baseUrlJob,
      { libraryVersionId: VERSION_ID },
      { library_version_id: VERSION_ID },
    ]) {
      it(`rejects missing and non-true confirmation without effects (${requiresApproval}, ${Object.keys(source)[0]})`, async () => {
        const effect = vi.fn(() => {
          throw new Error('unconfirmed request reached a dependency')
        })
        const service = new IntegrationJobsService({
          store: {
            existing: effect,
            target: effect,
            create: effect,
            get: effect,
          },
          library: { version: effect, placeOn: effect, recordReplay: effect },
          fleetMode: effect,
          envelopes: { issue: effect, deliver: effect, get: effect },
        })
        const principal = makePrincipal()
        principal.grants[0]!.requiresApproval = requiresApproval
        for (const body of [
          source,
          ...[undefined, false, null, 'true', 1, 0, {}, []].map(
            (bedEmptyConfirmed) => ({ ...source, bedEmptyConfirmed }),
          ),
        ]) {
          const result = await service.submit(
            principal,
            PRINTER_ID,
            'unconfirmed',
            body,
          )
          expect(result).toMatchObject({
            ok: false,
            problem: 'invalid-request',
            reason: { pointer: '/bedEmptyConfirmed' },
          })
          expect(parseJobRequest(body)).toBeNull()
          expect(parseLibraryJobRequest(body)).toBeNull()
          const response = await submitIntegrationJobRequest(
            makeJobRequest(body),
            principal,
            PRINTER_ID,
            service,
          )
          expect(response.status).toBe(400)
        }
        expect(effect).not.toHaveBeenCalled()
      })
    }
  }
})

describe('unqualified mapping delivery', () => {
  for (const requiresApproval of [false, true]) {
    for (const source of [
      baseUrlJob,
      { libraryVersionId: VERSION_ID },
      { library_version_id: VERSION_ID },
    ]) {
      for (const mapping of [
        { amsMapping: [0, -1] },
        { toolheadMap: { '0': 1 } },
        { amsMapping: [0], toolheadMap: { '0': 0 } },
      ]) {
        it(`refuses mapping before effects (${requiresApproval}, ${Object.keys(source)[0]}, ${Object.keys(mapping)})`, async () => {
          const effect = vi.fn(() => {
            throw new Error('unsupported mapping reached a write or delivery')
          })
          const service = new IntegrationJobsService({
            store: {
              target: async () => ({ farmId: FARM_ID, agentId: AGENT_ID }),
              create: effect,
              get: effect,
            },
            library: { version: effect, placeOn: effect, recordReplay: effect },
            envelopes: { issue: effect, deliver: effect, get: effect },
          })
          const principal = makePrincipal()
          principal.grants[0]!.requiresApproval = requiresApproval
          const body = { ...source, ...mapping, bedEmptyConfirmed: true }
          const response = await submitIntegrationJobRequest(
            makeJobRequest(body),
            principal,
            PRINTER_ID,
            service,
          )
          expect(response.status).toBe(422)
          expect(await response.json()).toMatchObject({
            type: expect.stringContaining('unsupported'),
            errors: [
              {
                detail: 'JOB_MAPPING_UNSUPPORTED',
                pointer: Object.hasOwn(mapping, 'amsMapping')
                  ? '/amsMapping'
                  : '/toolheadMap',
              },
            ],
          })
          principal.grants = []
          const denied = await service.submit(
            principal,
            PRINTER_ID,
            'denied',
            body,
          )
          expect(denied).toEqual({
            ok: false,
            problem: Object.hasOwn(source, 'fileUrl')
              ? 'not-found'
              : 'insufficient-scope',
          })
          expect(effect).not.toHaveBeenCalled()
        })
      }
    }
  }
})

it('keeps mapped replay hashes and histories without issuing a missing envelope', async () => {
  const fixture = makeServiceFixture()
  const principal = makePrincipal()
  const body = { ...baseUrlJob, bedEmptyConfirmed: true, amsMapping: [0] }
  const first = await fixture.service.submit(
    principal,
    PRINTER_ID,
    'mapped-replay',
    body,
  )
  expect(first.ok).toBe(true)
  const { supportsJobMapping: _qualification, ...unqualifiedStore } =
    fixture.store
  const effect = vi.fn(() => {
    throw new Error('replay reached delivery')
  })
  const create = vi.fn(unqualifiedStore.create)
  const service = new IntegrationJobsService({
    store: { ...unqualifiedStore, create },
    envelopes: { issue: effect, deliver: effect, get: effect },
  })
  expect(
    await service.submit(principal, PRINTER_ID, 'mapped-replay', body),
  ).toMatchObject({ ok: false, problem: 'unsupported' })
  expect(
    await service.submit(principal, PRINTER_ID, 'mapped-replay', {
      ...body,
      amsMapping: [1],
    }),
  ).toEqual({ ok: false, problem: 'idempotency-key-reused' })
  expect(create).not.toHaveBeenCalled()
  expect(effect).not.toHaveBeenCalled()
  expect(fixture.createdJobs).toHaveLength(1)
  expect(fixture.createdJobs[0]?.amsMapping).toEqual([0])
})
