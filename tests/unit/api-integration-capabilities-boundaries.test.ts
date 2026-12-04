import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { IntegrationScope } from '../../apps/farm/server/services/integration-apps.ts'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import {
  getIntegrationPrinterCapabilities,
  qualifyPrinterState,
} from '../../apps/farm/server/utils/integration-capabilities.ts'

const NOW = 1_800_000_000_000
const farmId = 'aaaaaaaa-0000-4000-8000-000000000001'
const otherFarmId = 'aaaaaaaa-0000-4000-8000-000000000002'
const printerId = 'bbbbbbbb-0000-4000-8000-000000000001'
const otherPrinterId = 'bbbbbbbb-0000-4000-8000-000000000002'

interface Identity {
  vendor: string
  model: string
  firmware: string
}

// Identities of recorded hardware runs, so that each case below departs from a
// qualified printer in one way only.
function recorded(report: string) {
  const { vendor, model, firmware } = (
    JSON.parse(
      readFileSync(
        new URL(`../../docs/hardware-reports/${report}`, import.meta.url),
        'utf8',
      ),
    ) as { identity: Identity }
  ).identity
  return { vendor, model, firmware }
}

const moonraker = recorded('2026-11-21-sovol-sv06-moonraker.json')
const kobra = recorded('2026-11-21-anycubic-kobra-x-native.json')

function state(overrides: Record<string, unknown> = {}) {
  return {
    printerKey: 'sim',
    observedAt: NOW,
    identity: moonraker,
    state: 'idle',
    progress: 0,
    ...overrides,
  }
}

const offline = {
  state: 'offline',
  lastSuccessAt: null,
  p50Ms: null,
  p95Ms: null,
  reconnects: 1,
  lastErrorCode: null,
}

function principal(
  grantFarmId: string,
  scopes: IntegrationScope[],
  printerAssignmentId: string | null = null,
): IntegrationPrincipal {
  return {
    appId: 'app',
    // The application-wide scope list is not authority over a printer.
    scopes: ['printers:read'],
    grants: [
      {
        id: 'grant',
        appId: 'app',
        farmId: grantFarmId,
        printerAssignmentId,
        scopes,
        requiresApproval: false,
        createdAt: 1,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  }
}

function read(app: IntegrationPrincipal, stored: unknown = state()) {
  const row: IntegrationPrinterRow = {
    id: printerId,
    farmId,
    printerKey: 'sim',
    displayName: 'Impressora de teste',
    sandbox: false,
    state: stored,
    observedAt: NOW,
  }
  return getIntegrationPrinterCapabilities(
    app,
    { readPrinter: async () => row },
    printerId,
  )
}

describe('single printer capabilities within the owner grant', () => {
  it('answers only the qualification to a covering printers:read grant', async () => {
    for (const app of [
      principal(farmId, ['printers:read']),
      principal(farmId, ['printers:read'], printerId),
    ]) {
      const result = await read(app)
      expect(Object.keys(result).sort()).toEqual([
        'catalogId',
        'evidenceRevision',
        'operation',
        'printerId',
      ])
      expect(result).toMatchObject({
        printerId,
        operation: 'monitoring-only',
        catalogId: 'klipper-generic-moonraker',
      })
    }
  })

  it('discloses nothing without printers:read on this farm and printer', async () => {
    const uncovered: [string, IntegrationPrincipal][] = [
      [
        'control and camera scopes only',
        principal(farmId, [
          'camera:view',
          'control:extended',
          'control:emergency',
        ]),
      ],
      ['another farm, farm-wide', principal(otherFarmId, ['printers:read'])],
      [
        'this printer id under another farm',
        principal(otherFarmId, ['printers:read'], printerId),
      ],
      [
        'another printer of this farm',
        principal(farmId, ['printers:read'], otherPrinterId),
      ],
      ['no grant', { appId: 'app', scopes: ['printers:read'], grants: [] }],
    ]
    for (const [name, app] of uncovered)
      expect(await read(app), name).toEqual({ error: 'not-found' })
  })
})

describe('advertised controls and observed firmware', () => {
  const controls = ['pause', 'resume', 'cancel', 'start_print']

  it('never upgrades an operation from the controls a printer advertises', () => {
    expect(qualifyPrinterState(state({ controls })).operation).toBe(
      'monitoring-only',
    )
    expect(
      qualifyPrinterState(state({ identity: kobra, controls })).operation,
    ).toBe('monitoring-only')
    expect(
      qualifyPrinterState(
        state({
          identity: { ...moonraker, firmware: '0.0.0-sim' },
          controls,
        }),
      ).operation,
    ).toBe('unknown-firmware')
    expect(
      qualifyPrinterState(
        state({
          identity: { ...moonraker, vendor: 'Acme' },
          controls,
        }),
      ),
    ).toEqual({
      operation: 'unqualified',
      catalogId: null,
      evidenceRevision: null,
    })
  })

  it('accepts recorded firmware only for the catalog entry that recorded it', () => {
    for (const [identity, firmware] of [
      [kobra, moonraker.firmware],
      [moonraker, kobra.firmware],
      [moonraker, `${moonraker.firmware}-dirty`],
    ] as const)
      expect(
        qualifyPrinterState(state({ identity: { ...identity, firmware } }))
          .operation,
        `${identity.model} on ${firmware}`,
      ).toBe('unknown-firmware')
  })

  it('reads the firmware report only when the identity names no firmware', () => {
    const unnamed = { vendor: moonraker.vendor, model: moonraker.model }
    const operation = (overrides: Record<string, unknown>) =>
      qualifyPrinterState(state(overrides)).operation

    expect(operation({ identity: unnamed })).toBe('unknown-firmware')
    expect(
      operation({
        identity: unnamed,
        firmware: { current: moonraker.firmware },
      }),
    ).toBe('monitoring-only')
    expect(
      operation({
        identity: { ...unnamed, firmware: '0.0.0-sim' },
        firmware: { current: moonraker.firmware },
      }),
    ).toBe('unknown-firmware')
  })

  it('does not lend the generic Moonraker evidence to a model with its own entry', () => {
    for (const model of ['SV08', 'Moonraker K1', 'Moonraker Voron']) {
      const result = qualifyPrinterState(
        state({ identity: { ...moonraker, model } }),
      )
      expect(result.operation, model).toBe('unqualified')
      expect(result.catalogId, model).not.toBe('klipper-generic-moonraker')
    }
  })

  it('treats a missing or unreadable stored state as unqualified', async () => {
    for (const stored of [
      null,
      {},
      state({ writeReady: true }),
      state({ state: 'ready' }),
      state({ progress: undefined }),
    ])
      expect(await read(principal(farmId, ['printers:read']), stored)).toEqual({
        printerId,
        operation: 'unqualified',
        catalogId: null,
        evidenceRevision: null,
      })
  })

  it('reports degradation before firmware, and only with hardware evidence', () => {
    expect(
      qualifyPrinterState(
        state({
          identity: { ...moonraker, firmware: '0.0.0-sim' },
          linkHealth: { ...offline, state: 'reconnecting' },
        }),
      ).operation,
    ).toBe('temporarily-unavailable')
    expect(
      qualifyPrinterState(
        state({
          identity: { vendor: 'bambu', model: 'P2S', firmware: '01.08.02.00' },
          linkHealth: offline,
        }),
      ),
    ).toMatchObject({ operation: 'unqualified', catalogId: 'bambu-p2s' })
  })
})
