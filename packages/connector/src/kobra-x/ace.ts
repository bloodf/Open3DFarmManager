import { record } from './discovery.ts'
import {
  prepareGated,
  runGated,
  type KobraXCall,
  type KobraXControlContext,
  type KobraXPrepared,
} from './context.ts'
import {
  refusedLocally,
  type KobraXOutcome,
  type KobraXReport,
} from './requests.ts'
// Wire payloads and report parsing come from the GPL-3.0-only helper ported
// from bloodf/kobracontrol (see its header). This wrapper keeps the gate, the
// single send and the Connector's own bounds.
import {
  aceBoxId,
  aceDrying,
  aceNumber,
  feedFilamentPayload,
  isAceUnitId,
  setAutoFeedPayload,
  setDryPayload,
  setInfoPayload,
  SOURCE_DRY_MIN_MINUTES,
} from './orca-ace.ts'

/**
 * Local safety bounds. The source accepts 30-80 °C and 10-1440 minutes
 * (`set_dry_payload`); the Connector keeps its stricter 35-60 °C and takes the
 * source's 10-minute minimum. A drying request must pass both.
 */
export const MIN_DRYING_CELSIUS = 35
export const MAX_DRYING_CELSIUS = 60
export const MIN_DRYING_MINUTES = SOURCE_DRY_MIN_MINUTES
export const MAX_DRYING_MINUTES = 24 * 60

export interface KobraXSlotEdit {
  brandName?: string
  materialName?: string
  type?: string
  /** RGB, each channel 0-255. */
  color?: readonly [number, number, number]
  weightGrams?: number
  remainingPercent?: number
}

const refuse = (reason: string) =>
  Promise.resolve<KobraXOutcome<never>>(refusedLocally(reason))
/** The same refusal, decided before anything is registered. */
const refusePrepared = (reason: string): KobraXPrepared<never> => ({
  kind: 'refused',
  outcome: refusedLocally(reason),
})
const text = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 64 &&
  !/[\u0000-\u001f\u007f]/.test(value)

/** The reported box with that id; a report of other boxes says nothing about it. */
function boxReport(report: KobraXReport, id: number) {
  const boxes = report.data.multi_color_box
  return Array.isArray(boxes)
    ? boxes.map(record).find((box) => aceBoxId(box) === id)
    : undefined
}

/**
 * True only when the box itself reports a drying status that reads as 0. The
 * helper defaults an absent or unreadable status to 0, which is not evidence
 * of a stop. The choice of drying object and the number rule stay its own.
 */
function reportsDryingStopped(box: Record<string, unknown>) {
  if (aceDrying(box) === undefined) return false
  const drying = record(box.drying_status ?? box.drying_settings)
  return aceNumber(drying.status, undefined) === 0
}

