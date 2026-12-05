// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// plugin/spooler/plate_check.py: sub_type_pick, loaded_spool_ids, swap_spool.

type Id = string | number
export interface SubstitutionSpool {
  id: Id
  filament?: { id?: Id | null; name?: string | null } | null
  archived?: boolean
  remaining_weight?: number | boolean | null
  used_weight?: number | null
  first_used?: string | null
  registered?: string | null
}
export interface LoadedSnapshot {
  source: string
  saved: readonly (Id | null)[]
  live: readonly (Id | null)[]
}

export function loadedSpoolIds(snapshot: LoadedSnapshot): Set<string> {
  return new Set(
    [
      ...snapshot.saved.filter((id) => id !== null && id !== '' && id !== 0),
      ...snapshot.live.filter((id) => id !== null),
    ].map(String),
  )
}

const subKey = (text: string) =>
  text
    .replace(/[\s_;="']+/g, ' ')
    .trim()
    .toLowerCase()
export function subTypePick<T extends SubstitutionSpool>(
  spools: readonly T[],
  sub: string | null,
): T[] {
  const key = subKey(sub ?? '')
  if (spools.length < 2 || !key) return [...spools]
  const same = spools.filter(
    (spool) =>
      subKey(
        (spool.filament?.name ?? '')
          .trim()
          .replace(/[\s;="']+/g, '_')
          .slice(0, 32),
      ) === key,
  )
  return same.length ? same : [...spools]
}

export function swapSpool<T extends SubstitutionSpool>(input: {
  source: string
  matches: readonly T[]
  spools: readonly T[]
  padded: number
  loaded: LoadedSnapshot
}):
  | { kind: 'selected'; spool: T }
  | { kind: 'refused'; reason: 'source_mismatch' | 'no_candidate' } {
  if (input.source !== input.loaded.source)
    return { kind: 'refused', reason: 'source_mismatch' }
  const fids = new Set(
    input.matches.map((s) => s.filament?.id).filter((id) => id != null),
  )
  const loaded = loadedSpoolIds(input.loaded)
  const groups = new Map<Id, T[]>()
  for (const spool of input.spools) {
    const fid = spool.filament?.id
    const left = spool.remaining_weight
    if (
      fid == null ||
      spool.archived ||
      (typeof left === 'number' && left <= 0) ||
      left === false
    )
      continue
    const group = groups.get(fid) ?? []
    group.push(spool)
    groups.set(fid, group)
  }
  const first = new Map<Id, Id>()
  for (const [fid, group] of groups) {
    const opened = group.filter((s) => s.first_used || (s.used_weight ?? 0) > 0)
    if (group.length > 1 && opened.length) {
      opened.sort(
        (a, b) =>
          (a.first_used || a.registered || '\uffff').localeCompare(
            b.first_used || b.registered || '\uffff',
          ) || compareIds(a.id, b.id),
      )
      const selected = opened[0]
      if (selected) first.set(fid, selected.id)
    }
  }
  const options = input.spools.filter((s) => {
    const weight =
      typeof s.remaining_weight === 'boolean'
        ? Number(s.remaining_weight)
        : s.remaining_weight
    return (
      s.filament?.id != null &&
      fids.has(s.filament.id) &&
      !s.archived &&
      !loaded.has(String(s.id)) &&
      typeof weight === 'number' &&
      weight >= input.padded
    )
  })
  options.sort(
    (a, b) =>
      Number(first.get(a.filament?.id ?? '') !== a.id) -
        Number(first.get(b.filament?.id ?? '') !== b.id) ||
      Number(a.remaining_weight) - Number(b.remaining_weight) ||
      compareIds(a.id, b.id),
  )
  return options[0]
    ? { kind: 'selected', spool: options[0] }
    : { kind: 'refused', reason: 'no_candidate' }
}
function compareIds(a: Id, b: Id): number {
  return typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a).localeCompare(String(b))
}
