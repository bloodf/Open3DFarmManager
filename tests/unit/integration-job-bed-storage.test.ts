/** Offline storage/approval contract tests. No PostgreSQL, sockets or printers. */
import { readFile } from 'node:fs/promises'
import type { Sql } from 'postgres'
import { describe, expect, it, vi } from 'vitest'
import { loadMigrationCatalog } from '../../scripts/db/migrations.ts'
import { PostgresIntegrationJobs } from '../../apps/farm/server/storage/integration-jobs-postgres.ts'
import { PostgresIntegrationApprovals } from '../../apps/farm/server/storage/integration-approval-postgres.ts'
import {
  IntegrationApprovalService,
  type ApprovalEnvelopes,
  type IntegrationApprovalStore,
} from '../../apps/farm/server/services/integration-approval.ts'
import { decideApprovalRequest } from '../../apps/farm/server/services/integration-approval-http.ts'
import {
  IntegrationJobsService,
  type NewJob,
} from '../../apps/farm/server/services/integration-jobs.ts'
import type { EnvelopeRecord } from '../../apps/farm/server/services/integration-delivery.ts'

const id = '11111111-1111-4111-8111-111111111111'
const appId = '22222222-2222-4222-8222-222222222222'
const farmId = '33333333-3333-4333-8333-333333333333'
const printerId = '44444444-4444-4444-8444-444444444444'
const grantId = '55555555-5555-4555-8555-555555555555'
const versionId = '66666666-6666-4666-8666-666666666666'
const now = 1000

type Query = { text: string; values: unknown[] }
type Fragment = Query & { fragment: true }

/** Flatten tagged fragments like postgres does, retaining bound values separately. */
function sqlDouble(answer: (query: Query) => unknown) {
  const queries: Query[] = []
  const tag = (
    strings: TemplateStringsArray | string,
    ...values: unknown[]
  ) => {
    if (typeof strings === 'string')
      return { text: strings, values: [], fragment: true }
    const query: Query = { text: '', values: [] }
    for (const [index, part] of strings.entries()) {
      query.text += part
      if (index >= values.length) continue
      const value = values[index]
      if (value && typeof value === 'object' && 'fragment' in value) {
        query.text += (value as Fragment).text
        query.values.push(...(value as Fragment).values)
      } else {
        query.text += '?'
        query.values.push(value)
      }
    }
    if (!/^\s*(SELECT|INSERT|UPDATE|SET)\b/.test(query.text))
      return { ...query, fragment: true }
    queries.push(query)
    return Promise.resolve(answer(query))
  }
  const sql = Object.assign(tag, {
    begin: async (fn: (tx: unknown) => unknown) => fn(sql),
    json: (value: unknown) => value,
  }) as unknown as Sql
  return { sql, queries }
}

function newJob(library: boolean): NewJob {
  return {
    id,
    appId,
    farmId,
    grantId,
    printerAssignmentId: printerId,
    idempotencyKey: 'confirmed',
    requestHash: 'a'.repeat(64),
    fileUrl: library
      ? `/api/library/${versionId}`
      : 'https://files.example.invalid/part.gcode',
    sha256: 'b'.repeat(64),
    sizeBytes: 20,
    displayName: 'part.gcode',
    ...(library
      ? { libraryVersionId: versionId, storageMode: 'server' as const }
      : {}),
    bedEmptyConfirmed: true,
    status: 'held',
  }
}

