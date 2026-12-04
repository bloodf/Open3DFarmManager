// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

/** Classification only: values and paths are never returned or written. */
export type DeniedFieldsResult =
  | { kind: 'success'; denied: boolean[] }
  | { kind: 'refused'; reason: 'invalid-records' | 'too-many-records' }
  | { kind: 'refused'; reason: 'invalid-path' | 'path-too-long'; index: number }

const deniedComponents = new Set([
  'conf',
  'config',
  'secret',
  'secrets',
  'cert',
  'certs',
])
const maxRecords = 1024
const maxPathLength = 4096

/** Classifies supplied record paths, preserving order and leaving input untouched. */
export function classifyDeniedFields(records: unknown): DeniedFieldsResult {
  if (!Array.isArray(records))
    return { kind: 'refused', reason: 'invalid-records' }
  if (records.length > maxRecords)
    return { kind: 'refused', reason: 'too-many-records' }
  const denied: boolean[] = []
  for (let index = 0; index < records.length; index++) {
    const record: unknown = records[index]
    if (
      typeof record !== 'object' ||
      record === null ||
      Array.isArray(record) ||
      !('path' in record) ||
      typeof record.path !== 'string'
    )
      return { kind: 'refused', reason: 'invalid-path', index }
    if (record.path.length > maxPathLength)
      return { kind: 'refused', reason: 'path-too-long', index }
    denied.push(
      record.path.split(/[\\/]/).some((part) => {
        const lower = part.toLowerCase()
        return (
          deniedComponents.has(lower) ||
          lower.endsWith('.conf') ||
          lower.endsWith('.ini')
        )
      }),
    )
  }
  return { kind: 'success', denied }
}
