// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

/**
 * Pure decision for `load_json` and `_set_aside`. The caller supplies the
 * current file snapshot, the default, a timestamp and the sibling names; the
 * result is state plus planned effects. Nothing is read, renamed or written.
 */

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** What the caller observed for the settings file. */
export type SettingsFileSnapshot =
  | { kind: 'present'; bytes: Uint8Array }
  /** Size was read and is above the cap, so the bytes were not read. */
  | { kind: 'oversized'; byteLength: number }
  | { kind: 'missing' }
  | { kind: 'unreadable'; cause: 'denied' | 'io' }

export interface SettingsRecoveryInput {
  /** Base name only, such as `settings.json`. */
  fileName: string
  current: SettingsFileSnapshot
  defaultSnapshot: unknown
  /** Local time as `YYYYmmdd-HHMMSS`, like `time.strftime("%Y%m%d-%H%M%S")`. */
  stamp: string
  /** Names already present beside the file. */
  existingNames: readonly string[]
}

export type CorruptCause = 'too-large' | 'invalid-utf8' | 'invalid-json'

/** Planned only: the caller must rename and must not use the default if it fails. */
export interface SetAsideEffect {
  kind: 'set-aside'
  status: 'planned'
  from: string
  to: string
  onFailure: 'refuse-io'
}

export type SettingsRecoveryResult =
  | { kind: 'success'; state: 'valid'; settings: JsonValue; effects: [] }
  | { kind: 'success'; state: 'missing'; settings: JsonValue; effects: [] }
  | {
      kind: 'success'
      state: 'corrupt'
      cause: CorruptCause
      originalByteLength: number
      /** Usable only after the planned set-aside succeeds. */
      settings: JsonValue
      effects: [SetAsideEffect]
    }
  | { kind: 'refused'; reason: SettingsRecoveryRefusal; message: string }

export type SettingsRecoveryRefusal =
  | 'invalid-request'
  | 'invalid-file-name'
  | 'invalid-stamp'
  | 'invalid-existing-names'
  | 'invalid-default'
  | 'unreadable-denied'
  | 'unreadable-io'
  | 'parse-limit'
  | 'unsupported-value'

/** Same as STORE_LOAD_CAP (2 * 16 MiB) upstream. */
export const SETTINGS_LOAD_CAP = 2 * 16 * 1024 * 1024
/** Adapter limits; upstream relies on Python recursion and memory instead. */
export const SETTINGS_MAX_DEPTH = 512
export const SETTINGS_MAX_EXISTING_NAMES = 1024
export const SETTINGS_MAX_DEFAULT_NODES = 100_000
const maxNameLength = 255

/** Accessible pt-BR copy. It never includes paths or settings values. */
export const settingsRecoveryMessages: Readonly<
  Record<SettingsRecoveryRefusal, string>
> = {
  'invalid-request': 'Pedido de recuperação de configurações inválido.',
  'invalid-file-name': 'Nome do arquivo de configurações inválido.',
  'invalid-stamp': 'Horário de referência inválido para separar o arquivo.',
  'invalid-existing-names':
    'Lista de arquivos existentes inválida ou grande demais.',
  'invalid-default': 'As configurações padrão não são válidas.',
  'unreadable-denied':
    'Não foi possível ler as configurações: permissão negada. Nada foi alterado.',
  'unreadable-io':
    'Não foi possível ler as configurações por um erro de leitura. Nada foi alterado.',
  'parse-limit':
    'As configurações têm aninhamento profundo demais para análise segura. Nada foi alterado.',
  'unsupported-value':
    'As configurações contêm números que não podem ser mantidos com exatidão. Nada foi alterado.',
}

function refuse(reason: SettingsRecoveryRefusal): SettingsRecoveryResult {
  return { kind: 'refused', reason, message: settingsRecoveryMessages[reason] }
}

function isBaseName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= maxNameLength &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/\0]/.test(name)
  )
}

/** Deep copy of a JSON-compatible default, or null when it is not one. */
function cloneDefault(value: unknown): { value: JsonValue } | null {
  let nodes = 0
  const visit = (item: unknown, depth: number): { value: JsonValue } | null => {
    if (++nodes > SETTINGS_MAX_DEFAULT_NODES || depth > SETTINGS_MAX_DEPTH)
      return null
    if (item === null || typeof item === 'boolean' || typeof item === 'string')
      return { value: item }
    if (typeof item === 'number')
      return Number.isFinite(item) ? { value: item } : null
    if (Array.isArray(item)) {
      const out: JsonValue[] = []
      for (const entry of item) {
        const copy = visit(entry, depth + 1)
        if (!copy) return null
        out.push(copy.value)
      }
      return { value: out }
    }
    if (typeof item !== 'object') return null
    const proto: unknown = Object.getPrototypeOf(item)
    if (proto !== Object.prototype && proto !== null) return null
    const entries: [string, JsonValue][] = []
    for (const [key, entry] of Object.entries(item)) {
      const copy = visit(entry, depth + 1)
      if (!copy) return null
      entries.push([key, copy.value])
    }
    return { value: Object.fromEntries(entries) }
  }
  return visit(value, 0)
}

interface ScanReport {
  tooDeep: boolean
  inexactNumber: boolean
  /** NaN, Infinity and -Infinity ranges outside strings (Python accepts them). */
  pythonOnly: [number, number][]
}

const numberToken = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y

