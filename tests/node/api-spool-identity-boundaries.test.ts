import assert from 'node:assert/strict'
import test from 'node:test'
import type { Sql } from 'postgres'
import {
  publishSpoolBinding,
  spoolIdentity,
} from '../../apps/farm/server/utils/integration-spool-identity.ts'
import {
  listIntegrationSpoolUsage,
  searchIntegrationSpools,
  spoolSearchQuery,
  spoolUsageQuery,
} from '../../apps/farm/server/utils/integration-inventory-ledger.ts'

const farmA = '00000000-0000-4000-8000-000000000001'
const farmB = '00000000-0000-4000-8000-000000000002'
const serviceA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const serviceB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const invalidServiceIds = [
  null,
  undefined,
  '',
  ' ',
  'spoolman',
  serviceA.slice(1),
  serviceA + '0',
  ' ' + serviceA,
  serviceA + ' ',
  serviceA + '\n',
  serviceA + ':1',
  serviceA.replaceAll('-', ''),
  serviceA.replace('a', 'g'),
]
const invalidSpoolIds = [
  null,
  undefined,
  0,
  -0,
  -1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MAX_SAFE_INTEGER + 1,
]

test('the same spool number in two services never shares a key', () => {
  assert.deepEqual(spoolIdentity(serviceA, 7), {
    serviceId: serviceA,
    spoolKey: `${serviceA}:7`,
  })
  assert.deepEqual(spoolIdentity(serviceB, 7), {
    serviceId: serviceB,
    spoolKey: `${serviceB}:7`,
  })
})

test('letter case in a service ID does not split one source into two', () => {
  assert.deepEqual(
    spoolIdentity(serviceA.toUpperCase(), 7),
    spoolIdentity(serviceA, 7),
  )
})

test('the documented spool ID limits are accepted', () => {
  for (const spoolId of [1, Number.MAX_SAFE_INTEGER])
    assert.equal(
      spoolIdentity(serviceA, spoolId)?.spoolKey,
      `${serviceA}:${spoolId}`,
    )
})

test('an invalid service ID yields no identity', () => {
  for (const serviceId of invalidServiceIds)
    assert.equal(
      spoolIdentity(serviceId, 7),
      undefined,
      JSON.stringify(serviceId),
    )
})

test('an invalid spool ID yields no identity', () => {
  for (const spoolId of invalidSpoolIds)
    assert.equal(spoolIdentity(serviceA, spoolId), undefined, String(spoolId))
})

test('a binding is published whole or not at all', () => {
  const row = { farmId: farmA, spoolId: 3 }
  const refused = [
    ...invalidServiceIds.map((serviceId) => ({
      serviceId,
      serviceSpoolId: 7,
    })),
    ...invalidSpoolIds.map((serviceSpoolId) => ({
      serviceId: serviceA,
      serviceSpoolId,
    })),
    { serviceId: serviceA, serviceSpoolId: '7' },
    { serviceId: 7, serviceSpoolId: 7 },
    { serviceId: [serviceA], serviceSpoolId: 7 },
  ]
  for (const binding of refused)
    assert.deepEqual(
      publishSpoolBinding({ ...row, ...binding }),
      row,
      JSON.stringify(binding),
    )
})

test('publishing normalizes a bound row without changing its input', () => {
  const input = {
    farmId: farmA,
    spoolId: 3,
    serviceId: serviceA.toUpperCase(),
    serviceSpoolId: 7,
  }
  const before = { ...input }
  assert.deepEqual(publishSpoolBinding(input), {
    farmId: farmA,
    spoolId: 3,
    serviceId: serviceA,
    serviceSpoolId: 7,
    spoolKey: `${serviceA}:7`,
  })
  assert.deepEqual(input, before)
})

test('search and usage keep each binding with its own farm row', async () => {
  // Two farms may bind the same service spool, so the key alone is not a farm
  // scope: each published row must keep the farm and local spool it came from.
  const rows = [
    { farmId: farmA, spoolId: 1, serviceId: serviceA, serviceSpoolId: 7 },
    { farmId: farmB, spoolId: 1, serviceId: serviceA, serviceSpoolId: 7 },
    { farmId: farmB, spoolId: 2, serviceId: serviceB, serviceSpoolId: 7 },
    { farmId: farmA, spoolId: 2, serviceId: null, serviceSpoolId: null },
    { farmId: farmA, spoolId: 3, serviceId: '', serviceSpoolId: 7 },
  ]
  const sql = (() => Promise.resolve(rows)) as unknown as Sql
  const expected = [
    { ...rows[0], spoolKey: `${serviceA}:7` },
    { ...rows[1], spoolKey: `${serviceA}:7` },
    { ...rows[2], spoolKey: `${serviceB}:7` },
    { farmId: farmA, spoolId: 2 },
    { farmId: farmA, spoolId: 3 },
  ]
  // The search query nests no SQL fragments, so one stub call is one result.
  const search = await searchIntegrationSpools(
    sql,
    [farmA, farmB],
    spoolSearchQuery(new URLSearchParams())!,
  )
  const usage = await listIntegrationSpoolUsage(
    sql,
    [farmA, farmB],
    spoolUsageQuery(new URLSearchParams('jobId=42'))!,
  )
  assert.deepEqual(search.data, expected)
  assert.deepEqual(usage.data, expected)
})
