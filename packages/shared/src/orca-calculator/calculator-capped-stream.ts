// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

export type CappedReadEvent =
  | { readonly kind: 'chunk'; readonly at: number; readonly bytes: Uint8Array }
  | { readonly kind: 'error'; readonly at: number; readonly detail: string }

export type CappedStreamResult =
  | { readonly kind: 'complete'; readonly bytes: Uint8Array }
  | { readonly kind: 'incomplete' }
  | {
      readonly kind: 'error'
      readonly code: 'timeout'
      readonly detail: 'deadline'
    }
  | {
      readonly kind: 'error'
      readonly code: 'too_large'
      readonly detail: 'response'
    }
  | {
      readonly kind: 'error'
      readonly code: 'invalid_input' | 'read_error'
      readonly detail: string
    }

/** Interpret timestamped read snapshots without performing I/O. Empty bytes mean EOF. */
export function readCappedStream(options: {
  readonly cap: number
  readonly end: number
  readonly events: readonly CappedReadEvent[]
}): CappedStreamResult {
  if (
    !Number.isSafeInteger(options.cap) ||
    options.cap < 0 ||
    options.cap > 20 * 1024 * 1024 ||
    !Number.isFinite(options.end) ||
    !Array.isArray(options.events) ||
    options.events.length > 20 * 1024 * 1024 + 1
  )
    return {
      kind: 'error',
      code: 'invalid_input',
      detail: 'cap, deadline or events',
    }

  const chunks: Uint8Array[] = []
  let length = 0
  for (const event of options.events) {
    if (
      typeof event !== 'object' ||
      event === null ||
      !Number.isFinite(event.at)
    )
      return { kind: 'error', code: 'invalid_input', detail: 'event' }
    if (event.at > options.end)
      return { kind: 'error', code: 'timeout', detail: 'deadline' }
    if (event.kind === 'error') {
      if (typeof event.detail !== 'string')
        return { kind: 'error', code: 'invalid_input', detail: 'event' }
      return { kind: 'error', code: 'read_error', detail: event.detail }
    }
    if (
      event.kind !== 'chunk' ||
      !(event.bytes instanceof Uint8Array) ||
      event.bytes.length > 64 * 1024
    )
      return { kind: 'error', code: 'invalid_input', detail: 'event' }
    const chunk = event.bytes
    if (chunk.length === 0) {
      const bytes = new Uint8Array(length)
      let offset = 0
      for (const part of chunks) {
        bytes.set(part, offset)
        offset += part.length
      }
      return { kind: 'complete', bytes }
    }
    length += chunk.length
    if (length > options.cap)
      return { kind: 'error', code: 'too_large', detail: 'response' }
    chunks.push(chunk)
  }
  return { kind: 'incomplete' }
}
