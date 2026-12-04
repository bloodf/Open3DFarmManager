// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type PlateStatus = 'ok' | 'mixed' | 'barely' | 'short' | 'unknown'
export interface PlateCheck {
  slot: {
    preset: string
    vendor: string
    material: string
    colour: string
    n?: number
    grams?: number
    ams?: boolean
  }
  slots: readonly number[]
  need: number
  pool: number
  matches: number
  status: PlateStatus
  ams: boolean
  ids: readonly (string | number | null)[]
  name?: string
  have?: number
  worst?: number
  padded?: number
  margin?: number
  cost?: number | null
  total?: number
  spool_colour?: string | null
  dry?: { days: number | null } | null
  swap?: {
    id?: string | number | null
    remaining_weight: number
    location?: string | null
    filament?: {
      name?: string | null
      material?: string | null
      vendor?: { name?: string | null } | null
    } | null
  } | null
}
export interface PlateNoticeRecord {
  status: PlateStatus
  slots: readonly number[]
  spoolIds: readonly (string | number | null)[]
  label: string
  text: string
}
export type PlateNoticeResult =
  | {
      kind: 'notice'
      severity: 'warning' | 'info'
      source: string
      text: string
      records: PlateNoticeRecord[]
    }
  | { kind: 'empty'; source: string; records: [] }
  | { kind: 'refused'; reason: 'invalid-input' | 'limit' }

const MAX_GROUPS = 100
const MAX_SLOTS = 64
const MAX_TEXT = 256
const MAX_NOTICE = 4096
const statuses: readonly string[] = [
  'ok',
  'mixed',
  'barely',
  'short',
  'unknown',
]
const finite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const shortText = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_TEXT && !/[\x00-\x1f\x7f]/.test(v)
const id = (v: unknown): v is string | number | null =>
  v === null ||
  (shortText(v) && v.length > 0) ||
  (finite(v) && Number.isSafeInteger(v))
