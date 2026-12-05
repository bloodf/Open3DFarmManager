import {
  ControlArguments,
  controlPrinterBusy,
  controlSourceState,
  type ExtendedControlAction,
} from '../../../farm-protocol/src/control-actions.ts'
import { createKobraXAce } from './ace.ts'
import { KOBRA_X_START_WATCH_MS } from './control-support.ts'
import { createKobraXActions } from './actions.ts'
import type { KobraXCall, KobraXControlContext } from './context.ts'
import { createKobraXFiles } from './files.ts'
import {
  refusedLocally,
  type KobraXOutcome,
  type KobraXRequests,
} from './requests.ts'
import { kobraXPrintSlots, type KobraXFactsTracker } from './facts.ts'
import type { KobraXPrinterState } from './gate.ts'

/** The signed `printer-control` actions this adapter can carry out. */
export const KOBRA_X_CONTROLS: readonly ExtendedControlAction[] = Object.freeze(
  [
    'pause',
    'resume',
    'cancel',
    'set_temperature',
    'set_fan',
    'home',
    'set_light',
    'set_speed',
    'start_print',
    'load_filament',
    'unload_filament',
  ],
)

export function createKobraXControl(input: {
  requests: KobraXRequests
  facts: KobraXFactsTracker
  state(): KobraXPrinterState
  address: string
  httpPort: number
  token: string
  fetch?: typeof fetch
  resultTimeoutMs?: number
  motionResultTimeoutMs?: number
}) {
  let busy = false
  const context: KobraXControlContext = {
    ...input,
    claim() {
      if (busy) return undefined
      busy = true
      return () => {
        busy = false
      }
    },
  }
  const actions = createKobraXActions(context)
  const ace = createKobraXAce(context)
  const files = createKobraXFiles(context)

  /**
   * The signed-command entry point. `call.beforeSend` must be the Connector's
   * own last-moment authorization (signature, scope, freshness): without it
   * nothing is published. Returns the spec outcome, never a bare acknowledgement.
   */
  async function execute(
    action: ExtendedControlAction,
    args: Record<string, unknown>,
    call: KobraXCall,
  ): Promise<KobraXOutcome<unknown>> {
    const parsed = ControlArguments.safeParse({ action, args })
    if (!parsed.success) return refusedLocally('invalid-command')
    if (!KOBRA_X_CONTROLS.includes(action))
      return refusedLocally('unsupported-action')
    const state = input.state()
    // Preserve Kobra X's established, more specific local refusal reason
    // while retaining the shared idle-only safety gate.
    if (controlPrinterBusy(action, state)) return refusedLocally('job-active')
    if (!controlSourceState(action, state)) return refusedLocally('state')
    const command = parsed.data
    switch (command.action) {
      case 'pause':
        return actions.pause(call)
      case 'resume':
        return actions.resume(call)
      case 'cancel':
        return actions.stop(call)
      case 'set_light':
        return actions.setLight(command.args.on, call)
      case 'set_fan':
        return command.args.fan === 'part'
          ? actions.setFan(command.args.percent, call)
          : refusedLocally('unsupported-fan')
      case 'set_speed':
        return actions.setSpeed(command.args.level, call)
      case 'home':
        // The printer homes all axes together; a partial homing is not offered.
        return ['x', 'y', 'z'].every((axis) =>
          (command.args.axes as string[]).includes(axis),
        )
          ? actions.home(call)
          : refusedLocally('unsupported-axes')
      case 'set_temperature':
        return command.args.heater === 'chamber'
          ? refusedLocally('unsupported-heater')
          : actions.setTemperature(
              command.args.heater,
              command.args.target_c,
              call,
            )
      case 'start_print':
        if (
          command.args.plate !== undefined ||
          (command.args.ams_mapping &&
            (!command.args.ams_mapping.length ||
              command.args.ams_mapping.length > 16 ||
              command.args.ams_mapping.includes(-1)))
        )
          return refusedLocally('invalid-slot-mapping')
        return files.start(
          {
            filename: command.args.file,
            ...(command.args.ams_mapping
              ? {
                  slotMapping: command.args.ams_mapping.map(
                    (slot, filament) => ({ slot, filament }),
                  ),
                  requireReportedHolder: true,
                }
              : {}),
            // Watch past the documented one-second invalid-start failure
            // before returning. The dispatcher's result window counts it.
            watchMs: KOBRA_X_START_WATCH_MS,
          },
          call,
        )
      case 'load_filament': {
        if (!('tray' in command.args) || command.args.tray === undefined)
          return refusedLocally('tray-required')
        const tray = command.args.tray
        const slots = kobraXPrintSlots(input.facts.get().boxes).filter(
          ({ amsIndex, slot }) =>
            amsIndex === tray && slot.remainingPercent !== 0,
        )
        return slots.length === 1
          ? ace.feed(slots[0]!.slot.index, call, slots[0]!.boxId)
          : refusedLocally('unknown-slot')
      }
      case 'unload_filament': {
        const loaded = input.facts
          .get()
          .boxes.filter((box) => box.loadedSlot >= 0)
        return loaded.length === 1
          ? ace.retract(call, loaded[0]!.id)
          : refusedLocally('loaded-slot-unknown')
      }
      default:
        return refusedLocally('unsupported-action')
    }
  }

  return Object.freeze({
    ...actions,
    ace,
    files,
    execute,
    /** What a farm page may offer for this printer. Never part of the status snapshot. */
    advertised: () => KOBRA_X_CONTROLS,
  })
}
export type KobraXControl = ReturnType<typeof createKobraXControl>
