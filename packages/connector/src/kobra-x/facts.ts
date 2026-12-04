// SPDX-License-Identifier: AGPL-3.0-or-later AND GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Adapted GPL-3.0-only portions; see third_party/orca-ports/orca-kobra-direct.

import { record } from './discovery.ts'
import { reportRefusal, type KobraXReport } from './requests.ts'

const preparing = new Set([
  'preheating',
  'updated',
  'init',
  'extfilbox_filament_feeding',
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
])

export function isKobraXPreparingPhase(phase: string) {
  return preparing.has(phase)
}

export function isKobraXActivePhase(phase: unknown): phase is string {
  return (
    typeof phase === 'string' &&
    (phase === 'printing' || phase === 'paused' || preparing.has(phase))
  )
}

export interface KobraXAceSlotFact {
  index: number
  materialType?: string
  /** Remaining material in percent, when the printer reports it. */
  remainingPercent?: number
  /** Nominal spool weight in grams, when the printer reports it. */
  weightGrams?: number
  colorHex?: string
}

export interface KobraXAceBoxFact {
  id: number
  autoFeed: boolean | undefined
  loadedSlot: number
  dryingActive: boolean
  slots: readonly KobraXAceSlotFact[]
}

export interface KobraXFacts {
  /** `info.state`: `busy` also covers homing and other non-print work. */
  infoState: 'free' | 'busy' | undefined
  /** A job is in preparation, printing or paused. */
  jobActive: boolean
  jobPhase: string | undefined
  taskId: string | undefined
  filename: string | undefined
  /** Support flags (`*_support`) from `info.features`. */
  features: Readonly<Record<string, boolean>>
  boxes: readonly KobraXAceBoxFact[]
  skippedObjects: readonly number[]
}

/** LAN print indices are distinct across the holder and ACE in a mixed report. */
export function kobraXPrintSlots(boxes: KobraXFacts['boxes']) {
  const hasHolder = boxes.some((box) => box.id === -1)
  const hasAce = boxes.some((box) => box.id >= 0)
  return boxes.flatMap((box) => {
    if (box.id < -1 || box.id > 3) return []
    const count = box.id === -1 && hasAce ? 3 : 4
    const offset = box.id < 0 ? 0 : box.id * 4 + (hasHolder ? 4 : 0)
    return box.slots
      .filter((slot) => slot.index >= 0 && slot.index < count)
      .map((slot) => ({ boxId: box.id, slot, amsIndex: offset + slot.index }))
  })
}

function nonnegative(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

function parseBoxes(
  value: unknown,
  previous: readonly KobraXAceBoxFact[],
): KobraXAceBoxFact[] | undefined {
  if (!Array.isArray(value)) return undefined
  const merged = new Map(previous.map((box) => [box.id, box]))
  for (const raw of value.slice(0, 5)) {
    const box = record(raw)
    if (
      typeof box.id !== 'number' ||
      !Number.isInteger(box.id) ||
      box.id < -1 ||
      box.id > 3
    )
      continue
    const old = merged.get(box.id)
    const slots = Array.isArray(box.slots) ? box.slots : []
    const drying = record(box.drying_status ?? box.drying_settings)
    const parsed: KobraXAceBoxFact = {
      id: box.id,
      autoFeed:
        typeof box.auto_feed === 'number'
          ? box.auto_feed !== 0
          : typeof box.auto_feed === 'boolean'
            ? box.auto_feed
            : old?.autoFeed,
      loadedSlot:
        typeof box.loaded_slot === 'number' && Number.isInteger(box.loaded_slot)
          ? box.loaded_slot
          : (old?.loadedSlot ?? -1),
      dryingActive:
        typeof drying.status === 'number'
          ? drying.status !== 0
          : (old?.dryingActive ?? false),
      slots: slots.slice(0, 4).map((rawSlot, slotPosition) => {
        const slot = record(rawSlot)
        const remaining = nonnegative(slot.consumables_percent)
        const weight = nonnegative(slot.weight)
        const rgb = slot.color
        return {
          index: Number.isInteger(slot.index)
            ? (slot.index as number)
            : slotPosition,
          ...(typeof slot.type === 'string'
            ? { materialType: slot.type.slice(0, 64) }
            : {}),
          ...(remaining !== undefined && remaining <= 100
            ? { remainingPercent: remaining }
            : {}),
          ...(weight !== undefined ? { weightGrams: weight } : {}),
          ...(Array.isArray(rgb) &&
          rgb.length === 3 &&
          rgb.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)
            ? {
                colorHex: Buffer.from([...(rgb as number[]), 255])
                  .toString('hex')
                  .toUpperCase(),
              }
            : {}),
        }
      }),
    }
    // kobra.py `_merge_slots` / `_merge_boxes`: omitted units and empty slot
    // lists are not evidence of removal. A shorter, indexed list edits slots.
    if (old && slots.length === 0) parsed.slots = old.slots
    else if (
      old &&
      slots.length < old.slots.length &&
      slots.every((rawSlot) => {
        const index = record(rawSlot).index
        return (
          typeof index === 'number' &&
          Number.isInteger(index) &&
          index >= 0 &&
          index < old.slots.length
        )
      })
    ) {
      const updated = [...old.slots]
      for (const slot of parsed.slots) {
        const at = updated.findIndex((known) => known.index === slot.index)
        updated[at < 0 ? slot.index : at] = slot
      }
      parsed.slots = updated
    }
    merged.set(parsed.id, parsed)
  }
  return [...merged.values()]
}

