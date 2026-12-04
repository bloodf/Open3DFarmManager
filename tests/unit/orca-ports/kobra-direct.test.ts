// SPDX-License-Identifier: AGPL-3.0-or-later AND GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Synthetic/source-derived fixtures, never hardware captures.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKobraXControl } from '../../../packages/connector/src/kobra-x/control.ts'
import { createKobraXFacts } from '../../../packages/connector/src/kobra-x/facts.ts'
import { connectKobraX } from '../../../packages/connector/src/kobra-x/index.ts'
import { kobraXPrinterDetail } from '../../../packages/connector/src/kobra-x/printer-detail.ts'
import {
  createKobraXRequests,
  parseKobraXReport,
} from '../../../packages/connector/src/kobra-x/requests.ts'
import { createKobraXStatus } from '../../../packages/connector/src/kobra-x/status.ts'
import {
  startKobraXMock,
  withNetworkGuard,
} from '../../../packages/sim-tools/src/mocks/index.ts'

function fixture() {
  const frames: {
    type: string
    action: string
    msgid: string
    data: unknown
  }[] = []
  const requests = createKobraXRequests({
    topic: (type) => `synthetic/${type}`,
    publish: (_topic, payload) => frames.push(JSON.parse(payload)),
    resultTimeoutMs: 60_000,
  })
  const facts = createKobraXFacts()
  const status = createKobraXStatus('synthetic', '127.0.0.1')
  function report(
    type: string,
    data: unknown,
    state = 'done',
    action = 'query',
    msgid = '',
  ) {
    const payload = { type, data, state, action, msgid, code: 200 }
    const parsed = parseKobraXReport(type, payload)
    if (!parsed) throw new Error('Invalid synthetic fixture')
    status.report(type, payload)
    facts.report(parsed)
    requests.handleReport(parsed)
  }
  const control = createKobraXControl({
    requests,
    facts,
    state: () => status.snapshot().state,
    address: '127.0.0.1',
    httpPort: 18910,
    token: 'synthetic',
  })
  report('info', { state: 'free' })
  return { frames, requests, facts, status, control, report }
}
const allowed = { beforeSend: () => true }
afterEach(() => vi.useRealTimers())

