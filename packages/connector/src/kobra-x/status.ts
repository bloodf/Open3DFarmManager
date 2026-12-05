// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { boundPrinterString } from '@open3dfarmmanager/farm-protocol'
import type { KobraXPrinterState } from './gate.ts'
import {
  anycubicBoxMaterials,
  anycubicExternalMaterial,
  mergeAnycubicMaterials,
} from '../anycubic/ace.ts'
import type { PrinterState } from '../../../farm-protocol/src/state.ts'
import { record } from './discovery.ts'
import { isKobraXJobAction } from './job-actions.ts'
import { anycubicAlert, isAnycubicFaultCode } from '../anycubic/alerts.ts'

const preparing = new Set([
  'updated',
  'checking',
  'hotbed_heating',
  'nozzle_heating',
  'ace_filament_unfeeding',
  'ace_filament_feeding',
  'nozzle_purging',
  'nozzle_wiping',
  'nozzle_cooling',
  'auto_leveling',
  'z_offset_calibrating',
  'frequency_sweeping',
  'hotbed_cooling_off',
  'nozzle_cooling_off',
  // Also in `PRE_PRINT` of bloodf/kobracontrol@c414db4f36d4c96f2b232c368ad6cfe56e3d0408
  // src/kobracontrol/kobra.py. Status only: control phases stay in `facts.ts`.
  'preheating',
  'init',
  'extfilbox_filament_feeding',
])

