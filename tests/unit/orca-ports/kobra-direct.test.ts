// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKobraXControl } from '../../../packages/connector/src/kobra-x/control.ts'
import { createKobraXFacts } from '../../../packages/connector/src/kobra-x/facts.ts'
import { createKobraXStatus } from '../../../packages/connector/src/kobra-x/status.ts'
import {
  createKobraXRequests,
  parseKobraXReport,
} from '../../../packages/connector/src/kobra-x/requests.ts'

// Synthetic source-derived reports; no printer or network is used.
function fixture() {
  const sent: { type: string; action: string; msgid: string; data: unknown }[] =
    []
  const requests = createKobraXRequests({
    topic: (type) => `synthetic/${type}`,
    publish(_topic, payload) {
      sent.push(JSON.parse(payload))
    },
    resultTimeoutMs: 50,
  })
  const facts = createKobraXFacts()
  const status = createKobraXStatus('synthetic-printer', '192.168.1.50')
  function report(type: string, payload: unknown) {
    const parsed = parseKobraXReport(type, payload)
    if (!parsed) throw new Error('Invalid fixture report')
    facts.report(parsed)
    status.report(type, payload)
    requests.handleReport(parsed)
  }
  report('info', { action: 'report', data: { state: 'free' } })
  const control = createKobraXControl({
    requests,
    facts,
    state: () => status.snapshot().state,
    address: '192.168.1.50',
    httpPort: 18910,
    token: 'synthetic-token',
    resultTimeoutMs: 50,
  })
  function reply(data: unknown) {
    const command = sent.at(-1)
    if (!command) throw new Error('No command sent')
    report(command.type, { ...command, code: 200, data })
  }
  return { sent, requests, facts, status, control, report, reply }
}
const authorized = { beforeSend: () => true }
afterEach(() => vi.useRealTimers())

