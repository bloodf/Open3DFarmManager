import { reportedModelProfile } from './machine-profile.ts'
import { mapCrealityFirmware } from '../creality/firmware.ts'
import { CREALITY_SPEED_MODES } from '../creality/commands.ts'
import { createCrealityTelemetryClient } from '../creality/index.ts'
import type { CrealityCollectorConfig } from '../config/creality.ts'
import type { RawPrinterObservation } from './farm-snapshot-provider.ts'
import { PrinterState } from '../../../farm-protocol/src/state.ts'

/**
 * Reported fields that travel in the shared `PrinterState` without a freshness
 * stamp. The snapshot source accepts stamps only for its own field list and
 * invalidates the printer on any other key, so these keep the reported value
 * and never gain one. Absence stays absence: no zero is invented for them.
 */
const UNSTAMPED_FIELDS: ReadonlySet<string> = new Set([
  'printDuration',
  'toolTargetsCelsius',
])

/** Partial frames retain only their own evidence within the current epoch. */
export function createCrealityCollection(input: {
  binding: CrealityCollectorConfig['creality']['printers'][number]
  signal: AbortSignal
  onObservation: (value: RawPrinterObservation) => void
  onUnavailable: (epoch: number) => void
}) {
  let firmwareObservation: RawPrinterObservation['firmwareObservation']
  let machine: PrinterState['machine']
  let active = false
  let epoch = 1
  let timer: ReturnType<typeof setTimeout> | undefined
  let values: Partial<PrinterState> = {}
  let stamps: Partial<Record<keyof PrinterState, number>> = {}
  let nestedStamps: Record<string, Record<string, number>> = {}
  const invalidate = () => {
    machine = undefined
    active = false
    firmwareObservation = undefined
    nestedStamps = {}
    values = {}
    stamps = {}
    clearTimeout(timer)
    if (!input.signal.aborted) input.onUnavailable(epoch++)
  }
  if (input.signal.aborted) return { done: Promise.resolve() }
  const client = createCrealityTelemetryClient({
    ...input.binding,
    onDisconnect: invalidate,
    onTelemetry(report) {
      if (input.signal.aborted) return
      const now = performance.now()
      machine = reportedModelProfile(report.model) ?? machine
      const firmware = mapCrealityFirmware(report)
      if (firmware) firmwareObservation = { firmware, observedAtMonoMs: now }
      const delta = {
        printerKey: input.binding.printerKey,
        ...(report.state === undefined ? {} : { state: report.state }),
        ...(report.progress === undefined
          ? {}
          : { progress: report.progress / 100 }),
        ...(report.filename === undefined ? {} : { filename: report.filename }),
        ...(report.layer === undefined ? {} : { currentLayer: report.layer }),
        ...(report.totalLayer === undefined
          ? {}
          : { totalLayer: report.totalLayer }),
        // Stock `printJobTime`, in seconds, as the printer reported it.
        ...(report.printDuration === undefined
          ? {}
          : { printDuration: report.printDuration }),
        ...(report.estimatedRemainingSeconds === undefined
          ? {}
          : { estimatedRemainingSeconds: report.estimatedRemainingSeconds }),
        ...(report.nozzleTemp === undefined
          ? {}
          : { toolTemperatureCelsius: report.nozzleTemp }),
        ...(report.bedTemp === undefined
          ? {}
          : { bedTemperatureCelsius: report.bedTemp }),
        // The stock frame reports one nozzle target; the shared schema keeps
        // tool targets. The bed target has no field there and is not restated
        // as a chamber target.
        ...(report.nozzleTarget === undefined
          ? {}
          : { toolTargetsCelsius: [{ tool: 0, target: report.nozzleTarget }] }),
        ...(report.fans === undefined ? {} : { fans: report.fans }),
        ...(report.light === undefined ? {} : { light: report.light }),
        ...(report.materials === undefined
          ? {}
          : { materials: report.materials }),
      }
      for (const key of Object.keys(delta) as (keyof typeof delta)[]) {
        if (key === 'printerKey') continue
        const incoming = delta[key]
        if (UNSTAMPED_FIELDS.has(key)) {
          Object.assign(values, { [key]: incoming })
          continue
        }
        if (
          incoming &&
          typeof incoming === 'object' &&
          !Array.isArray(incoming)
        ) {
          const times = (nestedStamps[key] ??= {})
          const previous = values[key]
          const merged = {
            ...(previous && typeof previous === 'object' ? previous : {}),
            ...incoming,
          }
          for (const name of Object.keys(incoming)) times[name] = now
          for (const name of Object.keys(times)) {
            if (now - times[name]! >= 5000) {
              delete times[name]
              Reflect.deleteProperty(merged, name)
            }
          }
          Object.assign(values, { [key]: merged })
          stamps[key] = Math.min(...Object.values(times))
        } else {
          Object.assign(values, { [key]: incoming })
          stamps[key] = now
        }
      }
      if (!values.state || values.progress === undefined) return
      // Only the stock terminal phase states how the job ended. Idle, a device
      // error or retained progress proves none of it, so an unproven end keeps
      // the job open: the history stays available for a later explicit phase
      // and no outcome is manufactured here.
      const finished =
        active && report.jobPhase
          ? {
              outcome: report.jobPhase,
              endedAt: Date.now(),
              ...(values.filename === undefined
                ? {}
                : { filename: values.filename }),
              ...(values.printDuration === undefined
                ? {}
                : { printDuration: values.printDuration }),
            }
          : undefined
      if (report.state === 'printing' || report.state === 'paused')
        active = true
      else if (finished) active = false
      const printer = PrinterState.safeParse({
        ...(finished ? { lastJob: finished } : {}),
        ...values,
        ...(machine ? { machine } : {}),
        speedModes: [...CREALITY_SPEED_MODES],
        printerKey: input.binding.printerKey,
        observedAt: Date.now(),
      })
      if (!printer.success) {
        invalidate()
        return
      }
      input.onObservation({
        printerKey: input.binding.printerKey,
        epoch,
        ...(firmwareObservation ? { firmwareObservation } : {}),
        printer: printer.data,
        receivedAtMonoMs: now,
        fieldObservedAtMonoMs: { creality: { ...stamps } },
      })
      clearTimeout(timer)
      timer = setTimeout(
        invalidate,
        Math.max(1, (stamps.state ?? now) + 5000 - now),
      )
    },
  })
  const abort = () => {
    clearTimeout(timer)
    void client.close()
  }
  input.signal.addEventListener('abort', abort, { once: true })
  return {
    done: client.done.finally(() => {
      clearTimeout(timer)
      input.signal.removeEventListener('abort', abort)
    }),
  }
}
