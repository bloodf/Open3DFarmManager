// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests for the GPL-3.0-only port in packages/connector/src/moonraker/mmu-gates.ts
// (bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/moonraker.py).
// Every "mmu" object below is made up from the field names the pinned source
// reads. None is a capture from Happy Hare or from any printer; no network,
// simulator or hardware is used.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import {
  MMU_KEYS,
  MMU_MATERIALS_MAX,
  MMU_STATUS_FIELDS,
  mmuMaterials,
  mmuPresent,
  moonrakerFrameMaterials,
} from '../../packages/connector/src/moonraker/mmu-gates.ts'

const four = {
  num_gates: 4,
  gate_status: [1, 0, 2, 1],
  gate_material: ['PLA', 'PETG', '  ', ' ABS '],
  gate_color: ['ff8800', '00FF00', '0000FF', 'red'],
  gate_spool_id: [11, 12, -1, 14],
  gate_filament_name: ['Orange', 'Green', '', 'Red'],
}

function validFrame(materials: unknown) {
  return PrinterState.safeParse({
    printerKey: 'mmu-fixture',
    state: 'idle',
    observedAt: 1,
    progress: 0,
    materials,
  }).success
}

describe('mmu_present port', () => {
  test('needs gates, or enabled without a count', () => {
    expect(mmuPresent(undefined)).toBe(false)
    expect(mmuPresent({})).toBe(false)
    expect(mmuPresent([])).toBe(false)
    expect(mmuPresent({ num_gates: 0, gate_status: [1] })).toBe(false)
    expect(mmuPresent({ num_gates: 'x', enabled: true })).toBe(false)
    expect(mmuPresent({ num_gates: 2 })).toBe(true)
    expect(mmuPresent({ enabled: true })).toBe(true)
    expect(mmuPresent({ enabled: false })).toBe(false)
    expect(mmuPresent({ gate_material: [] })).toBe(false)
    expect(mmuPresent({ gate_material: ['PLA'] })).toBe(true)
  })

  test('subscribes only the source fields plus enabled', () => {
    expect([...MMU_STATUS_FIELDS]).toEqual(['enabled', ...MMU_KEYS])
    expect(MMU_STATUS_FIELDS).not.toContain('gate')
  })
})