/** One bounded pass outside strings: depth, number exactness, Python-only tokens. */
function scan(text: string): ScanReport {
  const report: ScanReport = {
    tooDeep: false,
    inexactNumber: false,
    pythonOnly: [],
  }
  let depth = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '[' || c === '{') {
      if (++depth > SETTINGS_MAX_DEPTH) return { ...report, tooDeep: true }
    } else if (c === ']' || c === '}') depth--
    else if (
      text.startsWith('-Infinity', i) ||
      text.startsWith('Infinity', i)
    ) {
      const end = i + (c === '-' ? 9 : 8)
      report.pythonOnly.push([i, end])
      i = end - 1
    } else if (text.startsWith('NaN', i)) {
      report.pythonOnly.push([i, i + 3])
      i += 2
    } else if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) {
      numberToken.lastIndex = i
      const match = numberToken.exec(text)
      if (!match) continue
      const token = match[0]
      const parsed = Number(token)
      const integer = match[1] === undefined && match[2] === undefined
      if (
        !Number.isFinite(parsed) ||
        (integer && !Number.isSafeInteger(parsed))
      )
        report.inexactNumber = true
      i += token.length - 1
    }
  }
  return report
}

function parses(text: string): { value: JsonValue } | null {
  try {
    return { value: JSON.parse(text) as JsonValue }
  } catch {
    return null
  }
}

type ParseOutcome =
  | { kind: 'valid'; value: JsonValue }
  | { kind: 'corrupt'; cause: CorruptCause }
  | { kind: 'refused'; reason: 'parse-limit' | 'unsupported-value' }

function parseSettings(bytes: Uint8Array): ParseOutcome {
  if (bytes.byteLength > SETTINGS_LOAD_CAP)
    return { kind: 'corrupt', cause: 'too-large' }
  let text: string
  try {
    // ignoreBOM keeps U+FEFF, which then fails parsing as in Python's json.loads.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    )
  } catch {
    return { kind: 'corrupt', cause: 'invalid-utf8' }
  }
  const report = scan(text)
  if (report.tooDeep) return { kind: 'refused', reason: 'parse-limit' }
  const parsed = parses(text)
  if (parsed)
    return report.inexactNumber
      ? { kind: 'refused', reason: 'unsupported-value' }
      : { kind: 'valid', value: parsed.value }
  if (report.pythonOnly.length > 0) {
    let patched = ''
    let last = 0
    for (const [start, end] of report.pythonOnly) {
      patched += text.slice(last, start) + 'null'
      last = end
    }
    if (parses(patched + text.slice(last)))
      return { kind: 'refused', reason: 'unsupported-value' }
  }
  return { kind: 'corrupt', cause: 'invalid-json' }
}

/** `<name>.corrupt-<stamp>`, then `-1`, `-2`, ... until the name is free. */
function setAsideName(
  fileName: string,
  stamp: string,
  taken: ReadonlySet<string>,
): string {
  let target = `${fileName}.corrupt-${stamp}`
  for (let n = 1; taken.has(target); n++)
    target = `${fileName}.corrupt-${stamp}-${n}`
  return target
}

function validSnapshot(current: unknown): current is SettingsFileSnapshot {
  if (typeof current !== 'object' || current === null) return false
  const snapshot = current as Record<string, unknown>
  switch (snapshot.kind) {
    case 'present':
      return snapshot.bytes instanceof Uint8Array
    case 'oversized':
      return (
        Number.isSafeInteger(snapshot.byteLength) &&
        (snapshot.byteLength as number) > SETTINGS_LOAD_CAP
      )
    case 'missing':
      return true
    case 'unreadable':
      return snapshot.cause === 'denied' || snapshot.cause === 'io'
    default:
      return false
  }
}

/** Decides valid, missing, corrupt or refused from supplied snapshots only. */
export function decideSettingsRecovery(
  input: SettingsRecoveryInput,
): SettingsRecoveryResult {
  if (
    typeof input !== 'object' ||
    input === null ||
    !validSnapshot(input.current)
  )
    return refuse('invalid-request')
  if (!isBaseName(input.fileName)) return refuse('invalid-file-name')
  if (typeof input.stamp !== 'string' || !/^\d{8}-\d{6}$/.test(input.stamp))
    return refuse('invalid-stamp')
  if (
    !Array.isArray(input.existingNames) ||
    input.existingNames.length > SETTINGS_MAX_EXISTING_NAMES ||
    !input.existingNames.every(isBaseName)
  )
    return refuse('invalid-existing-names')
  const current = input.current
  if (current.kind === 'unreadable')
    return refuse(
      current.cause === 'denied' ? 'unreadable-denied' : 'unreadable-io',
    )
  const fallback = cloneDefault(input.defaultSnapshot)
  if (!fallback) return refuse('invalid-default')
  if (current.kind === 'missing')
    return {
      kind: 'success',
      state: 'missing',
      settings: fallback.value,
      effects: [],
    }
  const outcome: ParseOutcome =
    current.kind === 'oversized'
      ? { kind: 'corrupt', cause: 'too-large' }
      : parseSettings(current.bytes)
  if (outcome.kind === 'refused') return refuse(outcome.reason)
  if (outcome.kind === 'valid')
    return {
      kind: 'success',
      state: 'valid',
      settings: outcome.value,
      effects: [],
    }
  return {
    kind: 'success',
    state: 'corrupt',
    cause: outcome.cause,
    originalByteLength:
      current.kind === 'oversized'
        ? current.byteLength
        : current.bytes.byteLength,
    settings: fallback.value,
    effects: [
      {
        kind: 'set-aside',
        status: 'planned',
        from: input.fileName,
        to: setAsideName(
          input.fileName,
          input.stamp,
          new Set(input.existingNames),
        ),
        onFailure: 'refuse-io',
      },
    ],
  }
}
