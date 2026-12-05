import { afterEach, expect, it, vi } from 'vitest'
import type {
  FarmRow,
  FarmSpoolObservation,
} from '../../apps/farm/app/utils/farm-view.ts'
import { loadSlotBindings } from '../../apps/farm/app/utils/slot-bindings-load.ts'
import {
  activeSlotSpools,
  farmSlotLabel,
  farmSlotViews,
  slotBindingKey,
  verifiedSlotBindings,
} from '../../apps/farm/app/utils/slot-spools.ts'
import { liveReplayInfo } from '../../apps/farm/app/utils/replay-live.ts'
import type { SlotAssignment } from '../../apps/farm/app/utils/spool-features-types.ts'
import type { SpoolItem } from '../../apps/farm/app/utils/spool-library-types.ts'

const now = { wall: 50_000, mono: 40_000 }
const row: FarmRow = {
  assignment: {
    assignmentId: 'assignment-fixture',
    agentId: 'connector-fixture',
    printerKey: 'printer-fixture',
    status: 'active',
    connectorStatus: 'approved',
  },
  connection: 'authenticated',
  observation: {
    received: now,
    state: {
      printerKey: 'printer-fixture',
      state: 'idle',
      observedAt: now.wall,
      materials: [{ slot: 'ams:0:0', remainingPercent: 90 }],
    },
    historical: false,
    sourceClockComparable: true,
  },
  localOrigin: null,
}
const stock = (
  agentId: string,
  remainingPercent: number,
): FarmSpoolObservation => ({
  agentId,
  received: now,
  historical: false,
  inventory: {
    observedAt: now.wall,
    stale: false,
    total: 1,
    serviceId: '00000000-0000-4000-8000-000000000011',
    spools: [
      {
        spoolId: 11,
        name: 'PLA',
        material: 'PLA',
        colorHex: 'e04030',
        remainingGrams: 0,
        remainingPercent,
        location: null,
        archived: false,
      },
    ],
  },
})
const input = {
  farmId: 'farm-fixture',
  row,
  now,
  assignments: { 'ams:0:0': 11, 'ams:0:1': 12 },
  inventory: [stock('other-connector', 70), stock('connector-fixture', 0)],
}

it('keeps numeric assignments display-only and preserves the printer level', () => {
  const spools = activeSlotSpools(input)
  expect(spools).toMatchObject([
    { slot: 'ams:0:0', spoolId: 11 },
    { slot: 'ams:0:1', spoolId: 12 },
  ])
  expect(spools).toEqual([
    {
      slot: 'ams:0:0',
      spoolId: 11,
      name: undefined,
      material: undefined,
      colorHex: undefined,
      remainingPercent: undefined,
    },
    {
      slot: 'ams:0:1',
      spoolId: 12,
      name: undefined,
      material: undefined,
      colorHex: undefined,
      remainingPercent: undefined,
    },
  ])
  expect(
    liveReplayInfo(row, { kind: 'loading' }, false, now, spools).materials,
  ).toEqual([{ slot: 'ams:0:0', remainingPercent: 90 }])
})

it('drops the Spoolman level when the mirror is stale or from another Connector', () => {
  expect(
    activeSlotSpools({ ...input, now: { wall: 80_000, mono: 70_000 } })[0]
      ?.remainingPercent,
  ).toBeUndefined()
  expect(
    activeSlotSpools({ ...input, inventory: [stock('other-connector', 70)] })[0]
      ?.remainingPercent,
  ).toBeUndefined()
})