function approvalFixture(
  library: boolean,
  confirmation: unknown,
  action = false,
) {
  const row = {
    ...newJob(library),
    bedEmptyConfirmed: confirmation,
    status: 'held',
    appName: 'Fixture',
    agentId: id,
    printerKey: 'fixture',
    createdAt: now,
    updatedAt: now,
    action: { action: 'pause', args: {} },
  }
  const fake = sqlDouble(({ text, values }) => {
    if (text.includes('FROM farm.memberships')) return [{}]
    if (text.includes('FROM farm.integration_app_grants')) return [{}]
    if (text.includes('FROM farm.integration_jobs x'))
      return action ? [] : [{ ...row }]
    if (text.includes('FROM farm.integration_actions x'))
      return action ? [{ ...row }] : []
    if (text.includes('FROM farm.library_versions v')) return [{}]
    if (/^\s*UPDATE/.test(text)) {
      row.status = String(values[0])
      return Object.assign([], { count: 1 })
    }
    if (/^\s*(SET|INSERT INTO farm.integration_audit)/.test(text)) return []
    throw new Error(`Unexpected query: ${text}`)
  })
  const store = new PostgresIntegrationApprovals(fake.sql)
  const issue = vi.fn<ApprovalEnvelopes['issue']>(async () => ({
    ok: true as const,
    created: true,
    record: { cmdId: id, status: 'pending' } as EnvelopeRecord,
  }))
  const deliver = vi.fn(async () => 'sent' as const)
  const service = new IntegrationApprovalService({
    store,
    envelopes: { issue, deliver, get: async () => null },
    now: () => now + 1,
  })
  return { ...fake, row, store, issue, deliver, service }
}

describe('persisted job confirmation', () => {
  for (const library of [false, true]) {
    it(`round-trips explicit evidence through INSERT, RETURNING, get, existing and conflict (${library})`, async () => {
      const input = newJob(library)
      let stored: Record<string, unknown> | undefined
      const fake = sqlDouble(({ text, values }) => {
        if (text.includes('INSERT INTO farm.integration_jobs')) {
          const names = /integration_jobs \(([^)]+)\)/
            .exec(text)![1]!
            .split(',')
            .map((v) => v.trim())
          expect(values[names.indexOf('bed_empty_confirmed')]).toBe(true)
          expect(text).toContain('bed_empty_confirmed AS "bedEmptyConfirmed"')
          if (stored) return []
          stored = {
            ...input,
            bedEmptyConfirmed: values[names.indexOf('bed_empty_confirmed')],
            createdAt: now,
            updatedAt: now,
          }
          return [{ ...stored }]
        }
        if (text.includes('FROM farm.integration_jobs j')) {
          expect(text).toContain('j.bed_empty_confirmed AS "bedEmptyConfirmed"')
          return stored
            ? [
                {
                  ...stored,
                  ...(text.includes('AS "cmdId"') ? { cmdId: null } : {}),
                },
              ]
            : []
        }
        if (
          /^\s*(SET|INSERT INTO farm.integration_audit|SELECT .*FROM farm.integration_envelopes)/s.test(
            text,
          )
        )
          return []
        throw new Error(`Unexpected query: ${text}`)
      })
      const store = new PostgresIntegrationJobs(fake.sql)
      const created = await store.create(input, now)
      expect(created).toMatchObject({
        kind: 'created',
        record: { bedEmptyConfirmed: true },
      })
      expect((await store.get(id, appId))?.record.bedEmptyConfirmed).toBe(true)
      expect(
        (await store.existing(appId, 'confirmed'))?.record.bedEmptyConfirmed,
      ).toBe(true)
      expect(await store.create(input, now)).toMatchObject({
        kind: 'existing',
        record: { bedEmptyConfirmed: true },
      })
      const withoutEvidence = { ...input }
      delete withoutEvidence.bedEmptyConfirmed
      const count = fake.queries.length
      expect(await store.create(withoutEvidence, now)).toEqual({
        kind: 'refused',
      })
      expect(fake.queries).toHaveLength(count)
    })
  }

  it.each([undefined, null, false])(
    'does not map legacy %s evidence to confirmed on get or replay',
    async (evidence) => {
      const fake = sqlDouble(({ text }) =>
        text.includes('FROM farm.integration_jobs j')
          ? [
              {
                ...newJob(false),
                bedEmptyConfirmed: evidence,
                createdAt: now,
                updatedAt: now,
              },
            ]
          : [],
      )
      const store = new PostgresIntegrationJobs(fake.sql)
      expect((await store.get(id, appId))?.record).not.toHaveProperty(
        'bedEmptyConfirmed',
      )
      expect(
        (await store.existing(appId, 'confirmed'))?.record,
      ).not.toHaveProperty('bedEmptyConfirmed')
    },
  )
})

