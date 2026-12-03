import type { Sql } from 'postgres'
import { expect, it } from 'vitest'
import type { JobRecord } from '../../apps/farm/server/services/integration-jobs.ts'
import { PostgresIntegrationJobs } from '../../apps/farm/server/storage/integration-jobs-postgres.ts'

const appId = '11111111-1111-4111-8111-111111111111'
const jobId = '22222222-2222-4222-8222-222222222222'
const versionId = '33333333-3333-4333-8333-333333333333'
const original: JobRecord = {
  id: jobId,
  appId,
  grantId: '44444444-4444-4444-8444-444444444444',
  farmId: '55555555-5555-4555-8555-555555555555',
  printerAssignmentId: '66666666-6666-4666-8666-666666666666',
  idempotencyKey: 'original-key',
  requestHash: 'original-hash',
  fileUrl: `/api/library/${versionId}`,
  sha256: 'ab'.repeat(32),
  sizeBytes: 123,
  displayName: 'original.gcode',
  libraryVersionId: versionId,
  plate: 2,
  storageMode: 'connector',
  status: 'submitted',
  createdAt: 1,
  updatedAt: 2,
}

type Fragment = { text: string }
function fakeSql(found: boolean) {
  const queries: { text: string; values: unknown[] }[] = []
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce((result, part, index) => {
      const value = values[index]
      return (
        result +
        part +
        (index < values.length
          ? typeof value === 'object' && value !== null && 'text' in value
            ? (value as Fragment).text
            : '?'
          : '')
      )
    }, '')
    if (!/^\s*SELECT\b/.test(text)) return { text }
    queries.push({ text, values })
    if (text.includes('FROM farm.integration_jobs j'))
      return Promise.resolve(found ? [{ ...original }] : [])
    if (text.includes('FROM farm.integration_envelopes e'))
      return Promise.resolve([
        { cmdId: 'stored-envelope', status: 'outcome-unknown' },
      ])
    throw new Error('Unexpected SQL')
  }
  return { sql: tag as unknown as Sql, queries }
}

it('looks up only the owning app/key and returns stored immutable job identity', async () => {
  const fake = fakeSql(true)
  const result = await new PostgresIntegrationJobs(fake.sql).existing(
    appId,
    'original-key',
  )
  expect(result?.record).toEqual(original)
  expect(result?.record).not.toBe(original)
  expect(result?.envelope).toEqual({
    cmdId: 'stored-envelope',
    status: 'outcome-unknown',
  })
  expect(fake.queries).toHaveLength(2)
  const lookup = fake.queries[0]!
  expect(lookup.text).toContain('j.app_id = ?::uuid AND j.idempotency_key = ?')
  expect(lookup.values).toContain(appId)
  expect(lookup.values).toContain('original-key')
  for (const column of [
    'j.file_url',
    'j.sha256',
    'j.size_bytes',
    'j.display_name',
    'j.library_version_id',
    'j.plate',
    'j.storage_mode',
  ])
    expect(lookup.text).toContain(column)
  expect(lookup.text).toContain('LEFT JOIN farm.library_versions')
  expect(lookup.text).not.toMatch(
    /deleted_at|placements|maintenance|INSERT|UPDATE/,
  )
  expect(fake.queries[1]!.text).toContain(
    'e.resource_id = ?::uuid AND e.app_id = ?::uuid',
  )
  expect(fake.queries[1]!.values).toContain(jobId)
  expect(fake.queries[1]!.values).toContain(appId)
})

it('does not query envelopes for an absent app/key or query invalid app IDs', async () => {
  const fake = fakeSql(false)
  const store = new PostgresIntegrationJobs(fake.sql)
  expect(await store.existing(appId, 'missing')).toBeNull()
  expect(fake.queries).toHaveLength(1)
  expect(await store.existing('invalid', 'original-key')).toBeNull()
  expect(fake.queries).toHaveLength(1)
})
