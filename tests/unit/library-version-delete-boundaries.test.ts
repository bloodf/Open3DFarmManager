import type { Sql } from 'postgres'
import { describe, expect, it, vi } from 'vitest'

import {
  isLibraryVersionInUse,
  softDeleteLibraryVersion,
  type DeletedLibraryVersion,
} from '../../apps/farm/server/utils/library/version-delete.ts'

/**
 * The shared soft-delete write against a recording tagged-template double. This
 * proves the bound parameters, the statement text and the control flow only;
 * row matching, migration 0134's guard and rollback need PostgreSQL.
 */
const FARM = '11111111-1111-4111-8111-111111111111'
const ITEM = '55555555-5555-4555-8555-555555555555'
const VERSION = '44444444-4444-4444-8444-444444444444'
const NOW = 1_234

const marked: DeletedLibraryVersion = {
  id: VERSION,
  itemId: ITEM,
  deletedAt: NOW,
}

function recordingTx(
  respond: () => Promise<DeletedLibraryVersion[]> = async () => [marked],
) {
  const statements: { query: string; values: unknown[] }[] = []
  const tx = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push({
      query: strings.join('?').replace(/\s+/g, ' ').trim(),
      values,
    })
    return respond()
  }) as unknown as Sql
  return { tx, statements }
}

const auditDouble = () =>
  vi.fn(async (_tx: Sql, _version: DeletedLibraryVersion) => {})

const input = { farmId: FARM, versionId: VERSION, now: NOW }

const STATEMENT =
  'UPDATE farm.library_versions SET deleted_at=? ' +
  'WHERE id=?::uuid AND farm_id=?::uuid ' +
  'AND (?::uuid IS NULL OR item_id=?::uuid) ' +
  'AND deleted_at IS NULL ' +
  'RETURNING id, item_id AS "itemId", deleted_at::float8 AS "deletedAt"'

describe('softDeleteLibraryVersion bindings', () => {
  it('issues one mark bound to the farm, version and expected item, touching nothing else', async () => {
    const { tx, statements } = recordingTx()
    await softDeleteLibraryVersion(tx, {
      ...input,
      expectedItemId: ITEM,
      audit: auditDouble(),
    })
    // The exact text: a soft delete only, with every constraint conjoined and
    // no value spliced into the SQL.
    expect(statements).toEqual([
      { query: STATEMENT, values: [NOW, VERSION, FARM, ITEM, ITEM] },
    ])
  })

  it('binds SQL null, not undefined, when the caller has no item constraint', async () => {
    const { tx, statements } = recordingTx()
    await softDeleteLibraryVersion(tx, { ...input, audit: auditDouble() })
    expect(statements).toEqual([
      { query: STATEMENT, values: [NOW, VERSION, FARM, null, null] },
    ])
  })

  it('does not drop an empty expected item into the unconstrained branch', async () => {
    const { tx, statements } = recordingTx(async () => [])
    await softDeleteLibraryVersion(tx, {
      ...input,
      expectedItemId: '',
      audit: auditDouble(),
    })
    // PostgreSQL rejects ''::uuid; null here would silently widen the delete.
    expect(statements[0]?.values).toEqual([NOW, VERSION, FARM, '', ''])
  })
})

describe('softDeleteLibraryVersion audit', () => {
  it('returns null and never audits when no live version matched', async () => {
    // Absent, already deleted, other farm and other item all return no row.
    const { tx, statements } = recordingTx(async () => [])
    const audit = auditDouble()
    await expect(
      softDeleteLibraryVersion(tx, { ...input, audit }),
    ).resolves.toBeNull()
    expect(audit).not.toHaveBeenCalled()
    expect(statements).toHaveLength(1)
  })

  it('audits once, on the same transaction, with the row the mark returned', async () => {
    // Distinct from the input, so the entry cannot be rebuilt from the request.
    const row = {
      id: '77777777-7777-4777-8777-777777777777',
      itemId: '88888888-8888-4888-8888-888888888888',
      deletedAt: 9_999,
    }
    const { tx } = recordingTx(async () => [row])
    const audit = auditDouble()
    await expect(
      softDeleteLibraryVersion(tx, { ...input, audit }),
    ).resolves.toBe(row)
    expect(audit).toHaveBeenCalledTimes(1)
    expect(audit.mock.calls[0]?.[0]).toBe(tx)
    expect(audit.mock.calls[0]?.[1]).toBe(row)
  })

  it('waits for the mark before auditing and for the audit before reporting success', async () => {
    const mark = Promise.withResolvers<DeletedLibraryVersion[]>()
    const written = Promise.withResolvers<void>()
    const audit = vi.fn(() => written.promise)
    const { tx } = recordingTx(() => mark.promise)
    let settled = false
    const result = softDeleteLibraryVersion(tx, { ...input, audit }).finally(
      () => {
        settled = true
      },
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(audit).not.toHaveBeenCalled()

    mark.resolve([marked])
    await new Promise((resolve) => setImmediate(resolve))
    expect(audit).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)

    written.resolve()
    await expect(result).resolves.toBe(marked)
  })
})

describe('softDeleteLibraryVersion refusal propagation', () => {
  const refusal = () =>
    Object.assign(new Error('refused'), {
      code: '23514',
      constraint_name: 'library_version_in_use',
    })

  it('rejects with the guard refusal itself, without auditing or retrying', async () => {
    const error = refusal()
    const { tx, statements } = recordingTx(() => Promise.reject(error))
    const audit = auditDouble()
    await expect(
      softDeleteLibraryVersion(tx, { ...input, audit }),
    ).rejects.toBe(error)
    expect(audit).not.toHaveBeenCalled()
    expect(statements).toHaveLength(1)
  })

  it('rejects with the audit failure so the caller transaction rolls back', async () => {
    const error = new Error('audit insert failed')
    const { tx, statements } = recordingTx()
    const audit = vi.fn(() => Promise.reject(error))
    await expect(
      softDeleteLibraryVersion(tx, { ...input, audit }),
    ).rejects.toBe(error)
    expect(audit).toHaveBeenCalledTimes(1)
    expect(statements).toHaveLength(1)
  })
})

describe('isLibraryVersionInUse input shapes', () => {
  it.each([
    ['undefined', undefined],
    ['a string', 'library_version_in_use'],
    ['the SQLSTATE alone', { code: '23514' }],
    ['the constraint alone', { constraint_name: 'library_version_in_use' }],
    [
      'a numeric SQLSTATE',
      { code: 23514, constraint_name: 'library_version_in_use' },
    ],
    [
      'another driver property name',
      { code: '23514', constraint: 'library_version_in_use' },
    ],
    [
      'a wrapped refusal',
      {
        cause: { code: '23514', constraint_name: 'library_version_in_use' },
      },
    ],
  ])('does not classify %s as in use', (_name, error) => {
    expect(isLibraryVersionInUse(error)).toBe(false)
  })
})
