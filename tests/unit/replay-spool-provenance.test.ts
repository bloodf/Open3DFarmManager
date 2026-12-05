// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeSlotSpools } from '../../apps/farm/app/utils/slot-spools.ts'
import { liveReplayIndex } from '../../apps/farm/app/utils/replay-live.ts'
import {
  chosenReplaySlot,
  suggestMapping,
  buildArgs,
  type ReplaySource,
  type ReplayPrinter,
} from '../../apps/farm/app/utils/replay-view.ts'
import { filamentAmountView } from '../../apps/farm/app/utils/filament-amount-view.ts'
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
      materials: [
        { slot: '0', materialType: 'PLA', colorHex: 'FF0000FF' },
        { slot: '1', materialType: 'PLA', colorHex: '00FF00FF' },
      ],
    },
  },
}
const stock = (amount: number | null): FarmSpoolObservation => ({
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
        remainingPercent: 25,
      },
    ],
  },
})
const envelope = {
  version: 2,
  ...scope,
  slots: { '1': { spoolId: 11, serviceId: service } },
}
const key = `openfarm.active-spool.v2.${scope.farmId}.${scope.printerKey}`
const legacy = `openfarm.active-spool.${scope.farmId}.${scope.printerKey}`
const data = new Map<string, string>()
beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => data.get(key) ?? null },
  })
  data.set(key, JSON.stringify(envelope))
})
afterEach(() => {
  data.clear()
  vi.unstubAllGlobals()
})

const source: ReplaySource = {
  sha256: 'a'.repeat(64),
  name: 'fixture.3mf',
  kind: '3mf',
  plateCount: 1,
  metadata: { tools: [{ filamentType: 'PLA', filamentColour: '#0000ff' }] },
  storageLocation: 'server',
  agentId: null,
}

function project({
  currentRow = row,
  inventory = [stock(500)],
  farmId = scope.farmId,
  assignments,
}: {
  currentRow?: FarmRow
  inventory?: FarmSpoolObservation[]
  farmId?: string
  assignments?: Record<string, number>
} = {}) {
  const active = activeSlotSpools({
    farmId,
    row: currentRow,
    inventory,
    now,
    ...(assignments === undefined ? {} : { assignments }),
  })
  const info = liveReplayIndex(
    [currentRow],
    { kind: 'loading' },
    false,
    now,
    () => active,
  ).get(currentRow.assignment.printerKey)!
  const printer: ReplayPrinter = {
    key: currentRow.assignment.printerKey,
    label: 'Printer',
    agentId: currentRow.assignment.agentId,
    model: 'X',
    nozzleDiameters: [],
    ...info,
    backend: 'bambu',
  }
  const mapping = suggestMapping(source, printer)
  return {
    active,
    materials: printer.materials,
    selected: chosenReplaySlot(printer, [1], 0),
    mapping,
    args: buildArgs({ printer, source, mapping, plate: 1, bedClear: true }),
  }
}

function expectUntrusted(result: ReturnType<typeof project>) {
  expect(result.materials).toEqual([
    { slot: '0', materialType: 'PLA', colorHex: 'FF0000FF' },
    { slot: '1', materialType: 'PLA', colorHex: '00FF00FF' },
  ])
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: null,
    text: 'Quantidade desconhecida',
  })
  expect(result.mapping).toEqual([0])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [0],
  })
}

it('uses one exact confirmed identity for inventory color, percentage and grams', () => {
  const result = project()
  expect(result.materials[1]).toEqual({
    slot: '1',
    materialType: 'PLA',
    colorHex: '00FF00FF',
    spoolmanColorHex: '0000ff',
    spoolmanRemainingPercent: 25,
    spoolmanRemainingGrams: 500,
  })
  expect(result.selected?.spoolmanInitialWeight).toBeUndefined()
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: 0.25,
    text: '500 g restantes; 25%, informado pelo Spoolman',
  })
  expect(result.mapping).toEqual([1])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [1],
  })
})