describe('direct LAN source parity through the existing Kobra X API', () => {
  it('uses source list pagination and local details root with native detail fields', async () => {
    const f = fixture()
    const list = f.control.files.list()
    expect(f.sent[0]).toMatchObject({
      type: 'file',
      action: 'listLocal',
      data: { page_num: 1, page_size: 200, path: '/' },
    })
    f.reply({
      records: [{ filename: 'part.gcode', size: 42, timestamp: 1700000000000 }],
    })
    expect(await list).toMatchObject({
      kind: 'confirmed',
      data: [
        { filename: 'part.gcode', sizeBytes: 42, modifiedAtMs: 1700000000000 },
      ],
    })
    const details = f.control.files.details('part.gcode')
    expect(f.sent[1]).toMatchObject({
      action: 'fileDetails',
      data: { root: 'local', filename: 'part.gcode' },
    })
    f.reply({
      filename: 'part.gcode',
      file_details: {
        size: 42,
        layer_count: 120,
        estimated_time_s: 3600,
        layers: 2,
        print_time: 3,
      },
    })
    expect(await details).toMatchObject({
      kind: 'confirmed',
      data: {
        filename: 'part.gcode',
        sizeBytes: 42,
        layers: 120,
        printTimeSeconds: 3600,
      },
    })
  })

  it('keeps legacy details while rejecting nonnumeric and nonfinite source fields', async () => {
    const f = fixture()
    const details = f.control.files.details('part.gcode')
    f.reply({
      filename: 'part.gcode',
      file_details: {
        layer_count: true,
        estimated_time_s: '3600',
        layers: 8,
        print_time: 60,
      },
    })
    expect(await details).toMatchObject({
      data: { filename: 'part.gcode', layers: 8, printTimeSeconds: 60 },
    })
    const invalid = f.control.files.details('part.gcode')
    f.reply({
      filename: 'part.gcode',
      file_details: {
        layer_count: Infinity,
        estimated_time_s: -1,
        size: NaN,
      },
    })
    expect(await invalid).toHaveProperty('data', { filename: 'part.gcode' })
  })

  it('preserves zero source values instead of replacing them with legacy details', async () => {
    const f = fixture()
    const details = f.control.files.details('part.gcode')
    f.reply({
      filename: 'part.gcode',
      file_details: {
        size: 0,
        layer_count: 0,
        estimated_time_s: 0,
        layers: 8,
        print_time: 60,
      },
    })
    expect(await details).toMatchObject({
      kind: 'confirmed',
      data: {
        filename: 'part.gcode',
        sizeBytes: 0,
        layers: 0,
        printTimeSeconds: 0,
      },
    })
    expect(f.sent).toHaveLength(1)
  })

  it.each(['preheating', 'init', 'updated', 'extfilbox_filament_feeding'])(
    'treats %s as preparation and refuses pause or motion without publishing',
    async (phase) => {
      const f = fixture()
      f.report('print', {
        action: 'start',
        state: phase,
        data: { progress: 99 },
      })
      expect(f.status.snapshot()).toMatchObject({
        state: 'printing',
        progress: 0,
      })
      expect(f.facts.get()).toMatchObject({ jobActive: true, jobPhase: phase })
      expect(await f.control.pause(authorized)).toEqual({
        kind: 'refused',
        stage: 'local',
        reason: 'job-preparing',
      })
      expect(
        await f.control.execute('home', { axes: ['x', 'y', 'z'] }, authorized),
      ).toMatchObject({ kind: 'refused' })
      expect(f.sent).toEqual([])
    },
  )

  it('retains ACE box identity, loaded slot, RGB and drying preconditions', async () => {
    const f = fixture()
    f.report('multiColorBox', {
      action: 'report',
      data: {
        multi_color_box: [
          {
            id: 1,
            loaded_slot: 2,
            auto_feed: 1,
            drying_status: { status: 1 },
            slots: [
              {
                index: 2,
                type: 'PLA',
                color: [255, 128, 0],
                weight: 1000,
                consumables_percent: 25,
              },
            ],
          },
        ],
      },
    })
    expect(f.facts.get().boxes).toEqual([
      {
        id: 1,
        loadedSlot: 2,
        autoFeed: true,
        dryingActive: true,
        slots: [
          {
            index: 2,
            materialType: 'PLA',
            colorHex: 'FF8000FF',
            weightGrams: 1000,
            remainingPercent: 25,
          },
        ],
      },
    ])
    expect(await f.control.ace.feed(2, authorized, 1)).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'drying',
    })
    expect(f.sent).toEqual([])
    f.report('multiColorBox', {
      action: 'report',
      data: { multi_color_box: [] },
    })
    expect(f.facts.get().boxes).toEqual([])
    expect(await f.control.ace.feed(2, authorized, 1)).toMatchObject({
      kind: 'refused',
      reason: 'unknown-slot',
    })
  })

  it('never sends an unauthorized command or unsafe filename', async () => {
    const f = fixture()
    expect(
      await f.control.files.remove('part.gcode', { beforeSend: () => false }),
    ).toEqual({ kind: 'refused', stage: 'local', reason: 'not-authorized' })
    expect(await f.control.files.details('../part.gcode')).toMatchObject({
      kind: 'refused',
      reason: 'invalid-filename',
    })
    expect(f.sent).toEqual([])
  })

  it('requires the named file reply and never retries an acknowledged uncertain result', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const details = f.control.files.details('part.gcode')
    f.requests.handleAck({ msgid: f.sent[0]!.msgid, code: 200 })
    f.reply({ filename: 'other.gcode', file_details: { layer_count: 5 } })
    await vi.advanceTimersByTimeAsync(51)
    expect(await details).toEqual({ kind: 'received' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.sent).toHaveLength(1)
  })

  it('leaves an unacknowledged request unanswered without retry', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const pending = f.control.files.list()
    await vi.advanceTimersByTimeAsync(51)
    expect(await pending).toEqual({ kind: 'unanswered' })
    expect(f.sent).toHaveLength(1)
  })

  it('ignores non-job slice replies for job state and validates report topic identity', () => {
    const f = fixture()
    f.report('print', {
      action: 'getSliceParam',
      state: 'finished',
      data: { progress: 100 },
    })
    expect(f.status.snapshot()).toMatchObject({ state: 'idle', progress: 0 })
    expect(f.facts.get().jobActive).toBe(false)
    expect(
      parseKobraXReport('print', { type: 'file', action: 'start' }),
    ).toBeUndefined()
    expect(parseKobraXReport('print', { action: 3 })).toBeUndefined()
  })
})
