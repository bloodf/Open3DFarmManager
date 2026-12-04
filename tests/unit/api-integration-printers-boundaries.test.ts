import { describe, expect, it } from 'vitest'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  getIntegrationPrinterStatus,
  listIntegrationPrinters,
  type IntegrationPrinterReader,
} from '../../apps/farm/server/utils/integration-printers.ts'

const farmA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const farmB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const printerA = 'aaaaaaaa-0000-4000-8000-000000000001'
const printerB = 'bbbbbbbb-0000-4000-8000-000000000002'

type Scope = IntegrationGrant['scopes'][number]

function grant(
  farmId: string,
  printerAssignmentId: string | null,
  scopes: Scope[] = ['printers:read'],
): IntegrationGrant {
  return {
    id: `grant-${farmId}-${printerAssignmentId ?? 'farm'}-${scopes.join(',')}`,
    appId: 'app',
    farmId,
    printerAssignmentId,
    scopes,
    requiresApproval: false,
    createdAt: 1,
    disabledAt: null,
    disabledReason: null,
  }
}

function principal(
  grants: IntegrationGrant[],
  emergencyGrants?: IntegrationGrant[],
): IntegrationPrincipal {
  return {
    appId: 'app',
    scopes: [...new Set(grants.flatMap((entry) => entry.scopes))],
    grants,
    ...(emergencyGrants ? { emergencyGrants } : {}),
  }
}

function row(
  overrides: Partial<IntegrationPrinterRow> = {},
): IntegrationPrinterRow {
  return {
    id: printerA,
    farmId: farmA,
    printerKey: 'printer-a',
    sandbox: false,
    state: {
      printerKey: 'printer-a',
      state: 'printing',
      progress: 0.5,
      observedAt: 1,
      identity: { vendor: 'Example', model: 'Model 1' },
      controls: ['pause', 'clear_hold', 'emergency_stop'],
    },
    observedAt: 1,
    ...overrides,
  }
}

/** Recording fake: returns exactly the rows it is given, never filters. */
function recordingReader(rows: IntegrationPrinterRow[]) {
  const listCalls: Parameters<IntegrationPrinterReader['readPrinters']>[0][] =
    []
  const getCalls: string[] = []
  const store: IntegrationPrinterReader = {
    async readPrinters(input) {
      listCalls.push(input)
      return rows.slice(0, input.limit)
    },
    async readPrinter(id) {
      getCalls.push(id)
      return rows.find((entry) => entry.id === id) ?? null
    },
  }
  return { store, listCalls, getCalls }
}

