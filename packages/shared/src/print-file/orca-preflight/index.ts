// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import type { GcodeByteSource } from '../gcode-meta.ts'

const HEAD = 1024 * 1024
const TAIL = 256 * 1024

export type GcodePreflightFinding =
  | { code: 'missing_config_block' }
  | { code: 'missing_thumbnail' }
  | { code: 'thumbnail_not_png' }

export type GcodePreflightResult =
  | { status: 'checked'; findings: GcodePreflightFinding[] }
  | {
      status: 'unavailable'
      reason: 'invalid_size' | 'read_failed' | 'short_read'
    }

/** Inspect at most the first 1 MiB and last 256 KiB without changing the source. */
export async function preflightGcode(
  source: GcodeByteSource,
): Promise<GcodePreflightResult> {
  const size = source.size
  if (!Number.isSafeInteger(size) || size < 0)
    return { status: 'unavailable', reason: 'invalid_size' }
  try {
    const headLength = Math.min(size, HEAD)
    const head = await source.read(0, headLength)
    const tailLength = size > HEAD + TAIL ? TAIL : size - headLength
    const tail = tailLength
      ? await source.read(size - tailLength, tailLength)
      : new Uint8Array()
    if (head.length < headLength || tail.length < tailLength)
      return { status: 'unavailable', reason: 'short_read' }
    const decode = (bytes: Uint8Array, length: number) =>
      new TextDecoder('latin1').decode(bytes.subarray(0, length))
    const first = decode(head, headLength)
    const last = decode(tail, tailLength)
    const findings: GcodePreflightFinding[] = []
    if (
      !(size <= HEAD + TAIL ? first + last : first).includes(
        '; CONFIG_BLOCK_END',
      ) &&
      !last.includes('; CONFIG_BLOCK_END')
    )
      findings.push({ code: 'missing_config_block' })
    const tags = Array.from(
      first.matchAll(/^;[ \t]*(thumbnail(?:_\w+)?) begin /gm),
      (match) => match[1],
    )
    if (tags.length === 0) findings.push({ code: 'missing_thumbnail' })
    else if (!tags.includes('thumbnail'))
      findings.push({ code: 'thumbnail_not_png' })
    return { status: 'checked', findings }
  } catch {
    return { status: 'unavailable', reason: 'read_failed' }
  }
}

export type GcodePresetFinding =
  | { code: 'preset_skips_config_block' }
  | { code: 'preset_no_png'; thumbnails: string }

/** Missing preset values are unknown and produce no finding. */
export function preflightGcodePreset(preset: {
  skipConfigBlock?: string | boolean | number | null
  thumbnails?: string | null
}): GcodePresetFinding[] {
  const findings: GcodePresetFinding[] = []
  if (
    ['1', 'true'].includes(String(preset.skipConfigBlock).trim().toLowerCase())
  )
    findings.push({ code: 'preset_skips_config_block' })
  if (preset.thumbnails != null) {
    const sizes = preset.thumbnails
      .split(',')
      .map((size) => size.trim())
      .filter(Boolean)
    if (
      !sizes.some(
        (size) =>
          !size.includes('/') ||
          size
            .slice(size.lastIndexOf('/') + 1)
            .trim()
            .toUpperCase() === 'PNG',
      )
    )
      findings.push({
        code: 'preset_no_png',
        thumbnails: preset.thumbnails.trim() || '-',
      })
  }
  return findings
}