describe('mmu_units port to generic materials', () => {
  test('global zero-based gates, empty gates, hex and named colours', () => {
    const materials = mmuMaterials(four)
    expect(materials).toEqual([
      { slot: 'mmu:0', materialType: 'PLA', colorHex: 'FF8800FF' },
      // Status 0 is empty even though a material is named.
      { slot: 'mmu:1' },
      // Blank material: nothing to report.
      { slot: 'mmu:2' },
      // A named colour is omitted, never guessed.
      { slot: 'mmu:3', materialType: 'ABS' },
    ])
    // No spool identity, level, RFID, label or active gate is inferred.
    for (const gate of materials!) {
      expect(gate).not.toHaveProperty('active')
      expect(gate).not.toHaveProperty('remainingPercent')
      expect(gate).not.toHaveProperty('rfid')
    }
    expect(validFrame(materials)).toBe(true)
  })

  test('gates beyond four keep one global index, no unit grouping', () => {
    const materials = mmuMaterials({
      num_gates: 6,
      gate_material: ['PLA', 'PLA', 'PLA', 'PLA', 'TPU', 'PLA'],
      gate_color: ['#a1b2c3', '', null, 'a1b2c3d4', '#A1B2C3', 'zzzzzz'],
    })
    expect(materials?.map((gate) => gate.slot)).toEqual([
      'mmu:0',
      'mmu:1',
      'mmu:2',
      'mmu:3',
      'mmu:4',
      'mmu:5',
    ])
    expect(materials?.map((gate) => gate.colorHex)).toEqual([
      'A1B2C3FF',
      undefined,
      undefined,
      'A1B2C3D4',
      'A1B2C3FF',
      undefined,
    ])
    expect(materials?.[4]).toEqual({
      slot: 'mmu:4',
      materialType: 'TPU',
      colorHex: 'A1B2C3FF',
    })
  })

  test('derives a missing count from the lists, as the source does', () => {
    expect(mmuMaterials({ enabled: true, gate_material: ['PLA', ''] })).toEqual(
      [{ slot: 'mmu:0', materialType: 'PLA' }, { slot: 'mmu:1' }],
    )
    // Enabled but no count and no lists: no gate to report.
    expect(mmuMaterials({ enabled: true })).toBeUndefined()
    // A count with no lists: each gate is known to exist, nothing else.
    expect(mmuMaterials({ num_gates: 2 })).toEqual([
      { slot: 'mmu:0' },
      { slot: 'mmu:1' },
    ])
  })

  test('fails closed on malformed or ambiguous shapes', () => {
    expect(mmuMaterials({ num_gates: 3, gate_material: ['PLA'] })).toBe(
      undefined,
    )
    expect(
      mmuMaterials({ gate_material: ['PLA', 'PLA'], gate_status: [1] }),
    ).toBeUndefined()
    expect(mmuMaterials({ num_gates: 1, gate_material: 'PLA' })).toBeUndefined()
    expect(mmuMaterials({ num_gates: 1.5 })).toBeUndefined()
    // Control characters or over-long text never reach the wire.
    expect(
      mmuMaterials({
        num_gates: 2,
        gate_material: ['PL\u0001A', 'x'.repeat(65)],
      }),
    ).toEqual([{ slot: 'mmu:0' }, { slot: 'mmu:1' }])
    // Non-text material is not stringified.
    expect(mmuMaterials({ num_gates: 1, gate_material: [7] })).toEqual([
      { slot: 'mmu:0' },
    ])
  })

  test('a count above the materials contract publishes nothing, not a truncation', () => {
    expect(MMU_MATERIALS_MAX).toBe(17)
    const at = mmuMaterials({ num_gates: 17 })
    expect(at).toHaveLength(17)
    expect(validFrame(at)).toBe(true)
    expect(mmuMaterials({ num_gates: 18 })).toBeUndefined()
    expect(
      mmuMaterials({ gate_material: Array.from({ length: 18 }, () => 'PLA') }),
    ).toBeUndefined()
    expect(mmuMaterials({ num_gates: 64 })).toBeUndefined()
  })

  test('U1 toolheads win and are never combined with gates', () => {
    const toolheads = [{ slot: 'T0' }, { slot: 'T1' }]
    expect(moonrakerFrameMaterials(toolheads, four)).toBe(toolheads)
    expect(moonrakerFrameMaterials(undefined, four)).toHaveLength(4)
    expect(moonrakerFrameMaterials(undefined, undefined)).toBeUndefined()
  })
})

// In-process transport stand-in: no socket, simulator or printer.
const transport = vi.hoisted(() => ({
  onStatus: undefined as undefined | ((params: unknown) => void),
  snapshot: undefined as unknown,
  opened: [] as Record<string, unknown>[],
  listed: [] as string[] | Error,
  listCalls: 0,
}))
vi.mock(
  '../../packages/connector/src/moonraker/client.ts',
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import('../../packages/connector/src/moonraker/client.ts')
      >()
    return {
      ...real,
      readMoonrakerReady: async () => {},
      readMoonrakerObjects: async () => {
        transport.listCalls++
        if (transport.listed instanceof Error) throw transport.listed
        return transport.listed
      },
      openMoonrakerClient: (input: {
        signal: AbortSignal
        onStatus: (p: unknown) => void
      }) => {
        transport.onStatus = input.onStatus
        transport.opened.push({ ...input })
        let close = () => {}
        const closed = new Promise<'closed'>((resolve) => {
          close = () => resolve('closed')
          input.signal.addEventListener('abort', close)
        })
        return { snapshot: Promise.resolve(transport.snapshot), closed, close }
      },
    }
  },
)

const limits = {
  maxMessageBytes: 8192,
  connectTimeoutMs: 1000,
  requestTimeoutMs: 1000,
  staleAfterMs: 10_000,
  reconnectMinMs: 10_000,
  reconnectMaxMs: 10_000,
}

async function run(
  options: { model?: string; mmuGates?: boolean },
  check: (events: any[]) => Promise<void>,
) {
  const { createMoonrakerSubscription } =
    await import('../../packages/connector/src/moonraker/subscription.ts')
  const events: any[] = []
  const controller = new AbortController()
  const subscription = createMoonrakerSubscription({
    assignment: {
      printerKey: 'mmu-fixture',
      origin: 'http://mmu.invalid',
      ...(options.model ? { model: options.model } : {}),
    },
    allowedOrigins: ['http://mmu.invalid'],
    limits,
    discoverObjects: true,
    ...(options.mmuGates ? { mmuGates: true } : {}),
    signal: controller.signal,
    onEvent(event) {
      events.push(event)
    },
  })
  try {
    await vi.waitFor(() =>
      expect(events.some((e) => e.kind === 'snapshot')).toBe(true),
    )
    await check(events)
  } finally {
    controller.abort()
    await subscription.done
  }
}