/** Live facts that gate control decisions. Reports are the only input; nothing is guessed. */
export function createKobraXFacts() {
  let facts: KobraXFacts = {
    infoState: undefined,
    jobActive: false,
    jobPhase: undefined,
    taskId: undefined,
    filename: undefined,
    features: {},
    boxes: [],
    skippedObjects: [],
  }
  const listeners = new Set<
    (next: KobraXFacts, previous: KobraXFacts) => void
  >()

  function report(input: KobraXReport) {
    if (reportRefusal(input) !== null) return
    if (input.type === 'print' && input.action === 'getSliceParam') return
    const { data } = input
    const previous = facts
    const next: { -readonly [K in keyof KobraXFacts]: KobraXFacts[K] } = {
      ...facts,
    }
    if (input.type === 'info' || input.type === 'status') {
      if (data.state === 'free' || data.state === 'busy')
        next.infoState = data.state
      if (data.state === 'free' && data.project == null) {
        next.jobActive = false
        next.jobPhase = undefined
        next.taskId = undefined
        next.filename = undefined
      }
      const project = record(data.project)
      if (Object.keys(project).length > 0 && data.state === 'busy') {
        next.jobActive = true
        if (typeof project.filename === 'string')
          next.filename = project.filename.slice(0, 255)
        if (typeof project.taskid === 'string') next.taskId = project.taskid
      }
      const features = record(data.features)
      if (Object.keys(features).length > 0)
        next.features = Object.freeze(
          Object.fromEntries(
            Object.entries(features)
              .filter(([, value]) => typeof value === 'boolean')
              .slice(0, 64),
          ) as Record<string, boolean>,
        )
      const boxes = parseBoxes(data.multi_color_box, facts.boxes)
      if (boxes) next.boxes = boxes
    }
    if (input.type === 'print') {
      const phase = input.state
      if (typeof data.filename === 'string')
        next.filename = (data.filename.split('/').at(-1) ?? '').slice(0, 255)
      if (typeof data.taskid === 'string') next.taskId = data.taskid
      if (typeof phase === 'string') {
        if (isKobraXActivePhase(phase)) {
          next.jobActive = true
          next.jobPhase = phase
        } else if (phase === 'finished' || phase === 'stoped') {
          next.jobActive = false
          next.jobPhase = phase
        }
      }
    }
    if (input.type === 'multiColorBox') {
      const boxes = parseBoxes(data.multi_color_box, facts.boxes)
      if (boxes) next.boxes = boxes
    }
    if (input.type === 'skip' && Array.isArray(data.skipped_objects))
      next.skippedObjects = data.skipped_objects.filter((id): id is number =>
        Number.isInteger(id),
      )
    facts = Object.freeze(next)
    for (const listener of [...listeners]) listener(facts, previous)
  }

  return {
    report,
    get: () => facts,
    subscribe(listener: (next: KobraXFacts, previous: KobraXFacts) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset() {
      facts = {
        infoState: undefined,
        jobActive: false,
        jobPhase: undefined,
        taskId: undefined,
        filename: undefined,
        features: {},
        boxes: [],
        skippedObjects: [],
      }
    },
  }
}
export type KobraXFactsTracker = ReturnType<typeof createKobraXFacts>