it('keeps replay grams unknown without a service-scoped slot assignment', () => {
  const secondService = stock('connector-fixture', 25)
  if (!secondService.inventory) throw new Error('missing fixture inventory')
  secondService.inventory.serviceId = '00000000-0000-4000-8000-000000000022'
  const secondSpool = secondService.inventory.spools[0]
  if (!secondSpool) throw new Error('missing fixture spool')
  secondSpool.remainingGrams = 500
  const historical = stock('connector-fixture', 0)
  historical.historical = true
  const cases = [
    input,
    { ...input, inventory: [] },
    { ...input, now: { wall: 80_000, mono: 70_000 } },
    { ...input, inventory: [historical] },
    { ...input, inventory: [stock('other-connector', 0)] },
    { ...input, farmId: 'another-farm', inventory: [secondService] },
    { ...input, inventory: [secondService] },
  ]
  for (const candidate of cases) {
    const spools = activeSlotSpools(candidate)
    const info = liveReplayInfo(
      row,
      { kind: 'loading' },
      false,
      candidate.now,
      spools,
    )
    if (candidate.now.mono === 70_000) {
      expect(spools).toEqual([])
      expect(info.stale).toBe(true)
    } else {
      expect(spools).toEqual([
        {
          slot: 'ams:0:0',
          spoolId: 11,
          name: undefined,
          material: undefined,
          colorHex: undefined,
          remainingPercent: undefined,
        },
        {
          slot: 'ams:0:1',
          spoolId: 12,
          name: undefined,
          material: undefined,
          colorHex: undefined,
          remainingPercent: undefined,
        },
      ])
      expect(spools[0]).not.toHaveProperty('remainingGrams')
    }
    expect(info.materials).toEqual([{ slot: 'ams:0:0', remainingPercent: 90 }])
    expect(info.materials[0]).not.toHaveProperty('spoolmanRemainingGrams')
  }
})

const scope = {
  farmId: '00000000-0000-4000-8000-000000000001',
  printerKey: 'printer-fixture',
  assignmentId: '00000000-0000-4000-8000-000000000003',
  agentId: '00000000-0000-4000-8000-000000000004',
}
const service = '00000000-0000-4000-8000-000000000011'
const scopedRow = { ...row, assignment: { ...row.assignment, ...scope } }
const scopedStock = () => stock(scope.agentId, 25)
const storedInput = () => ({
  farmId: scope.farmId,
  row: scopedRow,
  now,
  inventory: [scopedStock()],
})
function stored(envelope: unknown) {
  const data = new Map<string, string>()
  data.set(
    `openfarm.active-spool.${scope.farmId}.${scope.printerKey}`,
    JSON.stringify({ 'ams:0:0': 11 }),
  )
  data.set(
    `openfarm.active-spool.v2.${scope.farmId}.${scope.printerKey}`,
    JSON.stringify(envelope),
  )
  vi.stubGlobal('window', {
    localStorage: { getItem: (key: string) => data.get(key) ?? null },
  })
}
const envelope = {
  version: 2,
  ...scope,
  slots: { 'ams:0:0': { spoolId: 11, serviceId: service } },
}

it('projects only the current confirmed amount, preserving zero and signed data', () => {
  stored(envelope)
  const candidate = storedInput()
  candidate.inventory[0]!.inventory!.spools[0]!.remainingGrams = 500
  expect(activeSlotSpools(candidate)[0]?.remainingGrams).toBe(500)
  candidate.inventory[0]!.inventory!.spools[0]!.remainingGrams = 0
  expect(activeSlotSpools(candidate)[0]?.remainingGrams).toBe(0)
  candidate.inventory[0]!.inventory!.spools[0]!.remainingPercent = 0
  const zero = activeSlotSpools(candidate)
  expect(zero).toEqual([
    {
      slot: 'ams:0:0',
      spoolId: 11,
      name: 'PLA',
      material: 'PLA',
      colorHex: 'e04030',
      remainingPercent: 0,
      remainingGrams: 0,
    },
  ])
  expect(
    liveReplayInfo(scopedRow, { kind: 'loading' }, false, now, zero).materials,
  ).toEqual([
    {
      slot: 'ams:0:0',
      remainingPercent: 90,
      spoolmanRemainingPercent: 0,
      spoolmanRemainingGrams: 0,
      spoolmanColorHex: 'e04030',
    },
  ])
  candidate.inventory[0]!.inventory!.spools[0]!.remainingGrams = -1
  expect(activeSlotSpools(candidate)[0]?.remainingGrams).toBe(-1)
  expect(
    activeSlotSpools({ ...storedInput(), assignments: { 'ams:0:0': 11 } })[0],
  ).not.toHaveProperty('remainingGrams')
})

