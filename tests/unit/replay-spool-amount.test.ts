// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, expect, it, vi } from 'vitest'
import { activeSlotSpools } from '../../apps/farm/app/utils/slot-spools.ts'
import { liveReplayIndex } from '../../apps/farm/app/utils/replay-live.ts'
import {
  chosenReplaySlot,
  type ReplayPrinter,
} from '../../apps/farm/app/utils/replay-view.ts'
import { filamentAmountView } from '../../apps/farm/app/utils/filament-amount-view.ts'
import {
  matchFilament,
  slotPaint,
} from '../../apps/farm/app/utils/filament-match.ts'
import type {
  FarmRow,
  FarmSpoolObservation,
} from '../../apps/farm/app/utils/farm-view.ts'

const now = { wall: 50_000, mono: 40_000 }
const scope = {
  farmId: '00000000-0000-4000-8000-000000000001',
  printerKey: 'printer-fixture',
  assignmentId: '00000000-0000-4000-8000-000000000003',
  agentId: '00000000-0000-4000-8000-000000000004',
}
const service = '00000000-0000-4000-8000-000000000011'
const row: FarmRow = {
  assignment: { ...scope, status: 'active', connectorStatus: 'approved' },
  connection: 'authenticated',
  localOrigin: null,
  observation: {
    received: now,
    historical: false,
    sourceClockComparable: true,
    state: {
      printerKey: scope.printerKey,
      state: 'idle',
      observedAt: now.wall,
      materials: [{ slot: '0', materialType: 'PLA', colorHex: 'FF0000FF' }],
    },
  },
}
const stock = (amount: number): FarmSpoolObservation => ({
  agentId: scope.agentId,
  received: now,
  historical: false,
  inventory: {
    observedAt: now.wall,
    stale: false,
    total: 1,
    serviceId: service,
    spools: [
      {
        spoolId: 11,
        name: null,
        location: null,
        archived: false,
        material: 'PLA',
        colorHex: '0000ff',
        remainingGrams: amount,
      },
    ],
  },
})
const envelope = {
  version: 2,
  ...scope,
  slots: { '0': { spoolId: 11, serviceId: service } },
}
const key = `openfarm.active-spool.v2.${scope.farmId}.${scope.printerKey}`
const legacy = `openfarm.active-spool.${scope.farmId}.${scope.printerKey}`
const data = new Map<string, string>()
vi.stubGlobal('window', {
  localStorage: { getItem: (key: string) => data.get(key) ?? null },
})
afterEach(() => data.clear())

function project(
  farmId = scope.farmId,
  currentRow = row,
  inventory = [stock(500)],
  clock = now,
) {
  const info = liveReplayIndex(
    [currentRow],
    { kind: 'loading' },
    false,
    clock,
    (item) => activeSlotSpools({ farmId, row: item, inventory, now: clock }),
  ).get(scope.printerKey)!
  const printer: ReplayPrinter = {
    key: scope.printerKey,
    label: 'Printer',
    agentId: scope.agentId,
    model: 'X',
    nozzleDiameters: [],
    ...info,
  }
  return chosenReplaySlot(printer, [0], 0)
}

it('carries confirmed grams and selected colour through the real replay projection', () => {
  data.set(key, JSON.stringify(envelope))
  const selected = project()
  expect(selected?.spoolmanRemainingWeight).toBe(500)
  expect(selected?.spoolmanInitialWeight).toBeUndefined()
  expect(filamentAmountView(selected).text).toContain('500 g')
  expect(slotPaint(selected?.colorHex)).toBe('#0000ff')
  expect(matchFilament({ type: 'PLA', colour: '#ff0000' }, selected).kind).toBe(
    'colour-differs',
  )
  const percentStock = stock(500)
  percentStock.inventory!.spools[0]!.remainingPercent = 25
  expect(
    filamentAmountView(project(scope.farmId, row, [percentStock])).text,
  ).toContain('25%')
  const zero = project(scope.farmId, row, [stock(0)])
  expect(zero?.spoolmanRemainingWeight).toBe(0)
  expect(filamentAmountView(zero).text).toContain('0 g')
  const negative = project(scope.farmId, row, [stock(-1)])
  expect(negative?.spoolmanRemainingWeight).toBe(-1)
  expect(filamentAmountView(negative).text).toBe('Quantidade desconhecida')
})

it('never promotes unconfirmed, wrong scope, stale or historical amounts', () => {
  data.set(legacy, JSON.stringify({ '0': 11 }))
  expect(project()?.spoolmanRemainingWeight).toBeUndefined()
  data.set(key, 'invalid')
  expect(project()?.spoolmanRemainingWeight).toBeUndefined()
  data.set(key, JSON.stringify({ ...envelope, slots: {} }))
  expect(project()?.spoolmanRemainingWeight).toBeUndefined()
  data.set(key, JSON.stringify(envelope))
  expect(
    project('00000000-0000-4000-8000-000000000002')?.spoolmanRemainingWeight,
  ).toBeUndefined()
  const other = stock(500)
  other.inventory!.serviceId = '00000000-0000-4000-8000-000000000022'
  expect(
    project(scope.farmId, row, [other])?.spoolmanRemainingWeight,
  ).toBeUndefined()
  expect(
    project(scope.farmId, row, [stock(500)], { wall: 100_000, mono: 90_000 })
      ?.spoolmanRemainingWeight,
  ).toBeUndefined()
  const historicalStock = { ...stock(500), historical: true }
  expect(
    project(scope.farmId, row, [historicalStock])?.spoolmanRemainingWeight,
  ).toBeUndefined()
  const historical = {
    ...row,
    observation: { ...row.observation!, historical: true },
  }
  expect(
    project(scope.farmId, historical)?.spoolmanRemainingWeight,
  ).toBeUndefined()
})
