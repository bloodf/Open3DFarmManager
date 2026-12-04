// Boundary coverage for the finished job → library version link. The values
// refused here are the ones the job history columns would refuse too, and that
// insert shares the telemetry transaction. Nothing here runs SQL.
import { describe, expect, it } from 'vitest'
import type { TransactionSql } from 'postgres'
import type { TelemetryEvent } from '@open3dfarmmanager/farm-protocol'
import { jobsFromEvents } from '../../apps/farm/server/services/job-history-core.ts'
import { recordJobs } from '../../apps/farm/server/storage/job-history-store.ts'
import { jobLibraryLink } from '../../apps/farm/server/utils/job-library-links.ts'

const sha256 = '0123456789abcdef'.repeat(4)
/** Values that reach the function without having passed the protocol schema. */
const link = (last: Record<string, unknown>) =>
  jobLibraryLink(last as Parameters<typeof jobLibraryLink>[0])

describe('library hash boundaries', () => {
  it.each([
    ['one character short', sha256.slice(1)],
    ['one character long', `${sha256}0`],
    ['upper case', sha256.toUpperCase()],
    ['a non-hex character', `${sha256.slice(1)}g`],
    ['a trailing newline', `${sha256}\n`],
    ['a leading space', ` ${sha256}`],
  ])('leaves a hash with %s unlinked', (_, value) => {
    expect(link({ sha256: value, plate: 1 })).toBeUndefined()
  })

  it('does not coerce a value that only stringifies to a hash', () => {
    expect(link({ sha256: [sha256] })).toBeUndefined()
    expect(link({ sha256: { toString: () => sha256 } })).toBeUndefined()
  })
})

describe('plate boundaries', () => {
  it.each([1, 1000])('keeps plate %s', (plate) => {
    expect(link({ sha256, plate })).toStrictEqual({
      librarySha256: sha256,
      plate,
    })
  })

  it.each([-1, 1001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null])(
    'keeps the version and drops plate %s',
    (plate) => {
      expect(link({ sha256, plate })).toStrictEqual({ librarySha256: sha256 })
    },
  )
})

describe('a finished job with a bad link', () => {
  it('is still recorded, binding null instead of the refused value', async () => {
    const snapshot = (printerKey: string, lastJob: Record<string, unknown>) =>
      ({
        kind: 'printer-state',
        state: {
          printerKey,
          lastJob: { outcome: 'completed', endedAt: 1, ...lastJob },
        },
      }) as unknown as TelemetryEvent
    const inserts: unknown[][] = []
    const tx = async (_: TemplateStringsArray, ...values: unknown[]) => {
      inserts.push(values)
      return []
    }
    await recordJobs(
      tx as unknown as TransactionSql,
      { farmId: 'farm', agentId: 'agent' },
      jobsFromEvents([
        snapshot('p1', { sha256: sha256.toUpperCase(), plate: 2 }),
        snapshot('p2', { sha256, plate: 1001 }),
      ]),
    )
    // Bound columns: printer key, then library hash and plate before the end time.
    expect(
      inserts.map((values) => [values[2], ...values.slice(-3, -1)]),
    ).toStrictEqual([
      ['p1', null, null],
      ['p2', sha256, null],
    ])
  })
})
