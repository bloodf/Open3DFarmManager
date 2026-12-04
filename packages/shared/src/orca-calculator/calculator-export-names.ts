// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

export type ExportNameResult =
  | { kind: 'ok'; name: string }
  | {
      kind: 'refused'
      reason: 'name' | 'extension' | 'denied' | 'unsafe' | 'input-too-large'
    }

export type ExportMessageResult =
  | { kind: 'ok'; path: string; error: string | null }
  | { kind: 'refused'; reason: 'input-too-large' }

const inputLimit = 16384
const denied = new Set(['conf', 'config', 'secret', 'secrets', 'cert', 'certs'])

/** Prepare a name only; this function never reads or writes a file. */
export function safeExportName(input: unknown): ExportNameResult {
  if (typeof input !== 'string') return { kind: 'refused', reason: 'name' }
  if (input.length > inputLimit)
    return { kind: 'refused', reason: 'input-too-large' }
  const components = input.split(/[\\/]/)
  if (
    components.some((part) => part === '..') ||
    /[\x00-\x1f\x7f]/.test(input)
  ) {
    return { kind: 'refused', reason: 'unsafe' }
  }
  const base = (components.at(-1) ?? '')
    .replace(/[^A-Za-z0-9._-]/gu, '_')
    .replace(/^\.+/, '')
  const dot = base.lastIndexOf('.')
  const extension = dot > 0 ? base.slice(dot).toLowerCase() : ''
  if (extension !== '.html' && extension !== '.csv')
    return { kind: 'refused', reason: 'extension' }
  let stem = base
    .slice(0, dot)
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80 - extension.length)
  if (!stem) return { kind: 'refused', reason: 'name' }
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem.split('.')[0] ?? ''))
    stem = `_${stem}`
  if (denied.has(stem.toLowerCase()))
    return { kind: 'refused', reason: 'denied' }
  return { kind: 'ok', name: stem + extension }
}

/** Parse a supplied event message without accessing the referenced path. */
export function splitExportMsg(input: unknown): ExportMessageResult {
  const text = typeof input === 'string' ? input : ''
  if (text.length > inputLimit)
    return { kind: 'refused', reason: 'input-too-large' }
  const newline = text.indexOf('\n')
  const path = (newline < 0 ? text : text.slice(0, newline)).trim()
  const error = newline < 0 ? '' : text.slice(newline + 1).trim()
  return { kind: 'ok', path, error: error || null }
}
