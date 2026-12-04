// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

/** Limits match the existing ZIP reader for members and the printer filename limit. */
export const PLATE_MEMBER_LIMITS = {
  entries: 1024,
  memberBytes: 255,
  filenameLength: 4096,
} as const

export type PlateArchiveMemberResult =
  | { kind: 'selected'; name: string }
  | { kind: 'unavailable'; reason: 'missing' | 'ambiguous' }
  | { kind: 'refused'; reason: 'invalid-input' | 'unsafe-name' | 'limit' }

const encoder = new TextEncoder()
const plateName = /^Metadata\/plate_\p{Decimal_Number}+\.gcode$/u
const plateHint = /plate_(\p{Decimal_Number}+)/u
const invalidCharacter = /[\u0000-\u001f\u007f\\\uD800-\uDFFF]/u

function unsafeName(name: string): boolean {
  return (
    invalidCharacter.test(name) ||
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name) ||
    name.split('/').some((part) => part === '.' || part === '..')
  )
}

/** Selects a supplied archive member name; does not open or extract the archive. */
export function selectPlateArchiveMember(
  names: readonly string[],
  filename: string,
): PlateArchiveMemberResult {
  if (!Array.isArray(names) || typeof filename !== 'string')
    return { kind: 'refused', reason: 'invalid-input' }
  if (
    names.length > PLATE_MEMBER_LIMITS.entries ||
    filename.length > PLATE_MEMBER_LIMITS.filenameLength
  )
    return { kind: 'refused', reason: 'limit' }
  if (unsafeName(filename)) return { kind: 'refused', reason: 'unsafe-name' }

  const candidates: string[] = []
  for (const name of names) {
    if (typeof name !== 'string' || name.length === 0)
      return { kind: 'refused', reason: 'invalid-input' }
    if (
      name.length > PLATE_MEMBER_LIMITS.memberBytes ||
      encoder.encode(name).length > PLATE_MEMBER_LIMITS.memberBytes
    )
      return { kind: 'refused', reason: 'limit' }
    if (unsafeName(name)) return { kind: 'refused', reason: 'unsafe-name' }
    if (plateName.test(name)) candidates.push(name)
  }

  const hint = plateHint.exec(filename)
  const hinted = hint ? `Metadata/plate_${hint[1]}.gcode` : undefined
  if (hinted && candidates.includes(hinted)) {
    if (candidates.filter((name) => name === hinted).length > 1)
      return { kind: 'unavailable', reason: 'ambiguous' }
    return { kind: 'selected', name: hinted }
  }
  if (candidates.length === 1) return { kind: 'selected', name: candidates[0]! }
  return {
    kind: 'unavailable',
    reason: candidates.length ? 'ambiguous' : 'missing',
  }
}
