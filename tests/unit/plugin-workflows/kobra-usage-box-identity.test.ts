// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { afterEach, expect, test, vi } from 'vitest'
import { createKobraXFacts } from '../../../packages/connector/src/kobra-x/facts.ts'
import {
  createKobraXUsage,
  type KobraXJobUsage,
} from '../../../packages/connector/src/kobra-x/usage.ts'
import {
  bookKobraXUsage,
  createKobraXBookingLedger,
} from '../../../packages/connector/src/kobra-x/booking.ts'
import { parseKobraXReport } from '../../../packages/connector/src/kobra-x/requests.ts'
import { parseSpoolmanSpoolInventory } from '../../../packages/connector/src/spoolman/read.ts'

const report = (
  type: string,
  state: string,
  data: Record<string, unknown>,
  action = 'start',
) => {
  const value = parseKobraXReport(type, { action, state, data, code: 200 })
  if (!value) throw new Error('Invalid fixture')
  return value
}
const box = (id: number, percent: number, material = 'PLA') => ({
  id,
  slots: [
    { index: 0, consumables_percent: percent, weight: 1000, type: material },
  ],
})
function harness(settleMs = 0) {
  const facts = createKobraXFacts()
  const emitted: KobraXJobUsage[] = []
  const usage = createKobraXUsage({
    facts,
    settleMs,
    now: () => 123,
    onUsage: (value) => emitted.push(value),
  })
  const observe = (boxes: unknown[]) =>
    facts.report(
      report('multiColorBox', '', { multi_color_box: boxes }, 'getInfo'),
    )
  const start = (filename = 'part.gcode') =>
    facts.report(report('print', 'printing', { filename }))
  const finish = () => {
    const end = report('print', 'finished', {}, 'finish')
    facts.report(end)
    usage.report(end)
  }
  return { facts, emitted, usage, observe, start, finish }
}
afterEach(() => vi.useRealTimers())

test('source ACE identity keeps equal local slots distinct when boxes reorder', () => {
  // ace.aggregate_slots: (box_id=0,index=0)->global 0; (box_id=1,index=0)->global 4.
  const h = harness()
  h.observe([box(0, 80), box(1, 60, 'PETG')])
  h.start()
  h.observe([box(1, 55, 'PETG'), box(0, 70)])
  h.finish()
  expect(h.emitted).toEqual([
    {
      jobKey: 'part.gcode:123',
      filename: 'part.gcode',
      outcome: 'completed',
      endedAt: 123,
      slots: [
        { boxId: 0, slot: 0, grams: 100, materialType: 'PLA' },
        { boxId: 1, slot: 0, grams: 50, materialType: 'PETG' },
      ],
    },
  ])
  h.finish()
  expect(h.emitted).toHaveLength(1)
  h.usage.close()
})

test('late final observations retain the start baseline and legacy single-box output', () => {
  vi.useFakeTimers()
  const h = harness(100)
  h.observe([box(0, 80)])
  h.start()
  h.observe([box(0, 75)])
  h.finish()
  h.observe([box(0, 70)])
  vi.advanceTimersByTime(100)
  expect(h.emitted[0]).toEqual({
    jobKey: 'part.gcode:123',
    filename: 'part.gcode',
    outcome: 'completed',
    endedAt: 123,
    slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
  })
  h.usage.close()
})

const snapshot = {
  kind: 'observed' as const,
  ageMs: 0,
  inventory: parseSpoolmanSpoolInventory(
    [
      {
        offset: 0,
        observedAt: 123,
        wire: JSON.stringify([
          {
            id: 11,
            remaining_weight: 900,
            archived: false,
            filament: { id: 1 },
          },
          {
            id: 12,
            remaining_weight: 900,
            archived: false,
            filament: { id: 2 },
          },
        ]),
      },
    ],
    {
      farmId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      limit: 200,
    },
  ),
}
const job = (slots: KobraXJobUsage['slots']): KobraXJobUsage => ({
  jobKey: 'part:123',
  outcome: 'completed',
  endedAt: 123,
  slots,
})

