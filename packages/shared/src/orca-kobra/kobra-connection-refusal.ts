// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

const MAX_TEXT = 4096
const MAX_VIEW = 65536

export type CertificateObservation = 'missing' | 'valid' | 'invalid'
export type TlsSelection =
  | { kind: 'selected'; source: 'saved' | 'bundled' }
  | { kind: 'no-certificate'; reason: 'missing' | 'bundled-invalid' }

/** Describe tls_from's fallback after certificate loading has been observed. */
export function selectKobraTls(input: {
  saved: CertificateObservation
  bundled: CertificateObservation
}): TlsSelection {
  if (input.saved === 'valid') return { kind: 'selected', source: 'saved' }
  if (input.bundled === 'valid') return { kind: 'selected', source: 'bundled' }
  return {
    kind: 'no-certificate',
    reason: input.bundled === 'invalid' ? 'bundled-invalid' : 'missing',
  }
}

export type RefusalResult =
  { kind: 'classified'; refused: boolean } | { kind: 'invalid-input' }

/** Match connection.refused, including its exact errno suffix convention. */
export function kobraConnectionRefused(text: unknown): RefusalResult {
  if (typeof text !== 'string' || text.length > MAX_TEXT)
    return { kind: 'invalid-input' }
  const lower = text.toLowerCase()
  return {
    kind: 'classified',
    refused:
      lower.includes('refused') ||
      ['errno 61]', 'errno 111]', 'errno 10061]'].some((value) =>
        lower.includes(value),
      ),
  }
}

export type KobraConnectionReason =
  | { kind: 'denied' }
  | { kind: 'http-refused'; host: string; origin: string }
  | { kind: 'other'; message: string }
  | { kind: 'invalid-input' }

/** Classify _explain without translating or rendering untrusted data as HTML. */
export function kobraConnectionReason(input: {
  host: string
  message: string
  code?: string
  permissionError?: boolean
  http?: boolean
  origin?: string
}): KobraConnectionReason {
  if (
    [input.host, input.message, input.code ?? '', input.origin ?? ''].some(
      (value) => typeof value !== 'string' || value.length > MAX_TEXT,
    )
  )
    return { kind: 'invalid-input' }
  if (input.code === 'denied' || input.permissionError)
    return { kind: 'denied' }
  const refusal = kobraConnectionRefused(input.message)
  if (input.http && refusal.kind === 'classified' && refusal.refused)
    return {
      kind: 'http-refused',
      host: input.host,
      origin: input.origin ?? '',
    }
  return { kind: 'other', message: input.message }
}

const preparing = new Set([
  'preheating',
  'auto_leveling',
  'checking',
  'updated',
  'init',
  'hotbed_heating',
  'nozzle_heating',
  'nozzle_cooling',
  'nozzle_cooling_off',
  'hotbed_cooling_off',
  'nozzle_purging',
  'nozzle_wiping',
  'frequency_sweeping',
  'z_offset_calibrating',
  'extfilbox_filament_feeding',
  'ace_filament_feeding',
  'ace_filament_unfeeding',
])
const printing = new Set([
  ...preparing,
  'printing',
  'resuming',
  'resumed',
  'stopping',
])
export type KobraViewState =
  | 'idle'
  | 'paused'
  | 'finished'
  | 'cancelled'
  | 'error'
  | 'offline'
  | 'printing'
  | 'busy'
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type KobraViewResult =
  | {
      kind: 'view'
      value: {
        [key: string]: JsonValue
        connected: boolean
        state: KobraViewState
        preparing: boolean
      }
    }
  | { kind: 'invalid-input' }

function boundedJson(root: unknown): boolean {
  const pending: unknown[] = [root]
  const seen = new Set<object>()
  let budget = MAX_VIEW
  while (pending.length) {
    const value = pending.pop()
    budget--
    if (budget < 0) return false
    if (value === null || typeof value === 'boolean') continue
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return false
      continue
    }
    if (typeof value === 'string') {
      budget -= value.length
      if (budget < 0) return false
      continue
    }
    if (typeof value !== 'object' || seen.has(value)) return false
    seen.add(value)
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      budget -= key.length + 1
      if (budget < 0) return false
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) return false
      pending.push(descriptor.value)
    }
  }
  return true
}

/** Snapshot already-folded state. Unknown JSON fields survive in the copied view. */
export function kobraConnectionView(input: {
  fields: { [key: string]: JsonValue }
  connected: boolean
  inJob: boolean
  errorEnd: boolean
}): KobraViewResult {
  let fields: { [key: string]: JsonValue }
  try {
    if (!boundedJson(input.fields)) return { kind: 'invalid-input' }
    const encoded = JSON.stringify(input.fields)
    if (!encoded || encoded.length > MAX_VIEW) return { kind: 'invalid-input' }
    const parsed: { [key: string]: JsonValue } = JSON.parse(encoded)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return { kind: 'invalid-input' }
    fields = parsed
  } catch {
    return { kind: 'invalid-input' }
  }
  const raw = fields.kobra_state
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_TEXT ||
    typeof input.connected !== 'boolean' ||
    typeof input.inJob !== 'boolean' ||
    typeof input.errorEnd !== 'boolean'
  )
    return { kind: 'invalid-input' }
  let state: KobraViewState
  if (!raw) state = 'busy'
  else if (raw === 'free') state = 'idle'
  else if (['pausing', 'paused', 'pause'].includes(raw)) state = 'paused'
  else if (raw === 'finished') state = 'finished'
  else if (raw === 'stoped' || raw === 'canceled') state = 'cancelled'
  else if (raw === 'failed') state = 'error'
  else if (raw === 'offline') state = 'offline'
  else state = printing.has(raw) ? 'printing' : 'busy'
  if (state === 'busy' && input.inJob) state = 'printing'
  else if (state === 'cancelled' && input.errorEnd) state = 'error'
  if (!input.connected) state = 'offline'
  return {
    kind: 'view',
    value: {
      ...fields,
      connected: input.connected,
      state,
      preparing:
        state === 'printing' &&
        (preparing.has(raw) ||
          (input.inJob && raw !== '' && !printing.has(raw))),
    },
  }
}
