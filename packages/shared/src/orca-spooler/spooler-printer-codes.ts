// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Entries are ordered so unrelated sources and their values survive reconciliation. */
export type PrinterCodeEntry = readonly [key: string, code: string]
export type PrinterCodes = readonly PrinterCodeEntry[]
export type PrinterCodeResult =
  | { kind: 'ok'; codes: PrinterCodes }
  | { kind: 'refused'; reason: 'input-too-large' | 'unsupported-value' }

const MAX_TEXT = 262144
const MAX_ENTRIES = 4096
const MAX_FIELD = 4096

/** Python repr for bounded JSON values whose representation survives JSON.parse. */
function pythonRepr(
  value: unknown,
  depth: number,
  budget: { remaining: number },
): string | undefined {
  if (depth > 32 || --budget.remaining < 0) return undefined
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number')
    return Number.isSafeInteger(value) ? String(value) : undefined
  if (typeof value === 'string') {
    // Restrict nested strings to characters with unambiguous Python repr rules.
    if (/[^\x20-\x7e\n\r\t]/u.test(value)) return undefined
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
    let output = quote
    for (const char of value) {
      if (char === '\\' || char === quote) output += `\\${char}`
      else if (char === '\n') output += '\\n'
      else if (char === '\r') output += '\\r'
      else if (char === '\t') output += '\\t'
      else output += char
      if (output.length > MAX_FIELD) return undefined
    }
    return output + quote
  }
  if (Array.isArray(value)) {
    const items: string[] = []
    for (const item of value) {
      const rendered = pythonRepr(item, depth + 1, budget)
      if (rendered === undefined) return undefined
      items.push(rendered)
    }
    const result = `[${items.join(', ')}]`
    return result.length <= MAX_FIELD ? result : undefined
  }
  if (typeof value === 'object') {
    const items: string[] = []
    for (const [key, item] of Object.entries(value)) {
      // JSON.parse changes the order of integer-like object keys.
      if (/^(0|[1-9][0-9]*)$/u.test(key)) return undefined
      const name = pythonRepr(key, depth + 1, budget)
      const rendered = pythonRepr(item, depth + 1, budget)
      if (name === undefined || rendered === undefined) return undefined
      items.push(`${name}: ${rendered}`)
    }
    const result = `{${items.join(', ')}}`
    return result.length <= MAX_FIELD ? result : undefined
  }
  return undefined
}

/** An observation supplied by a caller. No filesystem access occurs here. */
export type CodeFileObservation =
  { kind: 'missing' | 'unreadable' } | { kind: 'text'; text: string }

/** Mirror read_codes when JSON values can be represented without ambiguity. */
export function readPrinterCodes(
  observation: CodeFileObservation,
): PrinterCodeResult {
  if (observation.kind !== 'text') return { kind: 'ok', codes: [] }
  if (observation.text.length > MAX_TEXT)
    return { kind: 'refused', reason: 'input-too-large' }
  let parsed: unknown
  try {
    parsed = JSON.parse(observation.text)
  } catch {
    return { kind: 'ok', codes: [] }
  }
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== 'object')
    return { kind: 'ok', codes: [] }
  // JSON.parse uses JavaScript's integer-key ordering; Python keeps source order.
  const values = new Map(Object.entries(parsed))
  const keys: string[] = []
  const seen = new Set<string>()
  let depth = 0
  let expectingKey = false
  for (let i = 0; i < observation.text.length; i++) {
    const char = observation.text[i]
    if (char === '"') {
      const start = i
      for (i++; i < observation.text.length; i++) {
        if (observation.text[i] === '\\') i++
        else if (observation.text[i] === '"') break
      }
      if (depth === 1 && expectingKey) {
        const key: unknown = JSON.parse(observation.text.slice(start, i + 1))
        if (typeof key === 'string' && !seen.has(key)) {
          keys.push(key)
          seen.add(key)
        }
        expectingKey = false
      }
    } else if (
      char === '-' ||
      (char !== undefined && char >= '0' && char <= '9')
    ) {
      const start = i
      while (
        i + 1 < observation.text.length &&
        /[0-9eE+\-.]/u.test(observation.text[i + 1] ?? '')
      )
        i++
      const token = observation.text.slice(start, i + 1)
      // JSON.parse loses float spelling and precision that Python preserves.
      if (/[.eE]/u.test(token) || !Number.isSafeInteger(Number(token)))
        return { kind: 'refused', reason: 'unsupported-value' }
    } else if (char === '{' || char === '[') {
      depth++
      if (depth === 1) expectingKey = true
    } else if (char === '}' || char === ']') depth--
    else if (char === ',' && depth === 1) expectingKey = true
  }
  const entries = keys.map((key) => [key, values.get(key)] as const)
  if (entries.length > MAX_ENTRIES)
    return { kind: 'refused', reason: 'input-too-large' }
  const codes: PrinterCodeEntry[] = []
  for (const [key, value] of entries) {
    if (key.length > MAX_FIELD)
      return { kind: 'refused', reason: 'input-too-large' }
    let code: string
    if (typeof value === 'string') code = value
    else if (value === null) code = 'None'
    else if (typeof value === 'boolean') code = value ? 'True' : 'False'
    else {
      const rendered = pythonRepr(value, 0, { remaining: MAX_ENTRIES })
      if (rendered === undefined)
        return { kind: 'refused', reason: 'unsupported-value' }
      code = rendered
    }
    if (code.length > MAX_FIELD)
      return { kind: 'refused', reason: 'input-too-large' }
    codes.push([key, code])
  }
  return { kind: 'ok', codes }
}

