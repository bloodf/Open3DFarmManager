// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { rfidOffer, trayTag, type RfidPrinter } from './spooler-rfid-offers'

type RecordValue = Record<string, unknown>
type Skipped = Record<string, string[]>
const RFID_SKIP_MAX = 200

function record(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function truthy(value: unknown): boolean {
  if (!value) return false
  if (Array.isArray(value)) return value.length > 0
  if (record(value)) return Object.keys(value).length > 0
  return true
}

// trayTag owns normalization and validation; split first so every ID is retained.
function tagIds(value: unknown): Set<string> {
  const result = new Set<string>()
  function collect(input: unknown): void {
    for (let item of Array.isArray(input) ? input : [input]) {
      if (record(item)) item = truthy(item.uid) ? item.uid : item.id
      let text = truthy(item) ? String(item).trim() : ''
      if (text.startsWith('"') || text.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(text)
          if (Array.isArray(parsed)) {
            collect(parsed)
            continue
          }
          text = parsed === null ? 'None' : String(parsed)
        } catch {
          /* Upstream also accepts unquoted IDs. */
        }
      }
      for (const part of text.split(/[,;|\n]/)) {
        const tag = trayTag({ tray_uuid: part })
        if (tag) result.add(tag)
      }
    }
  }
  collect(value)
  return result
}

export function rfidSkipped(settings: unknown): Skipped {
  const raw = record(settings) ? settings.rfid_skip : undefined
  if (!record(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw)
      .filter((entry) => Array.isArray(entry[1]))
      .map(([pid, tags]) => [
        pid,
        (tags as unknown[]).filter(
          (tag): tag is string => typeof tag === 'string',
        ),
      ]),
  )
}

export function rfidSkippedCount(settings: unknown): number {
  return Object.values(rfidSkipped(settings)).reduce(
    (total, tags) => total + tags.length,
    0,
  )
}

// The returned patch is passed to the caller's settings update operation; null means invalid.
export function rfidSkip(
  settings: unknown,
  pid: unknown,
  tag: unknown,
): { rfid_skip: Skipped } | null {
  const tags = typeof tag === 'string' ? tagIds(tag) : new Set<string>()
  if (
    typeof pid !== 'string' ||
    !pid ||
    [...pid].length > 64 ||
    tags.size !== 1
  )
    return null
  const skipped = rfidSkipped(settings)
  const kept = [
    ...(Object.hasOwn(skipped, pid) ? skipped[pid]! : []).filter(
      (item) => !tags.has(item),
    ),
    ...tags,
  ].slice(-RFID_SKIP_MAX)
  return { rfid_skip: { ...skipped, [pid]: kept } }
}

export function rfidUnskip(): { rfid_skip: Skipped } {
  return { rfid_skip: {} }
}

function spoolTags(spool: RecordValue): Set<string> {
  const extra = record(spool.extra) ? spool.extra : {}
  const first = tagIds(extra.tag)
  if (first.size) return first
  const tags = tagIds(spool.tags)
  const filament = record(spool.filament) ? spool.filament : {}
  for (const holder of [spool, filament]) {
    if (record(holder.extra)) {
      for (const value of Object.values(holder.extra)) {
        for (const tag of tagIds(value)) tags.add(tag)
      }
    }
  }
  return tags
}

export interface RfidKnownInput {
  data: readonly unknown[]
  withArchived: boolean
  printers: readonly RfidPrinter[]
  settings: unknown
  // Called only when an unchecked tray needs archived tags; throws on read failure.
  archivedTags: () => ReadonlySet<string>
}

export interface RfidKnownResult {
  rfid_known: Set<string>
  rfid_checked: Set<string>
  archivedError: unknown | null
}

export function rfidKnown(input: RfidKnownInput): RfidKnownResult {
  const known = new Set<string>()
  for (const spool of input.data) {
    if (record(spool) && (input.withArchived || !truthy(spool.archived))) {
      for (const tag of spoolTags(spool)) known.add(tag)
    }
  }
  const skipped = rfidSkipped(input.settings)
  const wanted = new Set<string>()
  for (const printer of input.printers) {
    const trays: unknown[] = []
    for (const slots of printer.units.values())
      for (const tray of slots.values()) trays.push(tray)
    if (truthy(printer.ext)) trays.push(printer.ext)
    for (const tray of trays) {
      const offer = rfidOffer(tray, known)
      if (
        offer &&
        rfidOffer(
          tray,
          new Set(
            Object.hasOwn(skipped, printer.id) ? skipped[printer.id] : [],
          ),
        )
      )
        wanted.add(offer.tag)
    }
  }
  if (wanted.size && !input.withArchived) {
    try {
      for (const tag of input.archivedTags()) known.add(tag)
    } catch (error) {
      return {
        rfid_known: known,
        rfid_checked: new Set(),
        archivedError: error,
      }
    }
  }
  return { rfid_known: known, rfid_checked: wanted, archivedError: null }
}
