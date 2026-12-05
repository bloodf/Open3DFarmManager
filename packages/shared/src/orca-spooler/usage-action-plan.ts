// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

export type UsageActionPlan =
  | {
      readonly kind: 'mode'
      readonly mode: 'ask' | 'auto' | 'off'
      readonly sync: true
    }
  | {
      readonly kind: 'book'
      readonly run: string
      readonly rows: JsonValue | undefined
      readonly checkStale: true
    }
  | { readonly kind: 'undo'; readonly run: string }
  | {
      readonly kind: 'resolve'
      readonly run: string
      readonly slot: JsonValue | undefined
      readonly outcome: JsonValue | undefined
    }
  | { readonly kind: 'none' }

// Python's str() is used on a truthy run value, including container values.
function pythonString(value: JsonValue, nested = false): string {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') {
    if (!nested) return value
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
    return (
      quote +
      value
        .replaceAll('\\', '\\\\')
        .replaceAll(quote, `\\${quote}`)
        .replaceAll('\n', '\\n')
        .replaceAll('\r', '\\r')
        .replaceAll('\t', '\\t') +
      quote
    )
  }
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value))
    return `[${value.map((item) => pythonString(item, true)).join(', ')}]`
  return `{${Object.entries(value)
    .map(
      ([key, item]) =>
        `${pythonString(key, true)}: ${pythonString(item, true)}`,
    )
    .join(', ')}}`
}

function runString(value: JsonValue | undefined): string {
  if (
    value === undefined ||
    value === null ||
    value === false ||
    value === 0 ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  )
    return ''
  return pythonString(value)
}

/** Describe the upstream dispatch; callers execute effects and then refresh usage state. */
export function planUsageAction(
  data: Readonly<Record<string, JsonValue | undefined>>,
): UsageActionPlan {
  switch (data.type) {
    case 'usage_mode':
      return {
        kind: 'mode',
        mode: data.mode === 'auto' || data.mode === 'off' ? data.mode : 'ask',
        sync: true,
      }
    case 'usage_book':
      return {
        kind: 'book',
        run: runString(data.run),
        rows: data.rows,
        checkStale: true,
      }
    case 'usage_undo':
      return { kind: 'undo', run: runString(data.run) }
    case 'usage_resolve':
      return {
        kind: 'resolve',
        run: runString(data.run),
        slot: data.slot,
        outcome: data.outcome,
      }
    default:
      return { kind: 'none' }
  }
}

/** Select the notice after dispatch. The caller supplies translated upstream messages. */
export function usageActionNotice(
  result:
    | { readonly kind: 'ok'; readonly notice?: string }
    | { readonly kind: 'stale'; readonly notice: string }
    | { readonly kind: 'os_error'; readonly notice: string }
    | { readonly kind: 'not_sent'; readonly message: string },
): string {
  return result.kind === 'not_sent' ? result.message : (result.notice ?? '')
}
