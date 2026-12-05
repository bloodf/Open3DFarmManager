// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/filament_profiles.py
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

type Id = string | number
export type PrinterPreset = {
  target: string
  label?: string | null
  hosts?: readonly string[] | null
}
export type ConfiguredPrinter = {
  id: Id
  ip?: string | null
  units?: readonly { slots?: readonly (Id | null)[] | null }[] | null
}
export type LivePrinter = {
  id: Id
  units?: readonly { trays?: readonly { spool?: Id | null }[] | null }[] | null
  ext?: { spool?: Id | null } | null
}
export type Spool = {
  id?: Id | null
  extra?: { use_with?: unknown } | null
  archived?: unknown
  filament?: Filament | null
}
export type Filament = { id?: Id | null; [key: string]: unknown }

function host(address: string | null | undefined): string {
  const text = (address || '').trim()
  try {
    return new URL(
      text.includes('://') ? text : `http://${text}`,
    ).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export function loadedTargets(
  printers: readonly PrinterPreset[],
  sliceMap: Readonly<Record<string, Id>>,
  configured: readonly ConfiguredPrinter[],
  live: readonly LivePrinter[],
): Map<string, Set<string>> {
  const byHost = new Map<string, string>()
  for (const p of printers)
    for (const h of p.hosts || []) {
      const key = host(h)
      if (key) byHost.set(key, p.target)
    }
  const only = printers.length === 1 ? printers[0]!.target : ''
  const known = new Set(printers.map((p) => p.target))
  const picked = new Map<Id, Set<string>>()
  for (const [preset, id] of Object.entries(sliceMap))
    if (known.has(preset)) {
      const targets = picked.get(id) || new Set<string>()
      targets.add(preset)
      picked.set(id, targets)
    }
  const liveById = new Map(live.map((p) => [p.id, p]))
  const out = new Map<string, Set<string>>()
  for (const printer of configured) {
    const targets =
      picked.get(printer.id) ||
      new Set([byHost.get(host(printer.ip)) || only].filter(Boolean))
    if (!targets.size) continue
    const now = liveById.get(printer.id)
    const ids = [
      ...(printer.units || []).flatMap((u) => u.slots || []),
      ...(now?.units || []).flatMap((u) => (u.trays || []).map((t) => t.spool)),
      now?.ext?.spool,
    ]
    for (const id of ids)
      if (id !== null && id !== undefined && id !== '') {
        const key = String(id)
        const set = out.get(key) || new Set<string>()
        for (const target of targets) set.add(target)
        out.set(key, set)
      }
  }
  return out
}

export function useWith(
  spool: Spool,
  printers: readonly PrinterPreset[],
): string[] | null {
  let text = spool.extra?.use_with
  if (typeof text === 'string') {
    try {
      text = JSON.parse(text) as unknown
    } catch {
      /* Spoolman's form also accepts plain text. */
    }
  }
  if (typeof text === 'string' && text.trim().startsWith('[')) {
    try {
      text = JSON.parse(text) as unknown
    } catch {
      return null
    }
  }
  const items = typeof text === 'string' ? text.split(/[;,\n]/) : text
  if (!Array.isArray(items)) return null
  const key = (s: string) =>
    s
      .trim()
      .replace(/\s+/gu, ' ')
      .toLowerCase()
      .replace(/ß/g, 'ss')
      .replace(/ς/g, 'σ')
  const wanted = new Set(
    items
      .filter((i): i is string => typeof i === 'string' && !!i.trim())
      .map(key),
  )
  const found = printers
    .filter((p) => wanted.has(key(p.target)) || wanted.has(key(p.label || '')))
    .map((p) => p.target)
  return found.length ? found : null
}

export function spoolTargets(
  spool: Spool,
  printers: readonly PrinterPreset[],
  loaded: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const chosen = useWith(spool, printers)
  if (chosen !== null) return chosen
  const here = loaded.get(String(spool.id ?? 'None'))
  const found = printers.filter((p) => here?.has(p.target)).map((p) => p.target)
  return found.length ? found : printers.map((p) => p.target)
}

export function stockedFilaments(spools: readonly Spool[]): Filament[] {
  const seen = new Map<Id, Filament>()
  for (const spool of spools) {
    const filament = spool.filament
    if (
      !spool.archived &&
      filament &&
      filament.id != null &&
      !seen.has(filament.id)
    )
      seen.set(filament.id, filament)
  }
  return [...seen.entries()]
    .sort(([a], [b]) => {
      const x = String(a).padStart(12, '0'),
        y = String(b).padStart(12, '0')
      return x < y ? -1 : x > y ? 1 : 0
    })
    .map(([, filament]) => filament)
}