test('explicit box mappings book distinct spools and numeric mappings refuse ambiguous box identity', async () => {
  const ledger = createKobraXBookingLedger()
  const writes: unknown[] = []
  const use = async (spoolId: number, grams: number) => {
    writes.push({ spoolId, grams })
    return true
  }
  const usage = job([
    { boxId: 0, slot: 0, grams: 100 },
    { boxId: 1, slot: 0, grams: 50 },
  ])
  const result = await bookKobraXUsage({
    usage,
    slotSpools: { '0:0': 11, '1:0': 12 },
    snapshot,
    ledger,
    use,
  })
  expect(result).toEqual([
    { boxId: 0, slot: 0, spoolId: 11, grams: 100, kind: 'booked' },
    { boxId: 1, slot: 0, spoolId: 12, grams: 50, kind: 'booked' },
  ])
  expect(writes).toEqual([
    { spoolId: 11, grams: 100 },
    { spoolId: 12, grams: 50 },
  ])
  expect(
    await bookKobraXUsage({
      usage,
      slotSpools: { 0: 11 },
      snapshot,
      ledger: createKobraXBookingLedger(),
      use,
    }),
  ).toEqual([
    { boxId: 0, slot: 0, kind: 'skipped', reason: 'unresolved-identity' },
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'unresolved-identity' },
  ])
  expect(
    await bookKobraXUsage({
      usage,
      slotSpools: { '0:0': 11, '1:0': 12 },
      snapshot,
      ledger,
      use,
    }),
  ).toEqual([
    { boxId: 0, slot: 0, kind: 'skipped', reason: 'already-booked' },
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'already-booked' },
  ])
})

test('missing readings never invent usage and duplicate identities are unresolved', () => {
  const h = harness()
  h.observe([box(0, 80), box(1, 60)])
  h.start()
  h.observe([
    box(0, 70),
    box(0, 40),
    { id: 1, slots: [{ index: 0, weight: 1000 }] },
  ])
  h.finish()
  expect(h.emitted[0]).toEqual({
    jobKey: 'part.gcode:123',
    filename: 'part.gcode',
    outcome: 'completed',
    endedAt: 123,
    slots: [],
  })
  h.usage.close()
  const healthy = harness()
  healthy.observe([box(1, 60)])
  healthy.start()
  healthy.observe([box(1, 55)])
  healthy.finish()
  expect(healthy.emitted[0]?.slots).toEqual([
    { boxId: 1, slot: 0, grams: 50, materialType: 'PLA' },
  ])
  healthy.usage.close()
})

test('a new start seals the preceding final observation and close cancels pending jobs', () => {
  vi.useFakeTimers()
  const h = harness(100)
  h.observe([box(0, 80)])
  h.start()
  h.observe([box(0, 70)])
  h.finish()
  h.start('next.gcode')
  h.observe([box(0, 60)])
  h.finish()
  vi.advanceTimersByTime(100)
  expect(
    h.emitted.map((value) => ({ jobKey: value.jobKey, slots: value.slots })),
  ).toEqual([
    {
      jobKey: 'part.gcode:123',
      slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
    },
    {
      jobKey: 'next.gcode:123',
      slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
    },
  ])
  h.usage.close()
  const closed = harness(100)
  closed.observe([box(0, 80)])
  closed.start()
  closed.observe([box(0, 70)])
  closed.finish()
  closed.usage.close()
  vi.advanceTimersByTime(100)
  expect(closed.emitted).toEqual([])
})

test('legacy and explicit first-box identities deduplicate and uncertain writes never retry', async () => {
  const ledger = createKobraXBookingLedger()
  const writes: number[] = []
  const use = async (id: number) => {
    writes.push(id)
    return false
  }
  expect(
    await bookKobraXUsage({
      usage: job([{ slot: 0, grams: 10 }]),
      slotSpools: { 0: 11 },
      snapshot,
      ledger,
      use,
    }),
  ).toEqual([{ slot: 0, spoolId: 11, kind: 'failed' }])
  expect(
    await bookKobraXUsage({
      usage: job([{ boxId: 0, slot: 0, grams: 10 }]),
      slotSpools: { '0:0': 11 },
      snapshot,
      ledger,
      use,
    }),
  ).toEqual([{ boxId: 0, slot: 0, kind: 'skipped', reason: 'already-booked' }])
  expect(writes).toEqual([11])
})

test('job keys remain stable across late filenames and distinct for equal-clock repeats', () => {
  const h = harness()
  h.observe([box(0, 80)])
  h.start()
  h.facts.report(report('print', 'printing', { filename: 'late-name.gcode' }))
  h.observe([box(0, 70)])
  h.finish()
  h.start()
  h.observe([box(0, 60)])
  h.finish()
  expect(
    h.emitted.map((value) => ({
      jobKey: value.jobKey,
      filename: value.filename,
      grams: value.slots[0]?.grams,
    })),
  ).toEqual([
    { jobKey: 'part.gcode:123', filename: 'part.gcode', grams: 100 },
    { jobKey: 'part.gcode:123:1', filename: 'part.gcode', grams: 100 },
  ])
  h.usage.close()
})

