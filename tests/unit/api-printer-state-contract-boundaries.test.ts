import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'
import {
  parseStoredPrinterState,
  projectPrinterState,
  type PrinterStateRow,
} from '../../apps/farm/server/services/printer-states-core.ts'
import { PostgresPrinterStateReader } from '../../apps/farm/server/storage/postgres-printer-state-reader.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const assignmentId = '22222222-2222-4222-8222-222222222222'
const siblingId = '33333333-3333-4333-8333-333333333333'
const now = 1_700_000_000_000

const row: PrinterStateRow = {
  assignmentId,
  printerKey: 'printer-a',
  state: 'idle',
  progress: undefined,
  toolTemperatureCelsius: undefined,
  bedTemperatureCelsius: undefined,
  observedAt: 1,
}

/** A snapshot the protocol accepts as `unknown` without any progress. */
const unknownSnapshot = {
  printerKey: 'printer-a',
  state: 'unknown',
  preformStatus: 'synthetic status',
  observedAt: 1,
}

describe('published printer state projection', () => {
  it('publishes only the allowed fields of a wider row', () => {
    const wide = {
      ...row,
      farmId,
      agentId: 'agent',
      connectorStatus: 'online',
      controls: ['pause'],
      ready: true,
    }

    expect(projectPrinterState(wide)).toStrictEqual({
      assignmentId,
      printerKey: 'printer-a',
      state: 'idle',
      progress: undefined,
      temperatures: { toolCelsius: undefined, bedCelsius: undefined },
      observedAt: 1,
    })
  })

  it('never turns a missing reading into zero on the wire', () => {
    const wire = JSON.parse(JSON.stringify(projectPrinterState(row)))

    expect(wire).toStrictEqual({
      assignmentId,
      printerKey: 'printer-a',
      state: 'idle',
      temperatures: {},
      observedAt: 1,
    })
  })

  it('keeps reported zeros and cleared assignment labels', () => {
    const projected = projectPrinterState({
      ...row,
      displayName: null,
      groupName: null,
      location: null,
      sortOrder: 0,
      progress: 0,
      toolTemperatureCelsius: 0,
      bedTemperatureCelsius: 0,
      observedAt: 0,
    })

    expect(projected).toMatchObject({
      displayName: null,
      groupName: null,
      location: null,
      sortOrder: 0,
      progress: 0,
      temperatures: { toolCelsius: 0, bedCelsius: 0 },
      observedAt: 0,
    })
  })

  it('reports an old unknown observation as stored, with no readiness', () => {
    const projected = projectPrinterState({ ...row, state: 'unknown' })

    expect(projected.state).toBe('unknown')
    expect(projected.observedAt).toBe(1)
    expect(Object.keys(projected).sort()).toEqual([
      'assignmentId',
      'observedAt',
      'printerKey',
      'progress',
      'state',
      'temperatures',
    ])
  })
})

describe('stored snapshot gate', () => {
  it('returns an unknown observation without filling in readings', () => {
    expect(parseStoredPrinterState(unknownSnapshot)).toStrictEqual(
      unknownSnapshot,
    )
  })

  it('returns an offline observation without progress or controls', () => {
    const offline = {
      printerKey: 'printer-a',
      state: 'offline',
      observedAt: 0,
    }

    expect(parseStoredPrinterState(offline)).toStrictEqual(offline)
  })

  it.each([
    ['no snapshot', undefined],
    ['a null column', null],
    ['an encoded string', JSON.stringify(unknownSnapshot)],
    ['a list', [unknownSnapshot]],
    ['no printer key', { state: 'offline', observedAt: 1 }],
    ['an empty printer key', { ...unknownSnapshot, printerKey: '' }],
    ['no observation instant', { printerKey: 'printer-a', state: 'offline' }],
    ['a negative instant', { ...unknownSnapshot, observedAt: -1 }],
    ['an unpublished state', { ...unknownSnapshot, state: 'ready' }],
    ['invented readiness', { ...unknownSnapshot, ready: true }],
    ['a farm claim', { ...unknownSnapshot, farmId }],
    ['an assignment claim', { ...unknownSnapshot, assignmentId }],
    [
      'idle with no progress or last job',
      { printerKey: 'printer-a', state: 'idle', observedAt: 1 },
    ],
    [
      'unknown with no supporting observation',
      { printerKey: 'printer-a', state: 'unknown', observedAt: 1 },
    ],
    // Queue recovery tolerates this text; a published state does not.
    ['ill-formed Unicode', { ...unknownSnapshot, printerKey: '\ud800' }],
  ])('rejects %s', (_label, value) => {
    expect(parseStoredPrinterState(value)).toBeUndefined()
  })
})

describe('farm and assignment binding with a fake store', () => {
  it('scopes both reads to the farm and drops only the rejected snapshot', async () => {
    const queries: { text: string; values: unknown[] }[] = []
    const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?')
      queries.push({ text, values })
      if (text.includes('FROM farm.session_accounts'))
        return [{ id: 'account', sessionVersion: 1, disabled: false }]
      if (text.includes('FROM farm.account_sessions'))
        return [
          {
            id: 'session',
            accountId: 'account',
            accountVersion: 1,
            createdAt: now - 2000,
            lastSeenAt: now - 1000,
            absoluteExpiresAt: now + 100_000,
            revokedAt: null,
          },
        ]
      if (text.includes('FROM farm.memberships')) return [{ revoked_at: null }]
      if (text.includes('FROM farm.printer_assignments'))
        return [
          {
            assignmentId,
            printerKey: 'printer-a',
            state: { ...unknownSnapshot, ready: true },
          },
          {
            assignmentId: siblingId,
            printerKey: 'printer-b',
            state: { ...unknownSnapshot, printerKey: 'printer-b' },
          },
        ]
      return []
    }
    const sql = { begin: async (run: (fn: typeof tx) => unknown) => run(tx) }
    const reader = new PostgresPrinterStateReader(
      sql as unknown as Sql,
      () => now,
    )

    const result = await reader.list({
      farmId,
      sessionRecordId: 'session',
      policy: { idleTimeoutMs: 100_000 },
    })

    if (!result.ok) throw new Error(result.reason)
    expect(result.states.map(projectPrinterState)).toStrictEqual([
      {
        assignmentId: siblingId,
        printerKey: 'printer-b',
        state: 'unknown',
        progress: undefined,
        temperatures: { toolCelsius: undefined, bedCelsius: undefined },
        observedAt: 1,
      },
    ])
    const valuesFor = (table: string) =>
      queries.find((query) => query.text.includes(table))?.values
    expect(valuesFor('FROM farm.memberships')).toEqual([farmId, 'account'])
    expect(valuesFor('FROM farm.printer_assignments')).toEqual([farmId])
  })
})
