// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { record } from './discovery.ts'
import { isKobraXJobAction } from './job-actions.ts'
import { reportRefusal, type KobraXReport } from './requests.ts'

const preparing = new Set([
  'preheating',
  'init',
  'updated',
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

export function parseKobraXAceBoxes(
  value: unknown,
): KobraXAceBoxFact[] | undefined {
  if (!Array.isArray(value)) return undefined
  if (
    value.length > 4 ||
    value.some((box) => !box || typeof box !== 'object' || Array.isArray(box))
  )
    return []
  const entries = value.slice(0, 4).map(record)
  const ids = entries.map((box) =>
    typeof box.id === 'number' &&
    Number.isInteger(box.id) &&
    box.id >= -1 &&
    box.id <= 3
      ? box.id
      : entries.length === 1 && box.id === undefined
        ? 0
        : undefined,
  )
  if (ids.some((id) => id === undefined) || new Set(ids).size !== ids.length)
    return []
  if (
    entries.some((box) => {
      if (box.slots === undefined) return false
      if (!Array.isArray(box.slots) || box.slots.length > 4) return true
      const indices = box.slots.map((slot) => {
        if (!slot || typeof slot !== 'object' || Array.isArray(slot))
          return undefined
        const index = record(slot).index
        return typeof index === 'number' &&
          Number.isInteger(index) &&
          index >= 0 &&
          index < 4
          ? index
          : undefined
      })
      return (
        indices.some((index) => index === undefined) ||
        new Set(indices).size !== indices.length
      )
    })
  )
    return []
  return entries.flatMap((box, position) => {
    const id = ids[position]
    if (
      id === undefined ||
      ids.filter((candidate) => candidate === id).length !== 1
    )
      return []
    const slots = Array.isArray(box.slots) ? box.slots : []
    const drying = record(box.drying_status)
    return [
      {
        id,
        autoFeed:
          typeof box.auto_feed === 'number'
            ? box.auto_feed !== 0
            : typeof box.auto_feed === 'boolean'
              ? box.auto_feed
              : undefined,
        loadedSlot: Number.isInteger(box.loaded_slot)
          ? (box.loaded_slot as number)
          : -1,
        dryingActive: typeof drying.status === 'number' && drying.status !== 0,
        slots: slots.map((rawSlot) => {
          const slot = record(rawSlot)
          const remaining = nonnegative(slot.consumables_percent)
          const weight = nonnegative(slot.weight)
          const rgb = slot.color
          return {
            index: slot.index as number,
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
      },
    ]
  })
}

/** Where the Connector sends uploads: its configured address and HTTP port. */
export interface KobraXUploadDestination {
  address: string
  httpPort: number
}

const UPLOAD_PATH = '/gcode_upload'

/**
 * The `s` token of an announced upload address, or undefined when the address
 * cannot be used. The address must name the configured host, HTTP port and
 * upload path with `http`, carry no credentials or fragment, and have a query
 * of exactly one `s`. Only the token is kept; the announced address itself is
 * never followed. Wire fact: bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
 * src/slic3r/Utils/KobraXSession.cpp, `Session::upload`.
 */
function parseUploadToken(
  announced: unknown,
  destination: KobraXUploadDestination | undefined,
): string | undefined {
  if (!destination) return undefined
  // The URL parser drops tabs and newlines, reads `\` as `/` and drops an
  // empty fragment, so they are refused first.
  if (
    typeof announced !== 'string' ||
    announced.length > 2048 ||
    /[\x00-\x20\x7f\\#]/.test(announced)
  )
    return undefined
  const url = URL.parse(announced)
  const configured = URL.parse(`http://${destination.address}`)
  if (
    !url ||
    !configured ||
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.hostname !== configured.hostname ||
    Number(url.port || 80) !== destination.httpPort ||
    url.pathname !== UPLOAD_PATH
  )
    return undefined
  return /^\?s=[A-Za-z0-9_-]{1,256}$/.test(url.search)
    ? url.search.slice(3)
    : undefined
}

/**
 * Live facts that gate control decisions. Reports are the only input;
 * nothing is guessed. Without an upload destination no upload token is held.
 */
export function createKobraXFacts(
  options: { upload?: KobraXUploadDestination } = {},
) {
  const destination = options.upload && { ...options.upload }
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
  // Kept out of `facts`, which is handed to observers: this is a credential.
  let uploadToken: string | undefined
  const listeners = new Set<
    (next: KobraXFacts, previous: KobraXFacts) => void
  >()

  /**
   * The upload address. A report without the field says nothing about it.
   * Only the reply to this session's open info query, answered with an
   * explicit success code (0 or 200), may set the token. The same reply
   * without one (missing, malformed or a refusal) fails closed and withdraws
   * it. Any other report can only take it away: an unusable or different
   * address withdraws it, the same address keeps it, and a refused one
   * carries no authority either way.
   */
  function announceUpload(
    input: KobraXReport,
    queryReply: boolean,
    refused: boolean,
  ) {
    if (input.type !== 'info' || !Object.hasOwn(input.data, 'urls')) return
    const { urls } = input.data
    const fields =
      urls && typeof urls === 'object' && !Array.isArray(urls)
        ? (urls as Record<string, unknown>)
        : undefined
    // Other `urls` entries without this field leave the token alone.
    if (fields && !Object.hasOwn(fields, 'fileUploadurl')) return
    if (queryReply) {
      uploadToken =
        !refused && (input.code === 0 || input.code === 200)
          ? parseUploadToken(fields?.fileUploadurl, destination)
          : undefined
      return
    }
    if (refused) return
    if (parseUploadToken(fields?.fileUploadurl, destination) !== uploadToken)
      uploadToken = undefined
  }

  /**
   * `infoQuery` is true only for the reply that carries the ID of this
   * session's open `info` query. Nothing else can set an upload token.
   */
  function report(input: KobraXReport, context: { infoQuery?: boolean } = {}) {
    const refused = reportRefusal(input) !== null
    announceUpload(
      input,
      context.infoQuery === true && input.action === 'report',
      refused,
    )
    if (refused) return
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
      if (Object.hasOwn(data, 'multi_color_box'))
        next.boxes = parseKobraXAceBoxes(data.multi_color_box) ?? []
    }
    if (input.type === 'print' && isKobraXJobAction(input.action)) {
      const phase = input.state
      if (typeof data.filename === 'string')
        next.filename = data.filename.slice(0, 255)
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
      if (Object.hasOwn(data, 'multi_color_box'))
        next.boxes = parseKobraXAceBoxes(data.multi_color_box) ?? []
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
    /** Token of this session's announced upload address. Never log it. */
    uploadToken: () => uploadToken,
    subscribe(listener: (next: KobraXFacts, previous: KobraXFacts) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset() {
      uploadToken = undefined
      facts = { ...facts, infoState: undefined, jobActive: false, boxes: [] }
    },
  }
}
export type KobraXFactsTracker = ReturnType<typeof createKobraXFacts>