export type ConfiguredPrinter = {
  readonly id: string
  readonly type?: string
  readonly ip?: string
}
export type PrinterCodeUpdate =
  | { kind: 'updated'; codes: PrinterCodes }
  | { kind: 'unknown-printer'; codes: PrinterCodes }
  | { kind: 'refused'; reason: 'input-too-large' | 'duplicate-key' }

function valid(
  codes: PrinterCodes,
  source: string,
  printers: readonly ConfiguredPrinter[],
): PrinterCodeUpdate | undefined {
  if (
    source.length > MAX_FIELD ||
    printers.length > MAX_ENTRIES ||
    codes.length > MAX_ENTRIES ||
    printers.some(
      (p) =>
        p.id.length > MAX_FIELD ||
        (p.type?.length ?? 0) > MAX_FIELD ||
        (p.ip?.length ?? 0) > MAX_FIELD,
    ) ||
    codes.some(
      ([key, code]) => key.length > MAX_FIELD || code.length > MAX_FIELD,
    )
  ) {
    return { kind: 'refused', reason: 'input-too-large' }
  }
  if (new Set(codes.map(([key]) => key)).size !== codes.length)
    return { kind: 'refused', reason: 'duplicate-key' }
  return undefined
}

/** Computes the next state; callers own persistence and must keep credentials private. */
export function savePrinterCode(input: {
  readonly codes: PrinterCodes
  readonly source: string
  readonly printers: readonly ConfiguredPrinter[]
  readonly printerId: string
  readonly code: string
}): PrinterCodeUpdate {
  const invalid = valid(input.codes, input.source, input.printers)
  if (invalid) return invalid
  if (input.printerId.length > MAX_FIELD || input.code.length > MAX_FIELD)
    return { kind: 'refused', reason: 'input-too-large' }
  const id = Array.from(input.printerId).slice(0, 32).join('')
  const printer = input.printers.find((p) => p.id === id)
  if (!printer) return { kind: 'unknown-printer', codes: input.codes }
  const net = printer.type === 'prusalink' || printer.type === 'octoprint'
  const whitespace = /[\s\u0085\u001c-\u001f]/gu
  const normalized = Array.from(
    net
      ? input.code.replace(
          /^[\s\u0085\u001c-\u001f]+|[\s\u0085\u001c-\u001f]+$/gu,
          '',
        )
      : input.code.replace(whitespace, ''),
  )
    .slice(0, net ? 128 : 32)
    .join('')
  const key = `${input.source}:${id}`
  if (key.length > MAX_FIELD)
    return { kind: 'refused', reason: 'input-too-large' }
  const codes = input.codes.map(([k, v]): PrinterCodeEntry => [
    k,
    k === key && normalized ? normalized : v,
  ])
  const exists = codes.some(([k]) => k === key)
  if (!normalized)
    return { kind: 'updated', codes: codes.filter(([k]) => k !== key) }
  if (!exists) {
    if (codes.length === MAX_ENTRIES)
      return { kind: 'refused', reason: 'input-too-large' }
    codes.push([key, normalized])
  }
  return { kind: 'updated', codes }
}

/** Preserve auto-discovered entries while the live source has not been read. */
export function prunePrinterCodes(input: {
  readonly codes: PrinterCodes
  readonly source: string
  readonly printers: readonly ConfiguredPrinter[]
  readonly autoPrintersRead: boolean
}): PrinterCodeUpdate {
  const invalid = valid(input.codes, input.source, input.printers)
  if (invalid) return invalid
  const prefix = `${input.source}:`
  const mine = new Set(
    input.printers.filter((p) => p.ip).map((p) => `${prefix}${p.id}`),
  )
  return {
    kind: 'updated',
    codes: input.codes.filter(
      ([key]) =>
        !key.startsWith(prefix) ||
        mine.has(key) ||
        (!input.autoPrintersRead && key.startsWith(`${prefix}auto-`)),
    ),
  }
}

/** Produces JSON only; writing it with private permissions is the caller's responsibility. */
export function writePrinterCodes(
  codes: PrinterCodes,
):
  | { kind: 'ok'; json: string }
  | { kind: 'refused'; reason: 'input-too-large' | 'duplicate-key' } {
  const invalid = valid(codes, '', [])
  if (invalid?.kind === 'refused') return invalid
  const json = `{${codes.map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(',')}}`
  return json.length > MAX_TEXT
    ? { kind: 'refused', reason: 'input-too-large' }
    : { kind: 'ok', json }
}