export function createKobraXAce(context: KobraXControlContext) {
  const boxes = () => context.facts.get().boxes
  /** The first ACE unit (box 0-3); the print head (-1) is not an ACE. */
  const aceId = () => boxes().find((box) => isAceUnitId(box.id))?.id
  const knownAce = (id: number | undefined): id is number =>
    isAceUnitId(id) && boxes().some((box) => box.id === id)

  return {
    feed(slot: number, call: KobraXCall, id = aceId() ?? boxes()[0]?.id ?? 0) {
      const data = feedFilamentPayload(id, slot, 1)
      if (!data) return refuse('invalid-value')
      return runGated(context, { action: 'ace-feed', slot, boxId: id }, call, {
        type: 'multiColorBox',
        action: 'feedFilament',
        data,
        effect: (report) =>
          aceNumber(boxReport(report, id)?.loaded_slot, -1) === slot,
      })
    },

    retract(call: KobraXCall, id = aceId() ?? boxes()[0]?.id ?? 0) {
      const slot = boxes().find((box) => box.id === id)?.loadedSlot
      const data =
        slot === undefined ? undefined : feedFilamentPayload(id, slot, 2)
      if (!data) return refuse('nothing-loaded')
      return runGated(
        context,
        { action: 'ace-retract', slot, boxId: id },
        call,
        {
          type: 'multiColorBox',
          action: 'feedFilament',
          data,
          // ace.py: a loaded_slot below 0 means nothing is loaded.
          effect: (report) => {
            const box = boxReport(report, id)
            return box !== undefined && aceNumber(box.loaded_slot, 0) < 0
          },
        },
      )
    },

    prepareFeed(
      slot: number,
      signal: AbortSignal | undefined,
      id = aceId() ?? boxes()[0]?.id ?? 0,
    ) {
      const data = feedFilamentPayload(id, slot, 1)
      if (!data) return refusePrepared('invalid-value')
      return prepareGated(
        context,
        { action: 'ace-feed', slot, boxId: id },
        signal,
        {
          type: 'multiColorBox',
          action: 'feedFilament',
          data,
          effect: (report) =>
            aceNumber(boxReport(report, id)?.loaded_slot, -1) === slot,
        },
      )
    },

    prepareRetract(
      signal: AbortSignal | undefined,
      id = aceId() ?? boxes()[0]?.id ?? 0,
    ) {
      const slot = boxes().find((box) => box.id === id)?.loadedSlot
      const data =
        slot === undefined ? undefined : feedFilamentPayload(id, slot, 2)
      if (!data) return refusePrepared('nothing-loaded')
      return prepareGated(
        context,
        { action: 'ace-retract', slot, boxId: id },
        signal,
        {
          type: 'multiColorBox',
          action: 'feedFilament',
          data,
          // ace.py: a loaded_slot below 0 means nothing is loaded.
          effect: (report) => {
            const box = boxReport(report, id)
            return box !== undefined && aceNumber(box.loaded_slot, 0) < 0
          },
        },
      )
    },

    startDrying(
      input: { targetCelsius: number; minutes: number },
      call: KobraXCall,
      id = aceId(),
    ) {
      if (!knownAce(id)) return refuse('unknown-box')
      if (
        !Number.isInteger(input.targetCelsius) ||
        input.targetCelsius < MIN_DRYING_CELSIUS ||
        input.targetCelsius > MAX_DRYING_CELSIUS ||
        !Number.isInteger(input.minutes) ||
        input.minutes < MIN_DRYING_MINUTES ||
        input.minutes > MAX_DRYING_MINUTES
      )
        return refuse('invalid-value')
      const data = setDryPayload([id], input.targetCelsius, input.minutes)
      if (!data) return refuse('invalid-value')
      return runGated(context, { action: 'ace-dry-start', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'setDry',
        data,
        effect(report) {
          const box = boxReport(report, id)
          const drying = box && aceDrying(box)
          return (
            drying !== undefined &&
            drying.status !== 0 &&
            drying.targetTemp === input.targetCelsius
          )
        },
      })
    },

    stopDrying(call: KobraXCall, id = aceId()) {
      if (!knownAce(id)) return refuse('unknown-box')
      const data = setDryPayload([id])
      if (!data) return refuse('invalid-value')
      return runGated(context, { action: 'ace-dry-stop', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'setDry',
        data,
        effect(report) {
          const box = boxReport(report, id)
          return box !== undefined && reportsDryingStopped(box)
        },
      })
    },

    setAutoFeed(enabled: boolean, call: KobraXCall, id = aceId()) {
      if (!knownAce(id)) return refuse('unknown-box')
      const data = setAutoFeedPayload(id, enabled)
      if (!data) return refuse('invalid-value')
      const value = enabled ? 1 : 0
      return runGated(context, { action: 'ace-auto-feed', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'setAutoFeed',
        data,
        effect: (report) =>
          aceNumber(boxReport(report, id)?.auto_feed, NaN) === value,
      })
    },

    /**
     * The reference edits a slot with `multiColorBox/setInfo`, carrying only
     * type and colour, on the `web` topic; it states that the printer ignores
     * it on the slicer topic. The Connector's transport publishes on the
     * slicer topic only, so a valid edit is refused with `needs-web-topic`
     * rather than sent where it would be ignored.
     */
    editSlot(
      slot: number,
      edit: KobraXSlotEdit,
      _call: KobraXCall,
      id = aceId(),
    ) {
      if (!knownAce(id)) return refuse('unknown-box')
      const known = boxes()
        .find((box) => box.id === id)
        ?.slots.some((s) => s.index === slot)
      if (!Number.isInteger(slot) || !known) return refuse('unknown-slot')
      if (
        edit.brandName !== undefined ||
        edit.materialName !== undefined ||
        edit.weightGrams !== undefined ||
        edit.remainingPercent !== undefined
      )
        return refuse('unsupported-field')
      const data =
        text(edit.type) && edit.color !== undefined
          ? setInfoPayload(id, slot, edit.type, edit.color)
          : undefined
      if (!data) return refuse('invalid-value')
      return refuse('needs-web-topic')
    },
  }
}
