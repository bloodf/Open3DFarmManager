// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type JsonRecord = { [key: string]: Json }
export type RfidUsageResult<T> =
  { kind: 'ok'; value: T } | { kind: 'refused'; reason: 'invalid' | 'limit' }
export interface RfidJobIdentity {
  task_id: string
  subtask_id: string
  gcode_start_time: string
  name: string
  file: string
}

const keys = ['task_id', 'subtask_id', 'gcode_start_time'] as const
const identityFields = [...keys, 'name', 'file'] as const
const refusal = (reason: 'invalid' | 'limit'): RfidUsageResult<never> => ({
  kind: 'refused',
  reason,
})

// Accept only bounded JSON data, without invoking getters or following cycles.
function validate(value: unknown): 'invalid' | 'limit' | null {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  const seen = new WeakSet<object>()
  let count = 0
  let chars = 0
  while (pending.length) {
    const item = pending.pop()
    if (!item) break
    if (++count > 4096 || item.depth > 8) return 'limit'
    const v = item.value
    if (typeof v === 'string') {
      chars += v.length
      if (v.length > 4096 || chars > 65536) return 'limit'
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'invalid'
    } else if (v === null || typeof v === 'boolean') {
      continue
    } else if (typeof v === 'object') {
      if (seen.has(v)) return 'invalid'
      seen.add(v)
      if (
        !Array.isArray(v) &&
        Object.getPrototypeOf(v) !== Object.prototype &&
        Object.getPrototypeOf(v) !== null
      )
        return 'invalid'
      if (Array.isArray(v) && v.length > 128) return 'limit'
      const entries = Object.keys(v)
      if (entries.length > 128) return 'limit'
      for (const key of entries) {
        chars += key.length
        if (key.length > 4096 || chars > 65536) return 'limit'
        const descriptor = Object.getOwnPropertyDescriptor(v, key)
        if (!descriptor || !('value' in descriptor)) return 'invalid'
        pending.push({ value: descriptor.value, depth: item.depth + 1 })
      }
    } else return 'invalid'
  }
  return null
}
function record(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function scalar(
  value: Json | undefined,
): value is string | number | boolean | null | undefined {
  return (
    value == null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  )
}
function sourceString(
  value: string | number | boolean | null | undefined,
): string {
  if (!value) return ''
  return value === true ? 'True' : String(value)
}

/** Extract the source identity. Missing and false-valued fields become empty strings. */
export function rfidJobIdent(job: unknown): RfidUsageResult<RfidJobIdentity> {
  const error = validate(job)
  if (error) return refusal(error)
  if (!record(job)) return refusal('invalid')
  const { task_id, subtask_id, gcode_start_time, subtask_name, gcode_file } =
    job
  if (
    !scalar(task_id) ||
    !scalar(subtask_id) ||
    !scalar(gcode_start_time) ||
    !scalar(subtask_name) ||
    !scalar(gcode_file)
  )
    return refusal('invalid')
  return {
    kind: 'ok',
    value: {
      task_id: sourceString(task_id),
      subtask_id: sourceString(subtask_id),
      gcode_start_time: sourceString(gcode_start_time),
      name: sourceString(subtask_name),
      file: sourceString(gcode_file),
    },
  }
}

function identity(value: unknown): value is RfidJobIdentity {
  return (
    record(value) &&
    identityFields.every((field) => typeof value[field] === 'string')
  )
}

/** Compare identities within the same printer/source context; those are not identity fields. */
export function rfidSameJob(a: unknown, b: unknown): RfidUsageResult<boolean> {
  for (const item of [a, b]) {
    if (item === null || item === undefined) continue
    const error = validate(item)
    if (error) return refusal(error)
    if (!identity(item)) return refusal('invalid')
  }
  if (a == null || b == null) return { kind: 'ok', value: false }
  if (!identity(a) || !identity(b)) return refusal('invalid')
  return {
    kind: 'ok',
    value:
      a.name === b.name &&
      a.file === b.file &&
      keys.every(
        (key) =>
          a[key] === '' ||
          a[key] === '0' ||
          b[key] === '' ||
          b[key] === '0' ||
          a[key] === b[key],
      ),
  }
}

/** Copy a run with the source's explicit end result; this does not infer success. */
export function rfidEnded(
  run: unknown,
  printer: unknown,
  result: unknown,
  pct: unknown,
  printerId: unknown = '',
): RfidUsageResult<JsonRecord> {
  const input = [run, printer, result, pct, printerId]
  const error = validate(input)
  if (error) return refusal(error)
  if (
    !record(run) ||
    typeof printer !== 'string' ||
    typeof result !== 'string' ||
    typeof pct !== 'number' ||
    !Number.isSafeInteger(pct) ||
    typeof printerId !== 'string'
  )
    return refusal('invalid')
  return {
    kind: 'ok',
    value: {
      ...run,
      printer,
      printer_id: printerId,
      result,
      pct: result === 'finished' ? 100 : pct,
    },
  }
}