it('rejects changed farm, assignment, agent or service identity', () => {
  stored(envelope)
  const candidate = storedInput()
  const changedService = scopedStock()
  changedService.inventory!.serviceId = '00000000-0000-4000-8000-000000000022'
  for (const changed of [
    { ...candidate, farmId: '00000000-0000-4000-8000-000000000002' },
    {
      ...candidate,
      row: {
        ...scopedRow,
        assignment: {
          ...scopedRow.assignment,
          assignmentId: '00000000-0000-4000-8000-000000000005',
        },
      },
    },
    {
      ...candidate,
      row: {
        ...scopedRow,
        assignment: {
          ...scopedRow.assignment,
          agentId: '00000000-0000-4000-8000-000000000005',
        },
      },
    },
    { ...candidate, inventory: [changedService] },
  ])
    expect(activeSlotSpools(changed)).toEqual(
      changed.farmId !== scope.farmId ||
        changed.row.assignment.assignmentId !== scope.assignmentId ||
        changed.row.assignment.agentId !== scope.agentId
        ? []
        : [
            {
              slot: 'ams:0:0',
              spoolId: 11,
              name: undefined,
              material: undefined,
              colorHex: undefined,
              remainingPercent: undefined,
            },
          ],
    )
})

it('keeps amounts unknown for unavailable or ambiguous evidence', () => {
  stored(envelope)
  const historical = scopedStock()
  historical.historical = true
  const archived = scopedStock()
  archived.inventory!.spools[0]!.archived = true
  const missing = scopedStock()
  missing.inventory!.spools = []
  const duplicate = scopedStock()
  duplicate.inventory!.spools.push({
    ...duplicate.inventory!.spools[0]!,
    remainingGrams: 999,
  })
  const nullAmount = scopedStock()
  nullAmount.inventory!.spools[0]!.remainingGrams = null
  for (const candidate of [
    { ...storedInput(), inventory: [] },
    { ...storedInput(), now: { wall: 80_000, mono: 70_000 } },
    ...[historical, archived, missing, duplicate, nullAmount].map((item) => ({
      ...storedInput(),
      inventory: [item],
    })),
    { ...storedInput(), inventory: [scopedStock(), scopedStock()] },
  ]) {
    const spools = activeSlotSpools(candidate)
    if (candidate.now.mono === 70_000) {
      expect(spools).toEqual([])
    } else {
      expect(spools).toEqual([
        {
          slot: 'ams:0:0',
          spoolId: 11,
          name: candidate.inventory[0] === nullAmount ? 'PLA' : undefined,
          material: candidate.inventory[0] === nullAmount ? 'PLA' : undefined,
          colorHex:
            candidate.inventory[0] === nullAmount ? 'e04030' : undefined,
          remainingPercent: undefined,
        },
      ])
      expect(spools[0]).not.toHaveProperty('remainingGrams')
    }
    const info = liveReplayInfo(
      scopedRow,
      { kind: 'loading' },
      false,
      candidate.now,
      spools,
    )
    expect(info.materials).toEqual([
      {
        slot: 'ams:0:0',
        remainingPercent: 90,
        ...(candidate.inventory[0] === nullAmount
          ? { spoolmanColorHex: 'e04030' }
          : {}),
      },
    ])
  }
})

it('treats invalid and empty v2 as authoritative and suppresses Moonraker management', () => {
  stored({ ...envelope, version: 3 })
  expect(activeSlotSpools(storedInput())).toEqual([])
  stored({ ...envelope, slots: {} })
  expect(activeSlotSpools(storedInput())).toEqual([])
  stored(envelope)
  const managed = {
    ...scopedRow,
    observation: {
      ...scopedRow.observation!,
      state: {
        ...scopedRow.observation!.state,
        materials: [{ slot: 'external', active: true }],
      },
    },
  }
  expect(activeSlotSpools({ ...storedInput(), row: managed })).toEqual([])
})

const open = (
  spoolId: unknown,
  slotIndex = 0,
  printerId = 'printer-a',
  unassignedAt: number | null = null,
) =>
  ({
    id: 'row',
    spoolId,
    printerId,
    slotKind: 'ams',
    slotIndex,
    assignedAt: 1,
    unassignedAt,
  }) as SlotAssignment