describe('locked approval and release', () => {
  for (const library of [false, true]) {
    it.each([undefined, null, false, 'true', 1])(
      `keeps a legacy job held and rejectable without issuance (${library}, %s)`,
      async (evidence) => {
        const f = approvalFixture(library, evidence)
        const response = await decideApprovalRequest(
          new Request('https://farm.example.invalid/decision', {
            method: 'POST',
            headers: {
              origin: 'https://farm.example.invalid',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ decision: 'approve' }),
          }),
          {
            origin: 'https://farm.example.invalid',
            authenticate: async () => ({ accountId: 'operator' }),
            service: f.service,
          },
          farmId,
          id,
        )
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({
          code: 'bed-not-confirmed-empty',
        })
        expect(f.row.status).toBe('held')
        expect(
          f.queries.some(
            (q) =>
              q.text.includes('FOR UPDATE OF x') &&
              q.text.includes('x.bed_empty_confirmed AS "bedEmptyConfirmed"'),
          ),
        ).toBe(true)
        expect(
          f.queries.filter((q) => /^\s*(INSERT|UPDATE)/.test(q.text)),
        ).toEqual([])
        const listed = await f.service.list('operator', farmId)
        expect(listed).toMatchObject({ ok: true, items: [{ kind: 'job', id }] })
        expect(JSON.stringify(listed)).not.toMatch(
          /file_url|files\.example|command|grantId|agentId|bedEmptyConfirmed/,
        )
        expect(
          await f.service.decide('operator', farmId, id, 'reject'),
        ).toMatchObject({ ok: true, result: { status: 'rejected' } })
        expect(f.row.status).toBe('rejected')
        expect(f.issue).not.toHaveBeenCalled()
        expect(f.deliver).not.toHaveBeenCalled()
      },
    )

    it(`releases a new confirmed job only once with its original command semantics (${library})`, async () => {
      const f = approvalFixture(library, true)
      expect(
        await f.service.decide('operator', farmId, id, 'approve'),
      ).toMatchObject({ ok: true, result: { kind: 'job', status: 'queued' } })
      expect(f.row.status).toBe('submitted')
      expect(f.issue.mock.calls[0]?.[0]).toMatchObject({
        appId,
        grantId,
        farmId,
        printerAssignmentId: printerId,
        resourceId: id,
        command: library
          ? { kind: 'action', action: { action: 'start_library_print' } }
          : { kind: 'job' },
      })
      expect(await f.service.decide('operator', farmId, id, 'approve')).toEqual(
        { ok: false, problem: 'conflict' },
      )
      expect(f.issue).toHaveBeenCalledTimes(1)
      expect(f.deliver).toHaveBeenCalledTimes(1)
    })

    it(`refuses release even if a broken store approves a job without evidence (${library})`, async () => {
      const f = approvalFixture(library, undefined)
      const listed = await f.store.list('operator', farmId, now, 100)
      const item = listed![0]!
      const rejectApproved = vi.fn(async () => {})
      const store: IntegrationApprovalStore = {
        list: (...args) => f.store.list(...args),
        expireHeld: (...args) => f.store.expireHeld(...args),
        decide: async () => ({ kind: 'decided', decision: 'approve', item }),
        rejectApproved,
      }
      const service = new IntegrationApprovalService({
        store,
        envelopes: {
          issue: f.issue,
          deliver: f.deliver,
          get: async () => null,
        },
        now: () => now,
      })
      expect(
        await service.decide('operator', farmId, id, 'approve'),
      ).toMatchObject({ ok: true, result: { status: 'rejected' } })
      expect(rejectApproved).toHaveBeenCalledWith({
        kind: 'job',
        id,
        now,
        reason: 'invalid',
      })
      expect(f.issue).not.toHaveBeenCalled()
      expect(f.deliver).not.toHaveBeenCalled()
    })
  }

  it('does not apply the job confirmation rule to unrelated held actions', async () => {
    const f = approvalFixture(false, undefined, true)
    expect(
      await f.service.decide('operator', farmId, id, 'approve'),
    ).toMatchObject({ ok: true, result: { kind: 'action', status: 'queued' } })
    expect(f.issue.mock.calls[0]?.[0]).toMatchObject({
      command: { kind: 'action', action: { action: 'pause' } },
    })
    expect(f.deliver).toHaveBeenCalledTimes(1)
  })

  it('keeps expiry ahead of confirmation without forwarding a legacy job', async () => {
    const f = approvalFixture(false, undefined)
    f.row.createdAt = -100_000_000
    expect(await f.service.decide('operator', farmId, id, 'approve')).toEqual({
      ok: false,
      problem: 'expired',
    })
    expect(f.row.status).toBe('expired')
    expect(f.issue).not.toHaveBeenCalled()
    expect(f.deliver).not.toHaveBeenCalled()
  })

  it('never issues a direct job whose store lost confirmation', async () => {
    const issue = vi.fn()
    const service = new IntegrationJobsService({
      store: {
        target: async () => ({ farmId, agentId: id }),
        get: async () => null,
        create: async (job) => {
          const record = { ...job, createdAt: now, updatedAt: now }
          delete record.bedEmptyConfirmed
          return { kind: 'created', record }
        },
      },
      envelopes: { issue, deliver: vi.fn(), get: async () => null },
    })
    const { fileUrl, sha256, sizeBytes, displayName } = newJob(false)
    expect(
      await service.submit(
        {
          appId,
          scopes: ['jobs:start'],
          grants: [
            {
              id: grantId,
              appId,
              farmId,
              printerAssignmentId: printerId,
              scopes: ['jobs:start'],
              requiresApproval: false,
              createdAt: now,
              disabledAt: null,
              disabledReason: null,
            },
          ],
        },
        printerId,
        'confirmed',
        {
          fileUrl,
          sha256,
          sizeBytes,
          displayName,
          bedEmptyConfirmed: true,
        },
      ),
    ).toMatchObject({
      ok: false,
      problem: 'invalid-request',
      reason: { detail: 'BED_NOT_CONFIRMED_EMPTY' },
    })
    expect(issue).not.toHaveBeenCalled()
  })
})