it.each([
  'wrong-service',
  'archived',
  'duplicate',
  'legacy',
  'override',
  'historical-inventory',
  'stale-inventory',
  'missing-service',
  'wrong-agent',
  'multiple-inventories',
  'missing-spool',
  'invalid-storage',
])('rejects inventory provenance: %s', (scenario) => {
  const item = stock(500)
  const inventory = item.inventory!
  let items = [item]
  let assignments: Record<string, number> | undefined
  if (scenario === 'wrong-service')
    inventory.serviceId = '00000000-0000-4000-8000-000000000022'
  if (scenario === 'archived') inventory.spools[0]!.archived = true
  if (scenario === 'duplicate')
    inventory.spools.unshift({
      ...inventory.spools[0]!,
      colorHex: '00ff00',
      remainingPercent: 90,
    })
  if (scenario === 'legacy') {
    data.delete(key)
    data.set(legacy, JSON.stringify({ '1': 11 }))
  }
  if (scenario === 'override') assignments = { '1': 11 }
  if (scenario === 'historical-inventory') item.historical = true
  if (scenario === 'stale-inventory')
    item.received = { wall: 20_000, mono: 10_000 }
  if (scenario === 'missing-service') delete inventory.serviceId
  if (scenario === 'wrong-agent')
    item.agentId = '00000000-0000-4000-8000-000000000099'
  if (scenario === 'multiple-inventories') items = [item, stock(500)]
  if (scenario === 'missing-spool') inventory.spools = []
  if (scenario === 'invalid-storage') data.set(key, 'invalid')
  expectUntrusted(
    project({
      inventory: items,
      ...(assignments === undefined ? {} : { assignments }),
    }),
  )
})

it.each(['farmId', 'printerKey', 'assignmentId', 'agentId'] as const)(
  'rejects a confirmation with the wrong %s',
  (field) => {
    data.set(
      key,
      JSON.stringify({
        ...envelope,
        [field]: '00000000-0000-4000-8000-000000000099',
      }),
    )
    expectUntrusted(project())
  },
)

it.each(['source-stale', 'receipt-stale', 'historical', 'closed'] as const)(
  'rejects a %s printer with a fresh inventory',
  (scenario) => {
    const currentRow = structuredClone(row)
    if (scenario === 'source-stale')
      currentRow.observation!.state.observedAt = 10_000
    if (scenario === 'receipt-stale')
      currentRow.observation!.received = { wall: 20_000, mono: 10_000 }
    if (scenario === 'historical') currentRow.observation!.historical = true
    if (scenario === 'closed') currentRow.connection = 'closed'
    const result = project({ currentRow })
    expect(result.active).toEqual([])
    expectUntrusted(result)
  },
)

it('keeps null grams unknown even with inventory percentage', () => {
  const result = project({ inventory: [stock(null)] })
  expect(result.materials[1]).toEqual({
    slot: '1',
    materialType: 'PLA',
    colorHex: '00FF00FF',
    spoolmanColorHex: '0000ff',
  })
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: null,
    text: 'Quantidade desconhecida',
  })
  expect(result.mapping).toEqual([1])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [1],
  })
})

it('preserves independently reported printer color and percentage', () => {
  data.delete(key)
  data.set(legacy, JSON.stringify({ '1': 11 }))
  const currentRow = structuredClone(row)
  currentRow.observation!.state.materials![1]!.remainingPercent = 60
  const result = project({ currentRow })
  expect(result.materials[1]).toEqual({
    slot: '1',
    materialType: 'PLA',
    colorHex: '00FF00FF',
    remainingPercent: 60,
  })
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: 0.6,
    text: '60%, informado pela impressora',
  })
  expect(result.mapping).toEqual([0])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [0],
  })
})

it('preserves confirmed zero grams and its mapping', () => {
  const result = project({ inventory: [stock(0)] })
  expect(result.selected?.spoolmanRemainingWeight).toBe(0)
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: 0.25,
    text: '0 g restantes; 25%, informado pelo Spoolman',
  })
  expect(result.mapping).toEqual([1])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [1],
  })
})

it('keeps zero grams known without any percentage or initial weight', () => {
  const item = stock(0)
  delete item.inventory!.spools[0]!.remainingPercent
  const result = project({ inventory: [item] })
  expect(result.materials[1]).toEqual({
    slot: '1',
    materialType: 'PLA',
    colorHex: '00FF00FF',
    spoolmanColorHex: '0000ff',
    spoolmanRemainingGrams: 0,
  })
  expect(filamentAmountView(result.selected)).toEqual({
    fraction: null,
    text: '0 g restantes',
  })
  expect(result.mapping).toEqual([1])
  expect(result.args).toEqual({
    sha256: 'a'.repeat(64),
    plate: 1,
    ams_mapping: [1],
  })
})