const record = (id: unknown, extra: Record<string, unknown> = {}) =>
  ({
    id,
    archived: false,
    remaining_weight: 250,
    initial_weight: 1000,
    filament: {},
    ...extra,
  }) as unknown as SpoolItem
const weights = { remainingGrams: 250, initialGrams: 1000 }
const bound = (assignments: SlotAssignment[], spools: SpoolItem[]) =>
  Object.fromEntries(
    Array.from(verifiedSlotBindings(assignments, spools), ([id, slots]) => [
      id,
      Object.fromEntries(slots),
    ]),
  )
const unsafe = Number.MAX_SAFE_INTEGER + 1
const rejected: unknown[] = [
  ...['', ' ', ' 5', '5 ', '5\n', '05', '+5', '5.0', '0x10', '1e1', 'NaN'],
  ...['0', '-1', String(unsafe)],
  ...[null, undefined, true, false, [5], 0, -1, 1.5, NaN, Infinity, unsafe],
]
// Every spool that plain Number() coercion of a rejected id could land on.
const coercible = [0, 1, 5, 10, 16, -1, 1.5, unsafe].map((id) => record(id))

it.for(rejected)('binds nothing to the spool id %j', (id) => {
  expect(bound([open(id)], [...coercible, record(id)])).toEqual({})
})

it('accepts safe positive ids as numbers or plain decimal text', () => {
  const largest = Number.MAX_SAFE_INTEGER
  expect(
    bound(
      [open('7', 0), open(8, 1), open(String(largest), 2)],
      [record(7), record('8'), record(largest)],
    ),
  ).toEqual({
    'printer-a': { 'ams:0': weights, 'ams:1': weights, 'ams:2': weights },
  })
})

it('does not let a loosely written record id replace a real spool', () => {
  expect(
    bound([open(16)], [record(16), record('0x10', { remaining_weight: 999 })]),
  ).toEqual({ 'printer-a': { 'ams:0': weights } })
})

it.each([
  ['weights', { remaining_weight: 999 }],
  ['archived state', { archived: true }],
  ['filament', { filament: { weight: 500 } }],
  ['location', { location: 'shelf' }],
])('omits an id claimed by records that differ in %s', (_name, extra) => {
  const [first, other] = [record(5), record(5, extra)]
  for (const spools of [
    [first, other],
    [other, first],
    [first, other, first],
  ])
    expect(bound([open(5, 0), open(6, 1)], [...spools, record(6)])).toEqual({
      'printer-a': { 'ams:1': weights },
    })
})

it('keeps one binding for an identical repeated record and row', () => {
  const reordered = {
    filament: {},
    initial_weight: 1000,
    remaining_weight: 250,
    archived: false,
    id: 5,
  } as unknown as SpoolItem
  expect(bound([open(5), open('5')], [record(5), reordered])).toEqual({
    'printer-a': { 'ams:0': weights },
  })
})

it.each([
  ['a known spool', 6],
  ['a missing spool', 404],
  ['an unreadable id', '0x10'],
])('omits a slot also open against %s', (_name, other) => {
  for (const rows of [
    [open(5), open(other)],
    [open(other), open(5)],
    [open(5), open(other), open(5)],
  ])
    expect(
      bound([...rows, open(7, 1)], [record(5), record(6), record(7)]),
    ).toEqual({ 'printer-a': { 'ams:1': weights } })
})

it.each([
  ['another slot', open(5, 1)],
  ['another printer', open('5', 0, 'printer-b')],
  ['another slot kind', { ...open(5), slotKind: 'toolhead' as const }],
  ['a blank printer', open(5, 0, '')],
])('omits a spool also open in %s', (_name, other) => {
  for (const rows of [
    [open(5), other],
    [other, open(5)],
    [open(5), other, open(5)],
  ])
    expect(bound([...rows, open(7, 2)], [record(5), record(7)])).toEqual({
      'printer-a': { 'ams:2': weights },
    })
})