describe('offline migration and role contract', () => {
  it('adds the next paired migration without rewriting history, granting updates or inventing evidence', async () => {
    const catalog = await loadMigrationCatalog()
    const entry = catalog.find(
      (e) => e.id === '0137_integration_job_bed_confirmation',
    )!
    expect(catalog[136]).toBe(entry)
    expect(entry.up).toContain(
      'ALTER TABLE farm.integration_jobs ADD COLUMN bed_empty_confirmed boolean;',
    )
    expect(entry.up).not.toMatch(
      /DEFAULT|UPDATE\s+farm\.integration_jobs|SET\s+bed_empty_confirmed|GRANT\s/i,
    )
    expect(entry.up).toContain('NEW.bed_empty_confirmed IS DISTINCT FROM true')
    expect(entry.up).toContain(
      'NEW.bed_empty_confirmed IS DISTINCT FROM OLD.bed_empty_confirmed',
    )
    expect(entry.up).toContain(
      "NEW.status = 'submitted' AND OLD.status = 'held'",
    )
    expect(entry.up).toContain('OLD.bed_empty_confirmed IS DISTINCT FROM true')
    expect(entry.up).toContain(
      'BEFORE INSERT OR UPDATE ON farm.integration_jobs',
    )
    expect(entry.up).toContain(
      'REVOKE ALL ON FUNCTION farm.integration_job_bed_confirmation_guard() FROM PUBLIC',
    )
    expect(entry.down).toContain('RAISE EXCEPTION')
    expect(entry.down).not.toMatch(/DROP|DELETE|TRUNCATE/i)
    const prior = await readFile(
      new URL(
        '../../infra/db/migrations/0044_integration_jobs.up.sql',
        import.meta.url,
      ),
      'utf8',
    )
    const approval = await readFile(
      new URL(
        '../../infra/db/migrations/0046_integration_approvals.up.sql',
        import.meta.url,
      ),
      'utf8',
    )
    expect(prior).toContain(
      'GRANT SELECT, INSERT ON farm.integration_jobs TO farm_integration_jobs',
    )
    expect(approval).toContain(
      'GRANT SELECT ON farm.integration_jobs, farm.integration_actions TO farm_integration_approvals',
    )
    expect(approval).toContain(
      'GRANT UPDATE (status, updated_at) ON farm.integration_jobs, farm.integration_actions TO farm_integration_approvals',
    )
  })
})
