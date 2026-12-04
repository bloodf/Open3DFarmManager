import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const stateKey = Symbol.for('job-cursor-bigint-bounds')
;(globalThis as Record<symbol, unknown>)[stateKey] = { configReads: 0 }
const moduleUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`
const lookup = `globalThis[Symbol.for('job-cursor-bigint-bounds')]`
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/server/utils/integration-read.ts')) {
      if (specifier === 'nuxt/server')
        return {
          url: moduleUrl(
            `export const useRuntimeConfig = () => { ${lookup}.configReads++; return { integrationJobs: undefined } }`,
          ),
          shortCircuit: true,
        }
      if (specifier === './integration-jobs-runtime.ts')
        return {
          url: moduleUrl(
            `export const integrationJobsRuntime = async () => { throw new Error('runtime must not load') }`,
          ),
          shortCircuit: true,
        }
    }
    return next(specifier, context)
  },
})
const { listIntegrationJobs, validJobCursor } =
  await import('../../apps/farm/server/utils/integration-read.ts')
after(() => hooks.deregister())

const farm = '11111111-1111-4111-8111-111111111111'
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function mockSql(rows: unknown[] = []) {
  const calls: unknown[][] = []
  const sql = async (_parts: TemplateStringsArray, ...values: unknown[]) => {
    calls.push(values)
    return rows
  }
  return { sql: sql as never, calls }
}

const listInput = (cursor: string | null) => ({
  farmWideFarmIds: [farm],
  assignmentIds: [],
  printerId: null,
  since: null,
  until: null,
  limit: 10,
  cursor,
})

test('job cursor ids above signed bigint are refused before any query', async () => {
  for (const id of [
    '9223372036854775808',
    '9223372036854775809',
    '9999999999999999999',
    '9300000000000000000',
  ]) {
    const cursor = encode({ endedAt: 100, id })
    assert.equal(validJobCursor(cursor), false, id)
    const fake = mockSql()
    await assert.rejects(
      listIntegrationJobs(fake.sql, listInput(cursor), null),
      /Invalid job cursor/,
    )
    assert.equal(fake.calls.length, 0, id)
  }
})

test('job cursor ids that are not strings are refused before any query', async () => {
  for (const id of [
    ['123'],
    ['9223372036854775807'],
    [1],
    true,
    false,
    { id: '1' },
    { toString: '1' },
    123,
    null,
  ]) {
    const cursor = encode({ endedAt: 100, id })
    assert.equal(validJobCursor(cursor), false, JSON.stringify(id))
    const fake = mockSql()
    await assert.rejects(
      listIntegrationJobs(fake.sql, listInput(cursor), null),
      /Invalid job cursor/,
    )
    assert.equal(fake.calls.length, 0, JSON.stringify(id))
  }
})

test('job cursor ids up to the signed bigint maximum reach the query unchanged', async () => {
  for (const id of [
    '9223372036854775807',
    '9223372036854775806',
    '0',
    '0000000000000000001',
    '42',
  ]) {
    const cursor = encode({ endedAt: 100, id })
    assert.equal(validJobCursor(cursor), true, id)
    const fake = mockSql()
    const page = await listIntegrationJobs(fake.sql, listInput(cursor), null)
    assert.deepEqual(page, { data: [], nextCursor: null })
    assert.equal(fake.calls.length, 1, id)
    const values = fake.calls[0]!
    assert.deepEqual(values[0], [farm])
    assert.ok(values.includes(id), id)
    assert.ok(values.includes(100))
  }
})

test('null cursor and generated next cursors stay valid', async () => {
  assert.equal(validJobCursor(null), true)
  const fake = mockSql([
    {
      id: '9223372036854775807',
      farmId: farm,
      printerId: '22222222-2222-4222-8222-222222222222',
      agentId: '33333333-3333-4333-8333-333333333333',
      outcome: 'completed',
      filename: null,
      printDurationSeconds: null,
      totalDurationSeconds: null,
      filamentUsage: null,
      endedAt: 50,
    },
    {
      id: '1',
      farmId: farm,
      printerId: '22222222-2222-4222-8222-222222222222',
      agentId: '33333333-3333-4333-8333-333333333333',
      outcome: 'failed',
      filename: null,
      printDurationSeconds: null,
      totalDurationSeconds: null,
      filamentUsage: null,
      endedAt: 40,
    },
  ])
  const input = { ...listInput(null), limit: 1 }
  const page = await listIntegrationJobs(fake.sql, input, null)
  assert.equal(page.data.length, 1)
  assert.equal(
    page.nextCursor,
    encode({ endedAt: 50, id: '9223372036854775807' }),
  )
  assert.equal(validJobCursor(page.nextCursor), true)
})