it.each(['', '   '])('omits the blank printer id %j', (printerId) => {
  expect(bound([open(5, 0, printerId)], [record(5)])).toEqual({})
})

it('ignores closed rows when looking for contradictions', () => {
  expect(
    bound(
      [open(6, 0, 'printer-a', 1), open(5), open(5, 1, 'printer-b', 1)],
      [record(5), record(6)],
    ),
  ).toEqual({ 'printer-a': { 'ams:0': weights } })
})

it('leaves missing and archived spools unbound and keeps null weights', () => {
  expect(
    bound(
      [open(5, 0), open(6, 1), open(7, 2)],
      [
        record(5, { archived: true }),
        record(7, { remaining_weight: undefined, initial_weight: undefined }),
      ],
    ),
  ).toEqual({
    'printer-a': { 'ams:2': { remainingGrams: null, initialGrams: null } },
  })
})

it('shows the printer percentage for a slot whose binding is omitted', () => {
  const slots = verifiedSlotBindings(
    [open(5), open(6)],
    [record(5), record(6)],
  ).get('printer-a')
  const [view] = farmSlotViews(row.observation?.state.materials, {
    'ams:0:0': slots?.get('ams:0'),
  })!
  expect(view?.level).toEqual({
    kind: 'known',
    fraction: 0.9,
    source: 'printer',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('requests only readable spool ids, once each, and tolerates a 404', async () => {
  const api = '/api/farms/farm-fixture/spool-library'
  const assignments = [
    ...rejected.map((id, index) => open(id, index, 'printer-rejected')),
    open('5', 0),
    open(5, 0),
    open(6, 1),
    open('7', 2),
    open(8, 3, 'printer-a', 1),
  ]
  const urls: string[] = []
  vi.stubGlobal('$fetch', async (url: string) => {
    urls.push(url)
    if (url === `${api}/slots`) return { assignments }
    const id = Number(url.slice(`${api}/spools/`.length))
    if (id === 6)
      throw Object.assign(new Error('Request failed'), { statusCode: 404 })
    return { item: record(id) }
  })
  const index = await loadSlotBindings(
    'farm-fixture',
    new AbortController().signal,
  )
  expect(urls).toEqual([
    `${api}/slots`,
    `${api}/spools/5`,
    `${api}/spools/6`,
    `${api}/spools/7`,
  ])
  expect([...index.keys()]).toEqual(['printer-a'])
  expect(Object.fromEntries(index.get('printer-a')!)).toEqual({
    'ams:0': weights,
    'ams:2': weights,
  })
})

it('labels MMU gates from zero and gives them no Spoolman binding', () => {
  expect(farmSlotLabel('mmu:0')).toBe('MMU, canal 0')
  expect(farmSlotLabel('mmu:16')).toBe('MMU, canal 16')
  // Outside the bounded shape the raw slot is shown, never a guessed gate.
  expect(farmSlotLabel('mmu:1000')).toBe('mmu:1000')
  expect(farmSlotLabel('mmu:-1')).toBe('mmu:-1')
  // Existing labels are unchanged.
  expect(farmSlotLabel('ams:0:0')).toBe('AMS 1, bandeja 1')
  expect(farmSlotLabel('0:1')).toBe('ACE 2')
  expect(farmSlotLabel('external')).toBe('Bobina externa')
  // Unsupported: no binding key a verified assignment could match.
  expect(slotBindingKey('mmu:0')).toBe('printer:-1')
  expect(slotBindingKey('mmu:3')).toBe('printer:-1')
  const bindings = verifiedSlotBindings(
    [open(5), open(6)],
    [record(5), record(6)],
  ).get('printer-a')
  const views = farmSlotViews(
    [{ slot: 'mmu:3', materialType: 'PLA', colorHex: '112233FF' }],
    { 'mmu:3': bindings?.get(slotBindingKey('mmu:3')) },
  )!
  expect(views).toHaveLength(1)
  expect(views[0]).toMatchObject({
    key: 'mmu:3',
    label: 'MMU, canal 3',
    material: 'PLA',
    color: '#112233',
    spoolmanRemainingWeight: null,
    spoolmanInitialWeight: null,
    active: false,
  })
})
