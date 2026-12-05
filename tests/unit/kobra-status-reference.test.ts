// SPDX-License-Identifier: AGPL-3.0-or-later
// Literal synthetic reports (nothing here was captured) through the real Kobra
// X status normalizer and the real `PrinterState` boundary the collection
// parses with. No socket, transport, broker, simulator or printer is used.
//
// Progress lifecycle evidence: bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
// src/slic3r/Utils/KobraX.cpp (`print_fields`, `set_state`, `State::on_print`),
// qualified in docs/compatibility/status-reference-kobra.md.
import { describe, expect, it } from 'vitest'
import { createKobraXStatus } from '../../packages/connector/src/kobra-x/status.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'

function fixture() {
  const status = createKobraXStatus('synthetic', '127.0.0.1')
  /** A `print` report as the adapter delivers it to the mapper. */
  function send(
    action: string,
    state: string,
    data: Record<string, unknown> = {},
    code = 200,
  ) {
    status.report('print', { type: 'print', action, state, code, data })
    return status.snapshot()
  }
  /** The observation the collection would offer, through its own parse. */
  const parsed = () =>
    PrinterState.safeParse({ ...status.snapshot(), printerKey: 'synthetic' })
  return { status, send, parsed }
}

describe('Kobra X job progress lifetime', () => {
  it('keeps the last progress when a later report of the same job regresses', () => {
    const { send } = fixture()
    expect(send('start', 'printing', { progress: 99 }).progress).toBe(0.99)
    // The printer reports zero after the last layer: `print_fields` keeps 99.
    expect(send('query', 'printing', { progress: 0 }).progress).toBe(0.99)
    expect(send('query', 'paused', { progress: 0 }).progress).toBe(0.99)
    expect(send('resume', 'printing', { progress: 100 }).progress).toBe(1)
  })

  it('never presents a finished job as the next job’s measurements', () => {
    const { send } = fixture()
    send('start', 'printing', {
      filename: 'first.gcode',
      progress: 80,
      curr_layer: 80,
      print_time: 90,
    })
    const finished = send('finish', 'finished')
    expect(finished.state).toBe('idle')
    expect(finished.progress).toBe(1)
    expect(finished.lastJob?.outcome).toBe('completed')

    const checking = send('start', 'checking', { filename: 'second.gcode' })
    expect(checking.state).toBe('printing')
    // New-job initialization, not a measurement of the finished job.
    expect(checking.progress).toBe(0)
    expect(checking.currentLayer).toBeUndefined()
    expect(checking.printDuration).toBeUndefined()
    expect(checking.lastJob).toBeUndefined()

    // The next job's own reports are what count again.
    const printing = send('query', 'printing', {
      progress: 5,
      curr_layer: 1,
      print_time: 12,
    })
    expect(printing.progress).toBe(0.05)
    expect(printing.currentLayer).toBe(1)
    expect(printing.printDuration).toBe(12)
  })

  it('starts a new job from a printing report that follows an ended one', () => {
    const { send } = fixture()
    send('start', 'printing', {
      progress: 80,
      curr_layer: 80,
      print_time: 90,
    })
    send('stop', 'stoped')
    // Without a preparation phase the previous job must not cap the next one.
    const printing = send('start', 'printing', { progress: 10 })
    expect(printing.progress).toBe(0.1)
    expect(printing.currentLayer).toBeUndefined()
    expect(printing.printDuration).toBeUndefined()
  })

  it('keeps a preparing phase inside one job from erasing its progress', () => {
    const { send } = fixture()
    send('start', 'printing', {
      progress: 42,
      curr_layer: 7,
      print_time: 90,
    })
    for (const phase of ['checking', 'hotbed_heating', 'nozzle_purging']) {
      const snapshot = send('query', phase, {
        progress: 0,
        curr_layer: 0,
        print_time: 0,
      })
      expect(snapshot.state, phase).toBe('printing')
      expect(snapshot.progress, phase).toBe(0.42)
      expect(snapshot.currentLayer, phase).toBe(7)
      expect(snapshot.printDuration, phase).toBe(90)
    }
  })

  it('withdraws an incomplete observation instead of reporting an unmeasured zero', () => {
    const { send, parsed } = fixture()
    const printing = send('start', 'printing', { filename: 'part.gcode' })
    expect(printing.state).toBe('printing')
    expect(printing.progress).toBeUndefined()
    // The collection offers only what `PrinterState` accepts, so an active
    // state with no measured progress is withdrawn rather than published.
    expect(parsed().success).toBe(false)
  })

  it('keeps a supplied zero distinguishable from an absent progress', () => {
    const { send, parsed } = fixture()
    const printing = send('start', 'printing', { progress: 0 })
    expect(printing.progress).toBe(0)
    expect(parsed().success).toBe(true)
    expect(parsed().data?.progress).toBe(0)
  })

  it('clamps supplied progress and ignores values that measure nothing', () => {
    const { send } = fixture()
    expect(send('start', 'printing', { progress: 101 }).progress).toBe(1)
    expect(send('query', 'printing', { progress: -5 }).progress).toBe(1)
    expect(send('query', 'printing', { progress: 'x' }).progress).toBe(1)
  })

  it('leaves job fields alone for an answer that is not a job action', () => {
    const { send } = fixture()
    const jobFields = (value: ReturnType<typeof send>) => ({
      state: value.state,
      filename: value.filename,
      progress: value.progress,
      currentLayer: value.currentLayer,
      printDuration: value.printDuration,
      statusMessage: value.statusMessage,
      lastJob: value.lastJob,
    })
    const before = jobFields(
      send('start', 'printing', {
        progress: 40,
        curr_layer: 4,
        print_time: 120,
      }),
    )
    for (const action of ['update', 'report', 'cancel', 'monitor', 'START'])
      for (const phase of ['printing', 'paused', 'checking', 'finished'])
        expect(
          jobFields(send(action, phase, { progress: 90 })),
          action,
        ).toEqual(before)
  })

  it('keeps explicit endings and their fault outcome unchanged', () => {
    const { send } = fixture()
    send('start', 'printing', { filename: 'part.gcode', progress: 40 })
    const finished = send('finish', 'finished')
    expect(finished.state).toBe('idle')
    expect(finished.lastJob?.outcome).toBe('completed')
    expect(finished.lastJob?.filename).toBe('part.gcode')

    // A new job's ending is recorded once, from that job's own reports.
    send('start', 'printing', { filename: 'part.gcode', progress: 10 })
    const cancelled = send('stop', 'stoped')
    expect(cancelled.state).toBe('idle')
    expect(cancelled.lastJob?.outcome).toBe('cancelled')

    send('start', 'printing', { filename: 'part.gcode', progress: 10 })
    const failed = send('stop', 'stoped', {}, 10111)
    expect(failed.state).toBe('error')
    expect(failed.lastJob?.outcome).toBe('failed')
    expect(failed.statusMessage).toBeTruthy()
  })
})
