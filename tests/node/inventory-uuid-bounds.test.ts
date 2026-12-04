import assert from 'node:assert/strict'
import test from 'node:test'
import type { Sql } from 'postgres'
import { PostgresConnectorInventory } from '../../apps/farm/server/storage/postgres-connector-inventory.ts'
import { inventoryUuid } from '../../apps/farm/server/utils/inventory-uuid.ts'

const farm = '01234567-89ab-cdef-0123-456789abcdef'
const cursor = 'fedcba98-7654-3210-fedc-ba9876543210'

const malformed: [string, string][] = [
  ['empty', ''],
  ['uppercase', farm.toUpperCase()],
  ['one uppercase digit', farm.replace('a', 'A')],
  ['without hyphens', farm.replaceAll('-', '')],
  ['braced', `{${farm}}`],
  ['URN', `urn:uuid:${farm}`],
  ['leading space', ` ${farm}`],
  ['trailing space', `${farm} `],
  ['trailing line feed', `${farm}\n`],
  ['trailing CRLF', `${farm}\r\n`],
  ['leading line', `x\n${farm}`],
  ['trailing line', `${farm}\nx`],
  ['trailing NUL', `${farm}\0`],
  ['percent-encoded space', `${farm}%20`],
  ['path suffix', `${farm}/revoke`],
  ['path traversal', `${farm}/../${cursor}`],
  ['query suffix', `${farm}?after=${cursor}`],
  ['two identifiers', `${farm},${cursor}`],
  ['concatenated identifiers', farm + cursor],
  ['non-hex digit', `g${farm.slice(1)}`],
  ['fullwidth digit', `０${farm.slice(1)}`],
  ['non-ASCII hyphen', farm.replace('-', '‐')],
  ['shifted hyphen', '0123456-789ab-cdef-0123-456789abcdef'],
]

const page = {
  sessionRecordId: 'synthetic-session',
  policy: { idleTimeoutMs: 1000 },
  limit: 20,
  after: null,
}

/** Answers by table and records bound values; no database is involved. */
function recordingSql() {
  const calls: { text: string; values: unknown[] }[] = []
  let transactions = 0
  const tag = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.join('?')
    calls.push({ text, values })
    if (text.startsWith('SELECT id, session_version'))
      return [{ id: 'account', sessionVersion: 1, disabled: false }]
    if (text.startsWith('SELECT id, account_id'))
      return [
        {
          id: page.sessionRecordId,
          accountId: 'account',
          accountVersion: 1,
          createdAt: 1,
          lastSeenAt: 1,
          absoluteExpiresAt: 5000,
          revokedAt: null,
        },
      ]
    if (text.startsWith('SELECT revoked_at')) return [{ revoked_at: null }]
    return []
  }
  const sql = Object.assign(tag, {
    begin: async (run: (tx: typeof tag) => Promise<unknown>) => {
      transactions += 1
      return run(tag)
    },
  }) as unknown as Sql
  return { sql, calls, transactions: () => transactions }
}

test('accepts only whole lowercase 8-4-4-4-12 hexadecimal identifiers', () => {
  for (const id of [
    farm,
    cursor,
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
  ])
    assert.equal(inventoryUuid.test(id), true, id)

  for (const [name, value] of malformed)
    assert.equal(inventoryUuid.test(value), false, name)
})

test('every group has an exact length', () => {
  const groups = farm.split('-')
  for (const [index, group] of groups.entries()) {
    for (const changed of [group.slice(1), `${group}0`]) {
      const value = groups.with(index, changed).join('-')
      assert.equal(inventoryUuid.test(value), false, value)
    }
  }
})

test('validation keeps no state between identifiers', () => {
  // A global or sticky matcher would alternate results through lastIndex.
  for (const value of [farm, farm, cursor, 'bad', farm, cursor])
    assert.equal(inventoryUuid.test(value), value !== 'bad', value)
})

test('malformed farm or cursor identifiers never open an inventory transaction', async () => {
  const storage = recordingSql()
  const inventory = new PostgresConnectorInventory(storage.sql, () => 2)
  const refused = { ok: false, reason: 'invalid-input' }

  for (const [name, bad] of malformed) {
    assert.deepEqual(
      await inventory.listConnectors({ ...page, farmId: bad }),
      refused,
      name,
    )
    assert.deepEqual(
      await inventory.listConnectors({ ...page, farmId: farm, after: bad }),
      refused,
      name,
    )
    assert.deepEqual(
      await inventory.listFarms({ ...page, after: bad }),
      refused,
      name,
    )
  }

  assert.deepEqual(storage.calls, [])
  assert.equal(storage.transactions(), 0)
})

test('accepted farm and cursor identifiers are bound unchanged and unswapped', async () => {
  const storage = recordingSql()
  const inventory = new PostgresConnectorInventory(storage.sql, () => 2)

  assert.deepEqual(
    await inventory.listConnectors({ ...page, farmId: farm, after: cursor }),
    { ok: true, connectors: [], nextAfter: null },
  )

  const bound = (table: string) =>
    storage.calls.find((call) => call.text.includes(`FROM ${table} `))?.values
  assert.deepEqual(bound('farm.memberships'), [farm, 'account'])
  assert.deepEqual(bound('farm.connector_enrollments'), [
    farm,
    cursor,
    cursor,
    21,
  ])
})
