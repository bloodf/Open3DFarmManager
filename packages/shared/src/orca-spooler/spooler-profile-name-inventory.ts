// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Pure adaptation of profile_names and spool_profile_names. Loaded targets are
 * supplied by the caller; this module does not inspect Orca, write presets, or
 * choose a preset. IDs are positive safe integers. Non-ASCII names are refused
 * because JavaScript lowercase is not Python Unicode casefold. */
type Filament = {
  id: number
  name?: string | null
  material?: string | null
  vendor?: { name?: string | null } | null
}
type Spool = {
  id: number
  archived?: boolean
  filament: Filament | null
  extra?: { use_with?: unknown } | null
}
type Printer = { target: string; label: string }
export type InventorySnapshot = {
  spools: readonly Spool[] | null
  printers: readonly Printer[] | null
  loaded: Readonly<Record<string, readonly string[]>> | null
}
type Entry = { filamentId: number; target: string; name: string }
type SpoolEntry = Entry & { spoolId: number }
export type InventoryResult =
  | { kind: 'ok'; profiles: Entry[]; spoolProfiles: SpoolEntry[] }
  | {
      kind: 'refused'
      reason: 'unavailable' | 'invalid' | 'limit' | 'unsupported'
    }

const maxRecords = 10000
const maxText = 4096
const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9+]/g, '')
const fold = (text: string) => text.toLowerCase()
function safeName(text: string): string {
  let name = Array.from(
    text
      .normalize('NFC')
      .replace(/[\x00-\x1f\u200b\\/:*?"<>|;@]/g, ' ')
      .replace(/\s+/gu, ' ')
      .replace(/^[ .]+|[ .]+$/g, ''),
  )
    .slice(0, 60)
    .join('')
    .replace(/^[ .]+|[ .]+$/g, '')
  if (/^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\..*)?$/i.test(name)) name = `_${name}`
  return name.replace(
    /secret|cert|conf/gi,
    (word) => `${word[0]}\u200b${word.slice(1)}`,
  )
}
function profileName(filament: Filament): string {
  const vendor = filament.vendor?.name?.trim() || ''
  let name = filament.name?.trim() || ''
  const material = filament.material?.trim() || ''
  if (material && !norm(name).includes(norm(material)))
    name = `${material} ${name}`.trim()
  if (vendor && !norm(name).includes(norm(vendor))) name = `${vendor} ${name}`
  return safeName(name) || `Spoolman filament ${filament.id}`
}
function useWith(spool: Spool, printers: readonly Printer[]): string[] | null {
  let items = spool.extra?.use_with
  if (typeof items === 'string') {
    try {
      items = JSON.parse(items)
    } catch {
      /* source accepts plain text */
    }
  }
  if (typeof items === 'string' && items.trim().startsWith('[')) {
    try {
      items = JSON.parse(items)
    } catch {
      items = null
    }
  }
  if (typeof items === 'string') items = items.split(/[;,\n]/)
  if (!Array.isArray(items)) return null
  const key = (text: string) => fold(text.trim().replace(/\s+/gu, ' '))
  const wanted = new Set(
    items
      .filter(
        (item): item is string => typeof item === 'string' && !!item.trim(),
      )
      .map(key),
  )
  const found = printers
    .filter((p) => wanted.has(key(p.target)) || wanted.has(key(p.label)))
    .map((p) => p.target)
  return found.length ? found : null
}
const id = (value: number) => Number.isSafeInteger(value) && value > 0
const bounded = (value: string | null | undefined) =>
  value == null || (typeof value === 'string' && value.length <= maxText)
export function profileNameInventory(
  snapshot: InventorySnapshot | null | undefined,
): InventoryResult {
  if (snapshot == null) return { kind: 'refused', reason: 'unavailable' }
  const { spools, printers, loaded } = snapshot
  if (spools == null || printers == null || loaded == null)
    return { kind: 'refused', reason: 'unavailable' }
  if (
    !Array.isArray(spools) ||
    !Array.isArray(printers) ||
    typeof loaded !== 'object' ||
    Array.isArray(loaded)
  )
    return { kind: 'refused', reason: 'invalid' }
  if (
    spools.length > maxRecords ||
    printers.length > maxRecords ||
    spools.length * printers.length > maxRecords ||
    Object.keys(loaded).length > maxRecords
  )
    return { kind: 'refused', reason: 'limit' }
  // Bound the total data examined, including expanded Use-with arrays and
  // loaded target lists, before validating or selecting individual entries.
  let work = 0
  for (const spool of spools) {
    const value = spool?.extra?.use_with
    if (typeof value === 'string') work += value.length
    else if (Array.isArray(value)) {
      work += value.length
      if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
      for (const item of value) {
        if (typeof item === 'string') work += item.length
        if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
      }
    }
    if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
  }
  for (const [key, targets] of Object.entries(loaded)) {
    if (key.length > maxText) return { kind: 'refused', reason: 'invalid' }
    work += key.length
    if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
    if (!Array.isArray(targets)) continue
    work += targets.length
    if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
    for (const target of targets) {
      if (typeof target === 'string') work += target.length
      if (work > maxRecords) return { kind: 'refused', reason: 'limit' }
    }
  }
  if (
    printers.some(
      (p) =>
        !p ||
        typeof p.target !== 'string' ||
        !p.target ||
        !bounded(p.target) ||
        typeof p.label !== 'string' ||
        !bounded(p.label),
    ) ||
    spools.some(
      (s) =>
        !s ||
        !id(s.id) ||
        (s.archived !== undefined && typeof s.archived !== 'boolean') ||
        (s.filament !== null &&
          (!s.filament ||
            !id(s.filament.id) ||
            !bounded(s.filament.name) ||
            !bounded(s.filament.material) ||
            (s.filament.vendor != null &&
              (typeof s.filament.vendor !== 'object' ||
                Array.isArray(s.filament.vendor))) ||
            !bounded(s.filament.vendor?.name))) ||
        (s.extra != null &&
          (typeof s.extra !== 'object' || Array.isArray(s.extra))) ||
        (typeof s.extra?.use_with === 'string' && !bounded(s.extra.use_with)) ||
        (Array.isArray(s.extra?.use_with) &&
          (s.extra.use_with.length > maxRecords ||
            s.extra.use_with.some(
              (v: unknown) => typeof v === 'string' && !bounded(v),
            ))),
    ) ||
    Object.values(loaded).some(
      (v) =>
        !Array.isArray(v) ||
        v.length > maxRecords ||
        v.some((t) => typeof t !== 'string' || !bounded(t)),
    )
  )
    return { kind: 'refused', reason: 'invalid' }
  // The source uses Unicode casefold. Refuse inputs beyond the subset for
  // which lowercase has identical comparison semantics, including JSON escapes.
  const ascii = (value: string) => /^[\x00-\x7f]*$/.test(value)
  const useWithAscii = (value: unknown): boolean => {
    if (typeof value === 'string') {
      if (!ascii(value) || /\\u[0-9a-f]{4}/i.test(value)) return false
      return true
    }
    return (
      !Array.isArray(value) ||
      value.every((v: unknown) => typeof v !== 'string' || ascii(v))
    )
  }
  if (
    printers.some((p) => !ascii(p.target) || !ascii(p.label)) ||
    spools.some(
      (s) =>
        !ascii(s.filament?.name || '') ||
        !ascii(s.filament?.material || '') ||
        !ascii(s.filament?.vendor?.name || '') ||
        !useWithAscii(s.extra?.use_with),
    ) ||
    Object.entries(loaded).some(
      ([key, targets]) =>
        !ascii(key) || targets.some((target) => !ascii(target)),
    )
  )
    return { kind: 'refused', reason: 'unsupported' }
  const active = spools.filter((s) => !s.archived && s.filament !== null)
  const stocked = new Map<number, Filament>()
  for (const spool of active)
    if (spool.filament && !stocked.has(spool.filament.id))
      stocked.set(spool.filament.id, spool.filament)
  const filaments = [...stocked.values()].sort((a, b) =>
    String(a.id)
      .padStart(12, '0')
      .localeCompare(String(b.id).padStart(12, '0')),
  )
  const profiles = new Map<string, Entry>(),
    spoolProfiles = new Map<string, SpoolEntry>(),
    taken = new Set<string>()
  const label = (p: Printer) =>
    Array.from(safeName(p.label)).slice(0, 30).join('').trim()
  for (const printer of printers)
    for (const filament of filaments) {
      let name = `${profileName(filament)} @${label(printer)}`
      if (taken.has(fold(name)))
        name = `${profileName(filament)} #${filament.id} @${label(printer)}`
      taken.add(fold(name))
      profiles.set(JSON.stringify([filament.id, printer.target]), {
        filamentId: filament.id,
        target: printer.target,
        name,
      })
    }
  for (const spool of [...active].sort((a, b) =>
    String(a.id)
      .padStart(12, '0')
      .localeCompare(String(b.id).padStart(12, '0')),
  )) {
    const filament = spool.filament
    if (!filament) continue
    const here = Object.hasOwn(loaded, String(spool.id))
      ? loaded[String(spool.id)] || []
      : []
    const targets =
      useWith(spool, printers) ||
      printers.filter((p) => here.includes(p.target)).map((p) => p.target)
    const selected = targets.length ? targets : printers.map((p) => p.target)
    for (const target of selected) {
      const printer = [...printers].reverse().find((p) => p.target === target)
      if (printer)
        spoolProfiles.set(JSON.stringify([filament.id, target, spool.id]), {
          filamentId: filament.id,
          target,
          spoolId: spool.id,
          name: `${profileName(filament)} #${spool.id} @${label(printer)}`,
        })
    }
  }
  return {
    kind: 'ok',
    profiles: [...profiles.values()],
    spoolProfiles: [...spoolProfiles.values()],
  }
}