const base = {
  webhooks: { state: 'ready' },
  print_stats: { state: 'standby', filename: '' },
  virtual_sdcard: { progress: 0 },
}

describe('Moonraker subscription emits MMU gates', () => {
  afterEach(() => {
    transport.opened = []
    transport.listCalls = 0
    transport.listed = []
  })

  test('subscribes mmu read-only when listed and publishes gates', async () => {
    transport.listed = ['toolhead', 'extruder', 'mmu']
    transport.snapshot = { eventtime: 10, status: { ...base, mmu: four } }
    await run({ mmuGates: true }, async (events) => {
      expect(transport.opened[0]).toMatchObject({
        discoverObjects: true,
        extraObjects: { mmu: [...MMU_STATUS_FIELDS] },
      })
      const first = events.find((e) => e.kind === 'snapshot')
      expect(first.printer.materials).toEqual(mmuMaterials(four))
      // A gate change arrives as a delta that also carries a selected field.
      transport.onStatus!([
        {
          print_stats: { state: 'printing' },
          mmu: { gate_status: [1, 1, 2, 1] },
        },
        11,
      ])
      await vi.waitFor(() =>
        expect(events.filter((e) => e.kind === 'snapshot')).toHaveLength(2),
      )
      const second = events.filter((e) => e.kind === 'snapshot')[1]
      expect(second.printer.materials[1]).toEqual({
        slot: 'mmu:1',
        materialType: 'PETG',
        colorHex: '00FF00FF',
      })
      // Malformed gate lists drop the MMU materials but keep the frame.
      transport.onStatus!([
        {
          print_stats: { state: 'paused' },
          mmu: { gate_material: ['PLA'] },
        },
        12,
      ])
      await vi.waitFor(() =>
        expect(events.filter((e) => e.kind === 'snapshot')).toHaveLength(3),
      )
      const third = events.filter((e) => e.kind === 'snapshot')[2]
      expect(third.printer.state).toBe('paused')
      expect(third.printer).not.toHaveProperty('materials')
    })
  })

  test('does not subscribe mmu when the object list lacks it', async () => {
    transport.listed = ['toolhead', 'extruder']
    transport.snapshot = { eventtime: 10, status: { ...base, mmu: four } }
    await run({ mmuGates: true }, async (events) => {
      expect(transport.opened[0]).not.toHaveProperty('extraObjects')
      expect(
        events.find((e) => e.kind === 'snapshot').printer,
      ).not.toHaveProperty('materials')
    })
  })

  test('a failed object list leaves gates unknown and telemetry flowing', async () => {
    transport.listed = new Error('list failed')
    transport.snapshot = { eventtime: 10, status: { ...base, mmu: four } }
    await run({ mmuGates: true }, async (events) => {
      expect(transport.opened[0]).not.toHaveProperty('extraObjects')
      const first = events.find((e) => e.kind === 'snapshot')
      expect(first.printer.state).toBe('idle')
      expect(first.printer).not.toHaveProperty('materials')
    })
  })

  test('stays off unless requested', async () => {
    transport.listed = ['mmu']
    transport.snapshot = { eventtime: 10, status: { ...base, mmu: four } }
    await run({}, async (events) => {
      expect(transport.listCalls).toBe(0)
      expect(transport.opened[0]).not.toHaveProperty('extraObjects')
      expect(
        events.find((e) => e.kind === 'snapshot').printer,
      ).not.toHaveProperty('materials')
    })
  })

  test('a declared U1 keeps its toolheads and never subscribes mmu', async () => {
    transport.listed = ['toolhead', 'extruder', 'extruder1', 'mmu']
    transport.snapshot = {
      eventtime: 10,
      status: {
        ...base,
        toolhead: { extruder: 'extruder' },
        extruder: { temperature: 25, target: 0 },
        mmu: four,
      },
    }
    await run({ model: 'Snapmaker U1', mmuGates: true }, async (events) => {
      expect(transport.opened[0]?.extraObjects).not.toHaveProperty('mmu')
      const first = events.find((e) => e.kind === 'snapshot')
      expect(first.printer.materials.map((m: any) => m.slot)).toEqual([
        'T0',
        'T1',
        'T2',
        'T3',
      ])
    })
  })
})