describe('integration printer list farm scoping', () => {
  it('narrows grants to the requested farm and normalises its case', async () => {
    const fake = recordingReader([])
    const result = await listIntegrationPrinters(
      principal([grant(farmA, null), grant(farmB, printerB)]),
      fake.store,
      new URLSearchParams({ farmId: farmA.toUpperCase() }),
    )
    expect(result).toEqual({ data: [], nextCursor: null })
    expect(fake.listCalls).toHaveLength(1)
    expect(fake.listCalls[0]).toMatchObject({
      farmId: farmA,
      farmIds: [farmA],
      farmWideFarmIds: [farmA],
      assignmentIds: [],
      limit: 51,
    })
  })

  it('answers not-found without reading when the farm has no read grant', async () => {
    const fake = recordingReader([row()])
    expect(
      await listIntegrationPrinters(
        principal([grant(farmA, null)]),
        fake.store,
        new URLSearchParams({ farmId: farmB }),
      ),
    ).toEqual({ error: 'not-found' })
    expect(fake.listCalls).toHaveLength(0)
  })

  it('ignores grants that lack printers:read', async () => {
    const fake = recordingReader([row()])
    expect(
      await listIntegrationPrinters(
        principal([
          grant(farmA, null, ['control:basic']),
          grant(farmA, printerA, ['control:emergency']),
        ]),
        fake.store,
        new URLSearchParams(),
      ),
    ).toEqual({ error: 'not-found' })
    expect(fake.listCalls).toHaveLength(0)
  })

  it('deduplicates overlapping grants before querying', async () => {
    const fake = recordingReader([])
    await listIntegrationPrinters(
      principal([
        grant(farmA, null),
        grant(farmA, null, ['printers:read', 'control:basic']),
        grant(farmA, printerA),
        grant(farmA, printerA, ['printers:read', 'control:basic']),
      ]),
      fake.store,
      new URLSearchParams(),
    )
    expect(fake.listCalls[0]).toMatchObject({
      farmIds: [farmA],
      farmWideFarmIds: [farmA],
      assignmentIds: [printerA],
    })
    expect(fake.listCalls[0]).not.toHaveProperty('farmId')
    expect(fake.listCalls[0]).not.toHaveProperty('afterId')
  })

  it.each([
    ['repeated farm filter', `farmId=${farmA}&farmId=${farmA}`],
    ['empty farm filter', 'farmId='],
    ['non-uuid farm filter', 'farmId=farm-a'],
    ['repeated limit', 'limit=1&limit=1'],
    ['zero limit', 'limit=0'],
    ['signed limit', 'limit=+5'],
    ['fractional limit', 'limit=1.5'],
    ['empty limit', 'limit='],
    ['repeated cursor', 'cursor=a&cursor=a'],
  ])('rejects %s before reading', async (_label, query) => {
    const fake = recordingReader([row()])
    expect(
      await listIntegrationPrinters(
        principal([grant(farmA, null)]),
        fake.store,
        new URLSearchParams(query),
      ),
    ).toEqual({ error: 'invalid-request' })
    expect(fake.listCalls).toHaveLength(0)
  })

  it.each([
    ['non-canonical padding', `${cursor(printerA, 5)}=`],
    ['non-uuid id', cursor('printer-a', 5)],
    ['negative snapshot', cursor(printerA, -1)],
    ['fractional snapshot', cursor(printerA, 1.5)],
    ['string snapshot', encode({ id: printerA, snapshotAt: '5' })],
    ['non-json payload', Buffer.from('nope').toString('base64url')],
  ])('rejects a cursor with %s', async (_label, value) => {
    const fake = recordingReader([row()])
    expect(
      await listIntegrationPrinters(
        principal([grant(farmA, null)]),
        fake.store,
        new URLSearchParams({ cursor: value }),
      ),
    ).toEqual({ error: 'invalid-request' })
    expect(fake.listCalls).toHaveLength(0)
  })

  it('resumes from the cursor snapshot and keeps the limit boundary', async () => {
    const fake = recordingReader([
      row(),
      row({ id: printerB, printerKey: 'printer-b' }),
    ])
    const page = await listIntegrationPrinters(
      principal([grant(farmA, null)]),
      fake.store,
      new URLSearchParams({ limit: '100', cursor: cursor(printerA, 42) }),
    )
    expect(fake.listCalls[0]).toMatchObject({
      afterId: printerA,
      snapshotAt: 42,
      limit: 101,
    })
    expect(page).toMatchObject({ nextCursor: null })

    const exact = await listIntegrationPrinters(
      principal([grant(farmA, null)]),
      fake.store,
      new URLSearchParams({ limit: '1', cursor: cursor(printerA, 42) }),
    )
    expect(exact).toMatchObject({ nextCursor: cursor(printerA, 42) })
  })
})

