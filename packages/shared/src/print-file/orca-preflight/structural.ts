// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Source: src/kobracontrol/gcode_check.py, inspect. See third_party/orca-ports.
import type { GcodeByteSource } from '../gcode-meta.ts'

export const GCODE_PREFLIGHT_HEAD_BYTES = 1024 * 1024
export const GCODE_PREFLIGHT_TAIL_BYTES = 256 * 1024

/** Advisory structure findings, never evidence of printer compatibility or safety. */
export type GcodePreflightFinding = {
  severity: 'warning'
  code: 'missing-config-block' | 'missing-thumbnail' | 'non-png-thumbnail'
}

export type GcodePreflightResult =
  | { status: 'checked'; findings: GcodePreflightFinding[] }
  | {
      status: 'unavailable'
      reason: 'invalid-size' | 'read-failed' | 'short-read'
    }

/**
 * Inspect bounded windows using the source's marker semantics. A thumbnail tag
 * does not prove that its payload is complete or decodable. Metadata parsing
 * remains responsible for payload validation and omits uncertain metadata.
 */
export function parseGcodePreflight(
  head: Uint8Array | string,
  tail?: Uint8Array | string,
): GcodePreflightFinding[] {
  const first = decode(head.slice(0, GCODE_PREFLIGHT_HEAD_BYTES))
  const configHead =
    tail === undefined &&
    head.length <= GCODE_PREFLIGHT_HEAD_BYTES + GCODE_PREFLIGHT_TAIL_BYTES
      ? decode(head)
      : first
  const last = decode((tail ?? head).slice(-GCODE_PREFLIGHT_TAIL_BYTES))
  const findings: GcodePreflightFinding[] = []
  if (
    !configHead.includes('; CONFIG_BLOCK_END') &&
    !last.includes('; CONFIG_BLOCK_END')
  )
    findings.push({ severity: 'warning', code: 'missing-config-block' })
  // Match Python's byte regex exactly: case sensitive and ASCII word suffixes.
  const tags = [
    ...first.matchAll(/(?:^|\n);[ \t]*(thumbnail(?:_[A-Za-z0-9_]+)?) begin /g),
  ]
  if (tags.length === 0)
    findings.push({ severity: 'warning', code: 'missing-thumbnail' })
  else if (!tags.some((tag) => tag[1] === 'thumbnail'))
    findings.push({ severity: 'warning', code: 'non-png-thumbnail' })
  return findings
}

/** Read at most 1 MiB + 256 KiB. Failed/short reads never imply a clean file. */
export async function readGcodePreflight(
  source: GcodeByteSource,
): Promise<GcodePreflightResult> {
  try {
    const size = source.size
    if (!Number.isSafeInteger(size) || size < 0)
      return { status: 'unavailable', reason: 'invalid-size' }
    if (size <= GCODE_PREFLIGHT_HEAD_BYTES + GCODE_PREFLIGHT_TAIL_BYTES) {
      const bytes = (await source.read(0, size)).subarray(0, size)
      return bytes.length === size
        ? { status: 'checked', findings: parseGcodePreflight(bytes) }
        : { status: 'unavailable', reason: 'short-read' }
    }
    const headLength = GCODE_PREFLIGHT_HEAD_BYTES
    const head = (await source.read(0, headLength)).subarray(0, headLength)
    if (head.length !== headLength)
      return { status: 'unavailable', reason: 'short-read' }
    const tailLength = GCODE_PREFLIGHT_TAIL_BYTES
    const tail = (await source.read(size - tailLength, tailLength)).subarray(
      0,
      tailLength,
    )
    if (tail.length !== tailLength)
      return { status: 'unavailable', reason: 'short-read' }
    return { status: 'checked', findings: parseGcodePreflight(head, tail) }
  } catch {
    return { status: 'unavailable', reason: 'read-failed' }
  }
}

function decode(input: Uint8Array | string): string {
  return typeof input === 'string'
    ? input
    : new TextDecoder('latin1').decode(input)
}