test('a running job without a start observation cannot invent a baseline', () => {
  const facts = createKobraXFacts()
  facts.report(report('print', 'printing', { filename: 'running.gcode' }))
  const emitted: KobraXJobUsage[] = []
  const usage = createKobraXUsage({
    facts,
    settleMs: 0,
    onUsage: (value) => emitted.push(value),
  })
  facts.report(report('multiColorBox', '', { multi_color_box: [box(0, 70)] }))
  usage.report(report('print', 'finished', {}, 'finish'))
  expect(emitted).toEqual([])
  usage.close()
  const h = harness()
  h.observe([box(0, 80)])
  h.start()
  h.observe([box(0, 70)])
  const cancelled = report('print', 'stoped', {}, 'stop')
  h.facts.report(cancelled)
  h.usage.report(cancelled)
  expect(h.emitted[0]).toEqual({
    jobKey: 'part.gcode:123',
    filename: 'part.gcode',
    outcome: 'cancelled',
    endedAt: 123,
    slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
  })
  h.usage.close()
})

test('concurrent duplicate bookings and thrown writes reserve one uncertain attempt', async () => {
  const ledger = createKobraXBookingLedger()
  const writes: number[] = []
  let release: (() => void) | undefined
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const input = {
    usage: job([{ boxId: 1, slot: 0, grams: 50 }]),
    slotSpools: { '1:0': 12 },
    snapshot,
    ledger,
    use: async (id: number) => {
      writes.push(id)
      await waiting
      throw new Error('uncertain')
    },
  }
  const first = bookKobraXUsage(input)
  expect(await bookKobraXUsage(input)).toEqual([
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'already-booked' },
  ])
  release?.()
  expect(await first).toEqual([
    { boxId: 1, slot: 0, spoolId: 12, kind: 'failed' },
  ])
  expect(await bookKobraXUsage(input)).toEqual([
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'already-booked' },
  ])
  expect(writes).toEqual([12])
})

test('malformed booking inputs refuse before any write while legacy booking still works', async () => {
  const writes: number[] = []
  const input = {
    slotSpools: { 0: 11, '1:0': 12 },
    snapshot,
    ledger: createKobraXBookingLedger(),
    use: async (id: number) => {
      writes.push(id)
      return true
    },
  }
  expect(
    await bookKobraXUsage({
      ...input,
      usage: job([
        { boxId: 1, slot: 0, grams: Number.NaN },
        { boxId: 1, slot: 4, grams: 1 },
        { boxId: 1, slot: 0, grams: -1 },
      ]),
    }),
  ).toEqual([
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'invalid-usage' },
    { boxId: 1, slot: 4, kind: 'skipped', reason: 'unresolved-identity' },
    { boxId: 1, slot: 0, kind: 'skipped', reason: 'invalid-usage' },
  ])
  expect(
    await bookKobraXUsage({ ...input, usage: job([{ slot: 0, grams: 10 }]) }),
  ).toEqual([{ slot: 0, spoolId: 11, grams: 10, kind: 'booked' }])
  expect(writes).toEqual([11])
})

test('facts never turn ambiguous missing box or partial slot identities into usage', () => {
  const h = harness()
  h.observe([box(0, 80), box(1, 60)])
  h.start()
  h.observe([
    { slots: [{ index: 0, consumables_percent: 40, weight: 1000 }] },
    box(1, 50),
  ])
  h.finish()
  expect(h.emitted[0]?.slots).toEqual([
    { boxId: 1, slot: 0, grams: 100, materialType: 'PLA' },
  ])
  h.usage.close()
  const partial = harness()
  partial.observe([
    {
      id: 0,
      slots: [
        { index: 0, consumables_percent: 80, weight: 1000 },
        { index: 1, consumables_percent: 80, weight: 1000 },
      ],
    },
  ])
  partial.start()
  partial.observe([
    {
      id: 0,
      slots: [
        { index: 0, consumables_percent: 70, weight: 1000 },
        { consumables_percent: 30, weight: 1000 },
      ],
    },
  ])
  partial.finish()
  expect(partial.emitted[0]?.slots).toEqual([{ slot: 0, grams: 100 }])
  partial.usage.close()
})
