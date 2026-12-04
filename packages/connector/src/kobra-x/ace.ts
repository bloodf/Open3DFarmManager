import { record } from './discovery.ts'
import { parseKobraXAceBoxes } from './facts.ts'
import {
  runGated,
  type KobraXCall,
  type KobraXControlContext,
} from './context.ts'
import {
  refusedLocally,
  type KobraXOutcome,
  type KobraXReport,
} from './requests.ts'

/** Local safety bounds. The clean-room spec documents no drying limits. */
export const MIN_DRYING_CELSIUS = 35
export const MAX_DRYING_CELSIUS = 60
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
const text = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 64 &&
  !/[\u0000-\u001f\u007f]/.test(value)

function boxReport(report: KobraXReport, id: number) {
  const boxes = report.data.multi_color_box
  if (
    !Array.isArray(boxes) ||
    parseKobraXAceBoxes(boxes)?.length !== boxes.length
  )
    return undefined
  const matches = boxes
    .map(record)
    .filter(
      (box) =>
        box.id === id ||
        (boxes.length === 1 && box.id === undefined && id === 0),
    )
  return matches.length === 1 ? matches[0] : undefined
}

export function createKobraXAce(context: KobraXControlContext) {
  const boxId = (id?: number) => {
    const boxes = context.facts.get().boxes
    if (id === undefined) return boxes.length === 1 ? boxes[0]?.id : undefined
    return boxes.some((box) => box.id === id) ? id : undefined
  }
  return {
    feed(slot: number, call: KobraXCall, requestedId?: number) {
      const id = boxId(requestedId)
      if (!Number.isInteger(slot) || slot < 0) return refuse('invalid-value')
      if (id === undefined) return refuse('unknown-slot')
      return runGated(context, { action: 'ace-feed', slot, boxId: id }, call, {
        type: 'multiColorBox',
        action: 'feed',
        data: { id, index: slot },
        effect: (report) => boxReport(report, id)?.loaded_slot === slot,
      })
    },

    retract(call: KobraXCall, requestedId?: number) {
      const id = boxId(requestedId)
      if (id === undefined) return refuse('nothing-loaded')
      const slot = context.facts
        .get()
        .boxes.find((box) => box.id === id)?.loadedSlot
      return runGated(
        context,
        { action: 'ace-retract', slot, boxId: id },
        call,
        {
          type: 'multiColorBox',
          action: 'retract',
          data: { id, index: slot },
          effect: (report) => boxReport(report, id)?.loaded_slot === -1,
        },
      )
    },

    startDrying(
      input: { targetCelsius: number; minutes: number },
      call: KobraXCall,
      requestedId?: number,
    ) {
      const id = boxId(requestedId)
      if (id === undefined) return refuse('unknown-box')
      if (
        !Number.isInteger(input.targetCelsius) ||
        input.targetCelsius < MIN_DRYING_CELSIUS ||
        input.targetCelsius > MAX_DRYING_CELSIUS ||
        !Number.isInteger(input.minutes) ||
        input.minutes < 1 ||
        input.minutes > MAX_DRYING_MINUTES
      )
        return refuse('invalid-value')
      return runGated(context, { action: 'ace-dry-start', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'startDrying',
        data: {
          id,
          target_temp: input.targetCelsius,
          duration: input.minutes,
        },
        effect(report) {
          const drying = record(boxReport(report, id)?.drying_status)
          return (
            typeof drying.status === 'number' &&
            drying.status !== 0 &&
            drying.target_temp === input.targetCelsius
          )
        },
      })
    },

    stopDrying(call: KobraXCall, requestedId?: number) {
      const id = boxId(requestedId)
      if (id === undefined) return refuse('unknown-box')
      return runGated(context, { action: 'ace-dry-stop', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'stopDrying',
        data: { id },
        effect: (report) =>
          record(boxReport(report, id)?.drying_status).status === 0,
      })
    },

    setAutoFeed(enabled: boolean, call: KobraXCall, requestedId?: number) {
      const id = boxId(requestedId)
      if (id === undefined) return refuse('unknown-box')
      const value = enabled ? 1 : 0
      return runGated(context, { action: 'ace-auto-feed', boxId: id }, call, {
        type: 'multiColorBox',
        action: 'setAutoFeed',
        data: { id, auto_feed: value },
        effect: (report) => boxReport(report, id)?.auto_feed === value,
      })
    },

    editSlot(
      slot: number,
      edit: KobraXSlotEdit,
      call: KobraXCall,
      requestedId?: number,
    ) {
      const id = boxId(requestedId)
      if (id === undefined) return refuse('unknown-box')
      const known = context.facts
        .get()
        .boxes.find((box) => box.id === id)
        ?.slots.some((s) => s.index === slot)
      const fields: Record<string, unknown> = {}
      if (edit.brandName !== undefined) fields.brand_name = edit.brandName
      if (edit.materialName !== undefined)
        fields.material_name = edit.materialName
      if (edit.type !== undefined) fields.type = edit.type
      if (edit.color !== undefined) fields.color = [...edit.color]
      if (edit.weightGrams !== undefined) fields.weight = edit.weightGrams
      if (edit.remainingPercent !== undefined)
        fields.consumables_percent = edit.remainingPercent
      const valid =
        Object.keys(fields).length > 0 &&
        (fields.brand_name === undefined || text(fields.brand_name)) &&
        (fields.material_name === undefined || text(fields.material_name)) &&
        (fields.type === undefined || text(fields.type)) &&
        (edit.color === undefined ||
          (edit.color.length === 3 &&
            edit.color.every(
              (c) => Number.isInteger(c) && c >= 0 && c <= 255,
            ))) &&
        (edit.weightGrams === undefined ||
          (Number.isFinite(edit.weightGrams) &&
            edit.weightGrams > 0 &&
            edit.weightGrams <= 10_000)) &&
        (edit.remainingPercent === undefined ||
          (Number.isFinite(edit.remainingPercent) &&
            edit.remainingPercent >= 0 &&
            edit.remainingPercent <= 100))
      if (!Number.isInteger(slot) || !known) return refuse('unknown-slot')
      if (!valid) return refuse('invalid-value')
      return runGated(
        context,
        { action: 'ace-slot-edit', slot, boxId: id },
        call,
        {
          type: 'multiColorBox',
          action: 'editSlot',
          data: { id, index: slot, ...fields },
          effect(report) {
            const slots = boxReport(report, id)?.slots
            const target = Array.isArray(slots)
              ? record(slots.find((s) => record(s).index === slot))
              : {}
            return Object.entries(fields).every(([key, value]) =>
              Array.isArray(value)
                ? JSON.stringify(target[key]) === JSON.stringify(value)
                : target[key] === value,
            )
          },
        },
      )
    },
  }
}
