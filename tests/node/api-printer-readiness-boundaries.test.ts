import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { IntegrationScope } from '../../apps/farm/server/services/integration-apps.ts'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import type { IntegrationPrinterReader } from '../../apps/farm/server/utils/integration-printers.ts'
import {
  listIntegrationPrinterReadiness,
  printerReadiness,
} from '../../apps/farm/server/utils/integration-printers-readiness.ts'

const NOW = 1_800_000_000_000
const farmId = 'aaaaaaaa-0000-4000-8000-000000000001'
const otherFarmId = 'aaaaaaaa-0000-4000-8000-000000000002'

function printerId(index: number) {
  return `bbbbbbbb-0000-4000-8000-${String(index).padStart(12, '0')}`
}

// Identity of a recorded hardware run, so that a fresh healthy reading is
// eligible and each case below removes eligibility for one reason only.
const { identity } = JSON.parse(
  readFileSync(
    new URL(
      '../../docs/hardware-reports/2026-11-21-anycubic-kobra-x-native.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { identity: { vendor: string; model: string; firmware: string } }

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    printerKey: 'sim',
    observedAt: NOW,
    identity: {
      vendor: identity.vendor,
      model: identity.model,
      firmware: identity.firmware,
    },
    state: 'idle',
    progress: 0,
    ...overrides,
  }
}

function link(state: 'connected' | 'reconnecting' | 'offline') {
  return {
    state,
    lastSuccessAt: NOW,
    p50Ms: null,
    p95Ms: null,
    reconnects: 0,
    lastErrorCode: null,
  }
}

function row(
  state: unknown,
  observedAt: number | null = NOW,
  index = 1,
): IntegrationPrinterRow {
  return {
    id: printerId(index),
    farmId,
    printerKey: 'sim',
    sandbox: false,
    state,
    observedAt,
  }
}

function principal(
  scopes: IntegrationScope[] = ['printers:read'],
): IntegrationPrincipal {
  return {
    appId: 'app',
    scopes,
    grants: [
      {
        id: 'grant',
        appId: 'app',
        farmId,
        printerAssignmentId: null,
        scopes,
        requiresApproval: false,
        createdAt: 1,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  }
}

function recordingReader(rows: IntegrationPrinterRow[]) {
  const reads: Parameters<IntegrationPrinterReader['readPrinters']>[0][] = []
  const reader: IntegrationPrinterReader = {
    async readPrinters(input) {
      reads.push(input)
      return rows
        .filter((entry) => !input.afterId || entry.id > input.afterId)
        .slice(0, input.limit)
    },
    async readPrinter() {
      throw new Error('the readiness list must not read single printers')
    },
  }
  return { reader, reads }
}

test('a fresh healthy observation of qualified hardware is the eligible baseline', () => {
  assert.deepEqual(printerReadiness(row(healthy()), NOW), {
    printerId: printerId(1),
    farmId,
    printerKey: 'sim',
    paired: true,
    eligible: true,
    observedAt: NOW,
    degradedReason: null,
    setupPath: `/impressoras/sim?farm=${farmId}`,
  })
})

test('a missing or unreadable state is never eligible, whatever the row time says', () => {
  const unreadable: [string, unknown][] = [
    ['never reported', null],
    ['absent', undefined],
    ['empty', {}],
    ['not an object', 'idle'],
    ['unrecognised field', healthy({ writeReady: true })],
    ['unrecognised state', healthy({ state: 'ready' })],
    ['online without progress', healthy({ progress: undefined })],
  ]
  for (const [name, state] of unreadable) {
    for (const observedAt of [null, NOW]) {
      const result = printerReadiness(row(state, observedAt), NOW)
      assert.equal(result.eligible, false, name)
      assert.equal(result.observedAt, observedAt, name)
      assert.equal(result.degradedReason, null, name)
    }
    const old = printerReadiness(row(state, NOW - 60_001), NOW)
    assert.equal(old.eligible, false, name)
    assert.equal(old.degradedReason, 'stale', name)
  }
})

test('eligibility ends one millisecond after the 60 second freshness window', () => {
  const edge = printerReadiness(row(healthy(), NOW - 60_000), NOW)
  assert.equal(edge.eligible, true)
  assert.equal(edge.degradedReason, null)

  const past = printerReadiness(row(healthy(), NOW - 60_001), NOW)
  assert.equal(past.eligible, false)
  assert.equal(past.degradedReason, 'stale')
  assert.equal(past.observedAt, NOW - 60_001)
})

test('the stored observation time decides freshness; the state time only fills a gap', () => {
  const staleRow = printerReadiness(row(healthy(), NOW - 60_001), NOW)
  assert.equal(staleRow.eligible, false)
  assert.equal(staleRow.degradedReason, 'stale')

  const staleState = healthy({ observedAt: NOW - 60_001 })
  const fallback = printerReadiness(row(staleState, null), NOW)
  assert.equal(fallback.eligible, false)
  assert.equal(fallback.degradedReason, 'stale')
  assert.equal(fallback.observedAt, NOW - 60_001)
})

test('a future observation is withheld and is not eligible', () => {
  for (const [state, observedAt] of [
    [healthy(), NOW + 1],
    [healthy({ observedAt: NOW + 1 }), null],
  ] as const) {
    const result = printerReadiness(row(state, observedAt), NOW)
    assert.equal(result.eligible, false)
    assert.equal(result.observedAt, null)
  }
})

test('each degraded condition blocks eligibility and keeps its reason when also stale', () => {
  const cases = [
    ['offline', healthy({ state: 'offline', progress: undefined })],
    ['offline', healthy({ linkHealth: link('offline') })],
    ['reconnecting', healthy({ linkHealth: link('reconnecting') })],
    [
      'reconnecting',
      healthy({ state: 'printing', linkHealth: link('reconnecting') }),
    ],
    ['error', healthy({ state: 'error', linkHealth: link('connected') })],
    ['unknown-state', healthy({ state: 'unknown' })],
    [
      'client-certificate-missing',
      healthy({ statusReason: 'client-certificate-missing' }),
    ],
    [
      'firmware-shutdown',
      healthy({
        state: 'error',
        statusReason: 'firmware-shutdown',
        linkHealth: link('offline'),
      }),
    ],
  ] as const
  for (const [reason, state] of cases) {
    for (const observedAt of [NOW, NOW - 60_001]) {
      const result = printerReadiness(row(state, observedAt), NOW)
      assert.equal(result.eligible, false, reason)
      assert.equal(result.degradedReason, reason)
      assert.equal(result.observedAt, observedAt, reason)
    }
  }
})

test('a fresh healthy link does not make unproven hardware eligible', () => {
  const cases: [string, unknown][] = [
    ['no identity', healthy({ identity: undefined })],
    [
      'no firmware',
      healthy({
        identity: { vendor: identity.vendor, model: identity.model },
      }),
    ],
    [
      'unrecorded firmware',
      healthy({ identity: { ...healthy().identity, firmware: '0.0.0-sim' } }),
    ],
  ]
  for (const [name, state] of cases) {
    const result = printerReadiness(
      row(
        { ...(state as object), linkHealth: link('connected'), controls: [] },
        NOW,
      ),
      NOW,
    )
    assert.equal(result.eligible, false, name)
    assert.equal(result.degradedReason, null, name)
  }
})

test('degraded, stale and missing printers stay readable and none is reported eligible', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const rows = [
    row(null, null, 1),
    row(healthy(), NOW - 60_001, 2),
    row(healthy({ linkHealth: link('reconnecting') }), NOW, 3),
    row(healthy(), NOW, 4),
  ]
  const before = structuredClone(rows)
  const { reader, reads } = recordingReader(rows)

  const page = await listIntegrationPrinterReadiness(
    principal(),
    reader,
    new URLSearchParams(),
  )

  assert.ok('data' in page && page.data)
  assert.deepEqual(
    page.data.map((entry) => [
      entry.printerId,
      entry.eligible,
      entry.degradedReason,
      entry.observedAt,
    ]),
    [
      [printerId(1), false, null, null],
      [printerId(2), false, 'stale', NOW - 60_001],
      [printerId(3), false, 'reconnecting', NOW],
      [printerId(4), true, null, NOW],
    ],
  )
  assert.equal(page.nextCursor, null)
  assert.equal(reads.length, 1)
  assert.deepEqual(rows, before)
})

test('a continuation page judges freshness now, not at the first page snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const { reader, reads } = recordingReader([
    row(healthy(), NOW, 1),
    row(healthy(), NOW, 2),
  ])

  const first = await listIntegrationPrinterReadiness(
    principal(),
    reader,
    new URLSearchParams({ limit: '1' }),
  )
  assert.ok('data' in first && first.data && first.nextCursor)
  assert.equal(first.data[0]!.eligible, true)

  t.mock.timers.tick(60_001)
  const second = await listIntegrationPrinterReadiness(
    principal(),
    reader,
    new URLSearchParams({ limit: '1', cursor: first.nextCursor }),
  )

  assert.ok('data' in second && second.data)
  assert.equal(reads[1]!.snapshotAt, NOW)
  assert.equal(second.data[0]!.printerId, printerId(2))
  assert.equal(second.data[0]!.eligible, false)
  assert.equal(second.data[0]!.degradedReason, 'stale')
})

test('control scopes or another farm do not open the readiness list', async () => {
  const { reader, reads } = recordingReader([row(healthy())])

  assert.deepEqual(
    await listIntegrationPrinterReadiness(
      principal(['control:emergency']),
      reader,
      new URLSearchParams(),
    ),
    { error: 'not-found' },
  )
  assert.deepEqual(
    await listIntegrationPrinterReadiness(
      principal(),
      reader,
      new URLSearchParams({ farmId: otherFarmId }),
    ),
    { error: 'not-found' },
  )
  assert.equal(reads.length, 0)
})