describe('pinned direct LAN parity through the existing Kobra X API', () => {
  it('normalizes print filenames before refusing deletion of the active file', async () => {
    const f = fixture()
    f.report(
      'print',
      { filename: '/a.gcode', taskid: 'task-1' },
      'printing',
      'start',
    )
    expect(f.status.snapshot().filename).toBe('a.gcode')
    expect(f.facts.get().filename).toBe('a.gcode')
    expect(await f.control.files.remove('a.gcode', allowed)).toEqual({
      kind: 'refused',
      stage: 'local',
      reason: 'file-in-use',
    })
    expect(f.frames).toHaveLength(0)
  })

  it('preserves equivalent parsing of partial temperatures and non-job slice replies', () => {
    const f = fixture()
    f.report('tempature', { curr_nozzle_temp: 150, curr_hotbed_temp: 40 })
    f.report('tempature', { curr_nozzle_temp: 160 })
    f.report(
      'print',
      { filename: 'a.gcode', progress: 38, curr_layer: 12 },
      'printing',
      'start',
    )
    f.report(
      'print',
      { filename: 'other.gcode', progress: 0 },
      'done',
      'getSliceParam',
    )
    expect(f.status.snapshot()).toMatchObject({
      state: 'printing',
      filename: 'a.gcode',
      progress: 0.38,
      currentLayer: 12,
      toolTemperatureCelsius: 160,
      bedTemperatureCelsius: 40,
    })
    expect(f.facts.get()).toMatchObject({
      jobActive: true,
      filename: 'a.gcode',
      jobPhase: 'printing',
    })
  })

  it('lists files newest first, excludes directories, and normalizes both timestamp units', async () => {
    const f = fixture()
    const pending = f.control.files.list()
    expect(f.frames[0]).toMatchObject({
      type: 'file',
      action: 'listLocal',
      data: { page_num: 1, page_size: 200, path: '/' },
    })
    f.report(
      'file',
      {
        records: [
          { filename: 'a.gcode', size: 100, timestamp: 1700000000 },
          { filename: 'subdir', is_dir: true, timestamp: 1900000000000 },
          null,
          { filename: 'b.gcode', size: 200, timestamp: 1700000002000 },
          { filename: 'bad.gcode', size: -1, timestamp: -1 },
        ],
      },
      'success',
      'listLocal',
      f.frames[0]?.msgid,
    )
    expect(await pending).toMatchObject({
      kind: 'confirmed',
      data: [
        { filename: 'b.gcode', sizeBytes: 200, modifiedAtMs: 1700000002000 },
        { filename: 'a.gcode', sizeBytes: 100, modifiedAtMs: 1700000000000 },
        { filename: 'bad.gcode' },
      ],
    })
  })

  it('uses native file details and deletion frames without relaxing filename or authorization guards', async () => {
    const f = fixture()
    expect(await f.control.files.remove('../a.gcode', allowed)).toMatchObject({
      kind: 'refused',
      reason: 'invalid-filename',
    })
    expect(
      await f.control.files.remove('a.gcode', { beforeSend: () => false }),
    ).toMatchObject({ kind: 'refused', reason: 'not-authorized' })
    expect(f.frames).toHaveLength(0)
    const details = f.control.files.details('a.gcode')
    expect(f.frames[0]).toMatchObject({
      action: 'fileDetails',
      data: { root: 'local', filename: 'a.gcode' },
    })
    f.report(
      'file',
      { filename: 'other.gcode', file_details: { layer_count: 99 } },
      'done',
      'fileDetails',
      f.frames[0]?.msgid,
    )
    f.report(
      'file',
      {
        filename: '/a.gcode',
        file_details: { size: 100, layer_count: 42, estimated_time_s: 1800 },
      },
      'done',
      'fileDetails',
      f.frames[0]?.msgid,
    )
    expect(await details).toMatchObject({
      kind: 'confirmed',
      data: {
        filename: 'a.gcode',
        sizeBytes: 100,
        layers: 42,
        printTimeSeconds: 1800,
      },
    })
    const removed = f.control.files.remove('a.gcode', allowed)
    expect(f.frames[1]).toMatchObject({
      action: 'deleteBatch',
      data: { root: 'local', files: [{ path: '/', filename: 'a.gcode' }] },
    })
    f.report('file', {}, 'success', 'deleteBatch', f.frames[1]?.msgid)
    expect(await removed).toMatchObject({ kind: 'confirmed', correlated: true })
    expect(f.frames).toHaveLength(2)
  })

  it('merges shuffled partial ACE slots by index, keeps omitted units, and clears evidence on disconnect', async () => {
    const f = fixture()
    f.report('multiColorBox', {
      multi_color_box: [
        {
          id: 0,
          auto_feed: 1,
          loaded_slot: 3,
          drying_status: { status: 1 },
          slots: [
            { index: 3, type: 'A' },
            { index: 1, type: 'B' },
            { index: 0, type: 'C' },
            { index: 2, type: 'D' },
          ],
        },
        { id: 1, loaded_slot: -1, slots: [{ index: 0, type: 'PETG' }] },
      ],
    })
    f.report('multiColorBox', {
      multi_color_box: [{ id: 0, slots: [{ index: 0, type: 'X' }] }],
    })
    f.report('multiColorBox', { multi_color_box: [] })
    f.report('multiColorBox', { multi_color_box: [{ id: 0, slots: [] }] })
    f.report(
      'multiColorBox',
      { multi_color_box: [{ id: 0, loaded_slot: -1 }] },
      'failed',
    )
    expect(
      kobraXPrinterDetail(f.status.snapshot(), 1)?.detail.materials?.map(
        (slot) => [slot.slot, slot.materialType],
      ),
    ).toEqual([
      ['0:3', 'A'],
      ['0:1', 'B'],
      ['0:0', 'X'],
      ['0:2', 'D'],
      ['1:0', 'PETG'],
    ])
    expect(f.facts.get().boxes).toMatchObject([
      {
        id: 0,
        autoFeed: true,
        loadedSlot: 3,
        dryingActive: true,
        slots: [
          { index: 3, materialType: 'A' },
          { index: 1, materialType: 'B' },
          { index: 0, materialType: 'X' },
          { index: 2, materialType: 'D' },
        ],
      },
      { id: 1, slots: [{ index: 0, materialType: 'PETG' }] },
    ])
    expect(
      await f.control.execute('load_filament', { tray: 0 }, allowed),
    ).toMatchObject({ kind: 'refused', reason: 'drying' })
    expect(f.frames).toHaveLength(0)
    f.report('multiColorBox', {
      multi_color_box: [
        {
          id: 0,
          drying_settings: { status: 0 },
          slots: [0, 1, 2, 3].map((index) => ({ index, type: 'N' })),
        },
      ],
    })
    expect(
      f.facts.get().boxes[0]?.slots.map((slot) => slot.materialType),
    ).toEqual(['N', 'N', 'N', 'N'])
    f.facts.reset()
    f.report('info', { state: 'free' })
    expect(f.facts.get().boxes).toEqual([])
    expect(
      await f.control.execute('load_filament', { tray: 0 }, allowed),
    ).toMatchObject({ kind: 'refused', reason: 'unknown-slot' })
  })

  it.each(['preheating', 'updated', 'init', 'extfilbox_filament_feeding'])(
    'keeps %s in a job and refuses pause and motion before publish',
    async (phase) => {
      const f = fixture()
      f.report(
        'print',
        { filename: 'a.gcode', progress: 38, curr_layer: 12, print_time: 3 },
        'printing',
        'start',
      )
      f.report('print', { progress: 0, curr_layer: 0 }, phase, 'start')
      expect(
        kobraXPrinterDetail(f.status.snapshot(), 1)?.detail.print,
      ).toMatchObject({ state: 'printing', progress: 0.38, currentLayer: 12 })
      expect(f.facts.get()).toMatchObject({ jobActive: true, jobPhase: phase })
      expect(await f.control.pause(allowed)).toMatchObject({
        kind: 'refused',
        reason: 'job-preparing',
      })
      expect(await f.control.home(allowed)).toMatchObject({
        kind: 'refused',
        reason: 'job-active',
      })
      expect(f.frames).toHaveLength(0)
    },
  )

  it.each([false, true])(
    'settles a dropped request immediately, acknowledged=%s, with no retry or late confirmation',
    async (acked) => {
      vi.useFakeTimers()
      const f = fixture()
      const pending = f.control.setLight(true, allowed)
      const msgid = f.frames[0]?.msgid
      if (acked) f.requests.handleAck({ msgid, code: 0 })
      f.requests.disconnect()
      expect(await pending).toEqual({ kind: acked ? 'received' : 'unanswered' })
      f.report('light', { status: 1 }, 'done', 'control', msgid)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(f.frames).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('does not treat an acknowledgement or another client report as command success', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const pending = f.control.setLight(true, allowed)
    f.requests.handleAck({ msgid: f.frames[0]?.msgid, code: 0 })
    f.report('light', { status: 1 }, 'done', 'control', 'other-client')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await pending).toEqual({ kind: 'received' })
    expect(f.frames).toHaveLength(1)
  })

  it.each(['close', 'drop'])(
    'wires %s to uncertainty through connectKobraX with a loopback mocked transport',
    async (ending) => {
      await withNetworkGuard(async () => {
        const mock = await startKobraXMock({ reportIntervalMs: 0 })
        let adapter: Awaited<ReturnType<typeof connectKobraX>> | undefined
        try {
          adapter = await connectKobraX({
            address: '127.0.0.1',
            printerKey: 'synthetic',
            clientIdentity: {
              cert: mock.tls.clientCert,
              key: mock.tls.clientKey,
            },
            pinSha256: mock.tls.serverFingerprintSha256!,
            httpPort: mock.httpPort,
            mqttPort: mock.mqttPort,
            reconnectMs: 0,
            resultTimeoutMs: 60_000,
          })
          await expect.poll(() => adapter?.snapshot().state).toBe('idle')
          // A dropped PUBLISH closes only this loopback client's synthetic socket.
          if (ending === 'drop')
            mock.control.faults.setFault({
              topic: /\/light$/,
              fault: { type: 'drop' },
              count: 1,
            })
          const pending = adapter.control.setLight(true, allowed)
          if (ending === 'close') await adapter.close()
          await expect.poll(() => adapter?.snapshot().state).toBe('offline')
          expect(await pending).toEqual({ kind: 'unanswered' })
          expect(adapter.facts().boxes).toEqual([])
        } finally {
          await adapter?.close()
          await mock.close()
        }
      })
    },
  )
})