function nonnegative(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

export function createKobraXStatus(printerKey: string, address: string) {
  let status: PrinterState & { state: KobraXPrinterState } = {
    printerKey,
    state: 'offline',
    observedAt: Date.now(),
  }
  let cameraUrl: string | undefined
  let ended = false
  /**
   * Progress this job's own `printing`/`paused` reports measured, in `0..1`.
   * It is never a default: it stays undefined until a report supplies one, it
   * never regresses within one job, and it never survives into the next job.
   */
  let jobProgress: number | undefined

  /**
   * The previous job's layer and elapsed time are not this job's
   * measurements. `print_fields` and `set_state` in
   * bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
   * src/slic3r/Utils/KobraX.cpp clear prior job values at job entry.
   */
  function clearJobMeasurements(
    next: PrinterState & { state: KobraXPrinterState },
  ) {
    delete next.currentLayer
    delete next.printDuration
    jobProgress = undefined
  }

  function report(type: string, payload: unknown) {
    const message = record(payload)
    if (type === 'print' && message.action === 'getSliceParam') return
    const data = record(message.data)
    const next: PrinterState & { state: KobraXPrinterState } = {
      ...status,
      observedAt: Date.now(),
      progress: status.progress ?? 0,
    }
    if (type === 'info' || type === 'status') {
      if (data.state === 'free') {
        if (next.state !== 'error') next.state = 'idle'
        next.progress = 0
        delete next.filename
        delete next.currentLayer
        delete next.printDuration
        // The printer reports no job: nothing measured for one survives.
        jobProgress = undefined
      }
      if (data.state === 'busy' && next.state !== 'paused')
        next.state = 'printing'
      // A pause reason ends with the pause; an end fault with the next job.
      if (next.state !== 'error' && next.state !== 'paused')
        delete next.statusMessage
      if (
        typeof data.version === 'string' &&
        data.version.length <= 64 &&
        data.version
      ) {
        next.firmware = { current: boundPrinterString(data.version) }
      }
      const url = record(data.urls).rtspUrl
      if (typeof url === 'string') {
        try {
          const parsed = new URL(url)
          if (
            parsed.protocol === 'http:' &&
            parsed.hostname === address &&
            !parsed.username &&
            !parsed.password
          )
            cameraUrl = parsed.href
        } catch {
          // Ignore malformed camera URLs.
        }
      }
    }
    // A full `info/report` (it names `state`) lists what the printer carries,
    // so an accessory missing from it is no longer evidence. Other reports are
    // partial and clear nothing. `fan_speed_pct` is an optional `info` field in
    // bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
    // src/slic3r/Utils/KobraX.cpp (`on_info`); `light/report` is read in
    // `State::apply` there. No cited source documents the `info.lights` array:
    // its absence withdraws the light, which fails closed.
    const fullInfo =
      type === 'info' &&
      (message.action === 'report' || message.action === 'query') &&
      (data.state === 'free' || data.state === 'busy')
    if (fullInfo) {
      delete next.fans
      delete next.light
    }
    if (type !== 'multiColorBox') {
      if (type === 'info' || type === 'print' || type === 'fan') {
        const percent =
          data.fan_speed_pct ?? record(data.settings).fan_speed_pct
        if (
          typeof percent === 'number' &&
          Number.isInteger(percent) &&
          percent >= 0 &&
          percent <= 100
        )
          next.fans = { part: percent }
      }
      const lights =
        type === 'info' && Array.isArray(data.lights)
          ? data.lights
          : type === 'light'
            ? [data]
            : []
      const light = lights.map(record).find((entry) => entry.type === 3)
      if (light && (light.status === 0 || light.status === 1))
        next.light = { chamber: light.status === 1 }

      const temperatures = type === 'info' ? record(data.temp) : data
      const tool = nonnegative(temperatures.curr_nozzle_temp)
      const bed = nonnegative(temperatures.curr_hotbed_temp)
      if (tool !== undefined) next.toolTemperatureCelsius = tool
      if (bed !== undefined) next.bedTemperatureCelsius = bed
    }
    // Temperatures and fans above stay: only job fields need a job action.
    if (type === 'print' && isKobraXJobAction(message.action)) {
      const phase = message.state
      if (typeof data.filename === 'string')
        next.filename = boundPrinterString(data.filename)
      if (phase === 'printing' || phase === 'paused') {
        next.state = phase
        // A report after an ended job describes a new job, so the previous
        // job's layer and elapsed time are dropped before this one is read.
        if (ended) clearJobMeasurements(next)
        const progress = nonnegative(data.progress)
        const layer = nonnegative(data.curr_layer)
        const elapsed = nonnegative(data.print_time)
        if (progress !== undefined) {
          const measured = Math.min(100, progress) / 100
          // `print_fields` keeps the last value when a later nonterminal
          // report regresses, including the printer's zero after the last
          // layer. Supplied zero stays zero while it is the only measurement.
          jobProgress =
            jobProgress === undefined
              ? measured
              : Math.max(jobProgress, measured)
        }
        // No report has measured progress for this job: the generic
        // observation is incomplete and the collection withdraws it, rather
        // than publishing a zero nothing reported.
        if (jobProgress === undefined) delete next.progress
        else next.progress = jobProgress
        if (layer !== undefined && Number.isInteger(layer))
          next.currentLayer = layer
        if (elapsed !== undefined) next.printDuration = elapsed
        ended = false
        delete next.lastJob
        if (phase === 'printing') delete next.statusMessage
        else if (isAnycubicFaultCode(message.code))
          next.statusMessage = anycubicAlert(
            'paused',
            message.code,
            message.msg,
          ).message
        else if (status.state !== 'paused') delete next.statusMessage
      } else if (typeof phase === 'string' && preparing.has(phase)) {
        next.state = 'printing'
        if (ended) {
          // New-job initialization, not a measurement: `checking` and its
          // siblings reset progress and layers at job entry.
          clearJobMeasurements(next)
          next.progress = 0
        }
        ended = false
        delete next.lastJob
        delete next.statusMessage
      } else if (phase === 'finished' || phase === 'stoped') {
        const outcome =
          phase === 'finished'
            ? 'completed'
            : isAnycubicFaultCode(message.code)
              ? 'failed'
              : 'cancelled'
        if (outcome === 'failed')
          next.statusMessage = anycubicAlert(
            'ended',
            message.code,
            message.msg,
          ).message
        else delete next.statusMessage
        next.state = outcome === 'failed' ? 'error' : 'idle'
        if (outcome === 'completed') next.progress = 1
        if (!ended)
          next.lastJob = {
            outcome,
            endedAt: next.observedAt,
            ...(next.filename !== undefined ? { filename: next.filename } : {}),
            ...(next.printDuration !== undefined
              ? { printDuration: next.printDuration }
              : {}),
          }
        ended = true
        // The job is over: its progress measures nothing for what comes next.
        jobProgress = undefined
      }
    }
    if (message.state !== 'failed') {
      const external =
        type === 'extfilbox'
          ? anycubicExternalMaterial(message.data)
          : undefined
      const slots =
        type === 'multiColorBox'
          ? anycubicBoxMaterials(data.multi_color_box)
          : external && [external]
      if (slots)
        next.materials = mergeAnycubicMaterials(status.materials, slots)
    }
    status = next
  }

  return {
    report,
    snapshot: () => status,
    cameraUrl: () => cameraUrl,
    disconnect() {
      // Slots merge across partial reports: a new session starts without them.
      const { materials: _materials, statusMessage: _message, ...kept } = status
      status = { ...kept, state: 'offline', observedAt: Date.now() }
      cameraUrl = undefined
      // Nothing measured in the closed session is evidence for the next one.
      jobProgress = undefined
    },
  }
}
