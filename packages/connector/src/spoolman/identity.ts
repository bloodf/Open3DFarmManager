// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Adapted from netprinters.py: _tag_ids, spool_tags, match_spool.
import type { z } from 'zod'
import type { SpoolmanSpool } from './read.ts'

type Spool = z.infer<typeof SpoolmanSpool>

export function spoolTagIds(value: unknown): Set<string> {
  const out = new Set<string>()
  function collect(value: unknown, depth: number): void {
    if (depth > 8) return
    if (Array.isArray(value)) {
      for (const item of value) collect(item, depth + 1)
      return
    }
    if (value !== null && typeof value === 'object') {
      if ('uid' in value && value.uid) collect(value.uid, depth + 1)
      else if ('id' in value) collect(value.id, depth + 1)
      return
    }
    if (typeof value !== 'string' && typeof value !== 'number') return
    let text = String(value).trim()
    if (text.startsWith('"') || text.startsWith('[')) {
      try {
        const loaded: unknown = JSON.parse(text)
        if (typeof loaded === 'string' || Array.isArray(loaded)) {
          collect(loaded, depth + 1)
          return
        }
      } catch {
        // Bare, quoted chip IDs are also accepted by the source.
      }
    }
    for (const part of text.split(/[,;|\n]/)) {
      text = part.replace(/[\s:\-"]/g, '').toUpperCase()
      if (/^[0-9A-F]{8,}$/.test(text) && /[1-9A-F]/.test(text)) out.add(text)
    }
  }
  collect(value, 0)
  return out
}

function spoolTags(spool: Spool): Set<string> {
  const primary = spoolTagIds(spool.extra.tag)
  if (primary.size) return primary
  return spoolTagIds([
    ...Object.values(spool.extra),
    ...Object.values(spool.filament.extra),
  ])
}

/** Explicit live identity wins; ambiguous or archived RFID identities stay unresolved. */
export function matchSpoolIdentity(
  tray: { spoolId?: number | null; tag_uid?: unknown; tray_uuid?: unknown },
  inventory: readonly Spool[],
): Spool | undefined {
  const active = inventory.filter((spool) => !spool.archived)
  const explicit = active.find((spool) => spool.id === tray.spoolId)
  if (explicit) return explicit
  const tags = spoolTagIds([tray.tag_uid, tray.tray_uuid])
  const matches = active.filter((spool) =>
    [...spoolTags(spool)].some((tag) => tags.has(tag)),
  )
  return matches.length === 1 ? matches[0] : undefined
}