const join = (items: readonly string[]): string =>
  items.length < 2
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`

export function fmtGrams(grams: number): string {
  const value = grams + 1e-9
  return value >= 1000
    ? `${(value / 1000).toFixed(2).replace('.', ',')} kg`
    : `${value.toFixed(1).replace('.', ',')} g`
}

export function slotLabel(result: PlateCheck): string {
  const preset = result.slot.preset.split('@')[0]?.trim() ?? ''
  const named =
    preset ||
    [result.slot.vendor, result.slot.material].filter(Boolean).join(' ')
  const name =
    result.name || [named, result.slot.colour].filter(Boolean).join(' ')
  return `${result.slots.length === 1 ? 'slot' : 'slots'} ${join(result.slots.map(String))} (${name})`
}

export function fitText(text: string, limit: number): string {
  if (text.length <= limit) return text
  const sentences = text.split(/(?<=\.) /)
  for (let keep = sentences.length - 1; keep > 0; keep--) {
    const shown = sentences.slice(0, keep).join(' ')
    const note = ` (+${sentences.length - keep} mais; veja o registro)`
    if (shown.length + note.length <= limit) return shown + note
  }
  return text.slice(0, Math.max(0, limit - 1)) + '…'
}

function validCheck(value: unknown): value is PlateCheck {
  if (!record(value) || !record(value.slot)) return false
  const s = value.slot
  if (![s.preset, s.vendor, s.material, s.colour].every(shortText)) return false
  if (
    !Array.isArray(value.slots) ||
    value.slots.length === 0 ||
    value.slots.length > MAX_SLOTS ||
    !value.slots.every(
      (n: unknown) => finite(n) && Number.isSafeInteger(n) && n > 0,
    )
  )
    return false
  if (
    !finite(value.need) ||
    !finite(value.pool) ||
    !Number.isSafeInteger(value.pool) ||
    value.pool < 1 ||
    !finite(value.matches) ||
    !Number.isSafeInteger(value.matches) ||
    typeof value.ams !== 'boolean' ||
    typeof value.status !== 'string' ||
    !statuses.includes(value.status)
  )
    return false
  if (
    !Array.isArray(value.ids) ||
    value.ids.length > MAX_SLOTS ||
    !value.ids.every(id) ||
    value.ids.length !== value.matches
  )
    return false
  if (value.name !== undefined && !shortText(value.name)) return false
  if ((value.status === 'unknown') !== (value.matches === 0)) return false
  if (
    value.status !== 'unknown' &&
    ![value.have, value.worst, value.padded, value.margin].every(finite)
  )
    return false
  if (
    value.dry != null &&
    (!record(value.dry) || (value.dry.days !== null && !finite(value.dry.days)))
  )
    return false
  if (value.swap != null) {
    if (
      !record(value.swap) ||
      (value.swap.id !== undefined && !id(value.swap.id)) ||
      !finite(value.swap.remaining_weight) ||
      (value.swap.location != null && !shortText(value.swap.location))
    )
      return false
    const filament = value.swap.filament
    if (filament != null) {
      if (
        !record(filament) ||
        (filament.name != null && !shortText(filament.name)) ||
        (filament.material != null && !shortText(filament.material))
      )
        return false
      if (
        filament.vendor != null &&
        (!record(filament.vendor) ||
          (filament.vendor.name != null && !shortText(filament.vendor.name)))
      )
        return false
    }
  }
  return true
}

function detail(r: PlateCheck, source: string): string {
  const label = slotLabel(r)
  if (r.status === 'unknown')
    return `Nenhum carretel encontrado para ${label}; a quantidade não foi verificada.`
  const need = `${label} ${r.slots.length === 1 ? 'precisa' : 'precisam'} de ${fmtGrams(r.need)}${r.slots.length === 1 ? '' : ' no total'}`
  const count = Math.min(r.pool, r.matches)
  const supply =
    count === 1
      ? `o carretel tem ${fmtGrams(r.have ?? 0)}`
      : `os ${count} carretéis têm ${fmtGrams(r.have ?? 0)} no total`
  const tracked =
    r.matches < r.pool
      ? ` (apenas ${r.matches} de ${r.pool} carretéis correspondentes estão em ${source})`
      : ''
  if (r.status === 'mixed')
    return count === 1
      ? `${need}; entre ${r.matches} carretéis correspondentes, o mais cheio tem ${fmtGrams(r.have ?? 0)} e o mais vazio tem ${fmtGrams(r.worst ?? 0)}. Confira qual está carregado.`
      : `${need}; os ${count} mais cheios de ${r.matches} carretéis correspondentes têm ${fmtGrams(r.have ?? 0)} e os ${count} mais vazios têm ${fmtGrams(r.worst ?? 0)}. Confira quais estão carregados.`
  if (r.status === 'barely')
    return `${need} (${fmtGrams(r.padded ?? 0)} com margem de ${r.margin}%) e ${supply}${tracked}.`
  if (r.status === 'short') {
    const filament = r.swap?.filament
    const swapName =
      [filament?.vendor?.name, filament?.name || filament?.material]
        .filter(Boolean)
        .join(' ') || String(r.swap?.id ?? '?')
    const swap = r.swap
      ? ` Troque pelo carretel ${swapName}${r.swap.location ? ` (${r.swap.location})` : ''}, com ${fmtGrams(r.swap.remaining_weight)}.`
      : ''
    return `${need}, mas ${supply}${tracked}.${swap}`
  }
  return `${need}; ${supply}.`
}

/** Formats supplied check results only; it does not query inventory or send notices. */
export function plateReviewNotice(input: {
  source: string
  results: readonly PlateCheck[]
  cost?: string
  limit?: number
}): PlateNoticeResult {
  if (
    !record(input) ||
    !shortText(input.source) ||
    !input.source.trim() ||
    !Array.isArray(input.results) ||
    (input.cost !== undefined && !shortText(input.cost))
  )
    return { kind: 'refused', reason: 'invalid-input' }
  if (input.results.length > MAX_GROUPS)
    return { kind: 'refused', reason: 'limit' }
  const limit = input.limit ?? MAX_NOTICE
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_NOTICE)
    return { kind: 'refused', reason: 'limit' }
  if (!input.results.every(validCheck))
    return { kind: 'refused', reason: 'invalid-input' }
  if (input.results.length === 0)
    return { kind: 'empty', source: input.source, records: [] }
  const records = input.results.map((r) => ({
    status: r.status,
    slots: [...r.slots],
    spoolIds: [...r.ids],
    label: slotLabel(r),
    text: detail(r, input.source),
  }))
  const warning = input.results.some((r) =>
    ['short', 'mixed', 'barely'].includes(r.status),
  )
  const priority: PlateStatus[] = ['short', 'mixed', 'barely', 'ok', 'unknown']
  const primary = priority.find((status) =>
    input.results.some((r) => r.status === status),
  )
  const ams = input.results.some((r) => r.ams)
  const heading =
    primary === 'short'
      ? `Filamento insuficiente carregado${ams ? ' no AMS' : ''}.`
      : primary === 'mixed'
        ? `Pode haver filamento insuficiente carregado${ams ? ' no AMS' : ''}.`
        : primary === 'barely'
          ? 'Filamento apenas suficiente.'
          : primary === 'ok'
            ? 'Quantidade suficiente.'
            : ''
  const selected = warning
    ? records.filter((r) => ['short', 'mixed', 'barely'].includes(r.status))
    : records
  const sorted = [...selected].sort(
    (a, b) => priority.indexOf(a.status) - priority.indexOf(b.status),
  )
  const dry = input.results.flatMap((r) =>
    r.dry
      ? [
          `${slotLabel(r)} ${r.dry.days === null ? 'não tem data de secagem' : `foi seco há ${r.dry.days} ${r.dry.days === 1 ? 'dia' : 'dias'}`}.`,
        ]
      : [],
  )
  const fine = sorted.filter((r) => r.status === 'ok')
  const stock =
    !warning && fine.length > 3
      ? [
          `Quantidade suficiente para slots ${join(
            fine
              .flatMap((r) => r.slots)
              .sort((a, b) => a - b)
              .map(String),
          )}.`,
          ...sorted.filter((r) => r.status !== 'ok').map((r) => r.text),
        ]
      : sorted.map((r) => {
          if (r.status === 'mixed' && primary === 'short')
            return `Confira também: ${r.text}`
          if (
            r.status === 'barely' &&
            (primary === 'short' || primary === 'mixed')
          )
            return `Também há quantidade apenas suficiente: ${r.text}`
          return r.text
        })
  const text = [
    'Spooler:',
    !warning && fine.length > 3 ? '' : heading,
    ...stock,
    ...dry,
    input.cost ?? '',
  ]
    .filter(Boolean)
    .join(' ')
  return {
    kind: 'notice',
    severity: warning ? 'warning' : 'info',
    source: input.source,
    text: fitText(text, limit),
    records,
  }
}