describe('integration printer list projection', () => {
  it('never exposes clear_hold and gates emergency_stop per printer', async () => {
    const fake = recordingReader([
      row(),
      row({ id: printerB, printerKey: 'printer-b' }),
    ])
    const result = await listIntegrationPrinters(
      principal(
        [grant(farmA, null)],
        [grant(farmA, printerA, ['control:emergency'])],
      ),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toMatchObject({
      data: [
        { id: printerA, controls: ['pause', 'emergency_stop'] },
        { id: printerB, controls: ['pause'] },
      ],
    })
  })

  it('does not offer emergency_stop from a read-only farm-wide grant', async () => {
    const fake = recordingReader([row()])
    const result = await listIntegrationPrinters(
      principal([grant(farmA, null)]),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toMatchObject({ data: [{ controls: ['pause'] }] })
  })

  it('does not offer emergency_stop from an emergency grant on another farm', async () => {
    const fake = recordingReader([row()])
    const result = await listIntegrationPrinters(
      principal(
        [grant(farmA, null)],
        [grant(farmB, null, ['control:emergency'])],
      ),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toMatchObject({ data: [{ controls: ['pause'] }] })
  })

  it('falls back to the principal grants for emergency_stop', async () => {
    const fake = recordingReader([row()])
    const result = await listIntegrationPrinters(
      principal([
        grant(farmA, null),
        grant(farmA, null, ['control:emergency']),
      ]),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toMatchObject({
      data: [{ controls: ['pause', 'emergency_stop'] }],
    })
  })

  it('projects invalid state without identity, specs or controls', async () => {
    const fake = recordingReader([
      row({ state: { state: 'printing', controls: ['emergency_stop'] } }),
    ])
    const result = await listIntegrationPrinters(
      principal(
        [grant(farmA, null)],
        [grant(farmA, null, ['control:emergency'])],
      ),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toEqual({
      data: [
        {
          id: printerA,
          farmId: farmA,
          printerKey: 'printer-a',
          controls: [],
          sandbox: false,
        },
      ],
      nextCursor: null,
    })
  })

  it('keeps partial identity members without inventing the other', async () => {
    const fake = recordingReader([
      row({
        sandbox: true,
        state: {
          printerKey: 'printer-a',
          state: 'idle',
          progress: 0,
          observedAt: 1,
          identity: { vendor: 'Example' },
        },
      }),
    ])
    const result = await listIntegrationPrinters(
      principal([grant(farmA, null)]),
      fake.store,
      new URLSearchParams(),
    )
    expect(result).toEqual({
      data: [
        {
          id: printerA,
          farmId: farmA,
          printerKey: 'printer-a',
          vendor: 'Example',
          controls: [],
          sandbox: true,
        },
      ],
      nextCursor: null,
    })
  })
})

describe('integration printer status identity selection', () => {
  it('refuses a malformed printer id without reading', async () => {
    const fake = recordingReader([row()])
    for (const id of ['', 'printer-a', `${printerA} `, `${printerA}x`])
      expect(
        await getIntegrationPrinterStatus(
          principal([grant(farmA, null)]),
          fake.store,
          id,
        ),
      ).toEqual({ error: 'not-found' })
    expect(fake.getCalls).toHaveLength(0)
  })

  it('hides a printer whose farm has only a non-read grant', async () => {
    const fake = recordingReader([row()])
    expect(
      await getIntegrationPrinterStatus(
        principal([
          grant(farmA, null, ['control:basic', 'control:emergency']),
          grant(farmB, null),
        ]),
        fake.store,
        printerA,
      ),
    ).toEqual({ error: 'not-found' })
  })

  it('reports identity from the stored row, not the requested id', async () => {
    const fake = recordingReader([row({ id: printerA })])
    fake.store.readPrinter = async (id) => {
      fake.getCalls.push(id)
      return row({ id: printerA })
    }
    const status = await getIntegrationPrinterStatus(
      principal([grant(farmA, printerA)]),
      fake.store,
      printerA.toUpperCase(),
    )
    expect(fake.getCalls).toEqual([printerA.toUpperCase()])
    expect(status).toMatchObject({ printerId: printerA, farmId: farmA })
  })
})

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function cursor(id: string, snapshotAt: number) {
  return encode({ id, snapshotAt })
}
