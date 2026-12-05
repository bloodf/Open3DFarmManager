// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type LiveValue =
  null | boolean | number | string | LiveValue[] | { [key: string]: LiveValue }
export type LiveRecord = { [key: string]: LiveValue }

function equal(a: LiveValue, b: LiveValue): boolean {
  if (typeof a === 'boolean' && typeof b === 'number') return Number(a) === b
  if (typeof b === 'boolean' && typeof a === 'number') return a === Number(b)
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => equal(value, b[i]!))
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) ||
    Array.isArray(b)
  )
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal(a[key]!, b[key]!))
  )
}

/** Compare JSON link settings, excluding the display name. */
export function sameLink(a: LiveRecord | null, b: LiveRecord | null): boolean {
  if (a === null || b === null) return false
  const { name: _aName, ...left } = a
  const { name: _bName, ...right } = b
  return equal(left, right)
}

/** Select the last entry for external slot 254, otherwise slot 255. */
export function virExt(slots: unknown): LiveRecord | null {
  if (!Array.isArray(slots)) return null
  let first: LiveRecord | null = null
  let second: LiveRecord | null = null
  for (const slot of slots) {
    if (slot === null || typeof slot !== 'object' || Array.isArray(slot))
      continue
    const id: unknown = Reflect.get(slot, 'id')
    if (typeof id !== 'string' && typeof id !== 'number') continue
    const text = String(id).trim()
    if (!/^[+-]?\d(?:_?\d)*$/.test(text)) continue
    const value = Number(text.replaceAll('_', ''))
    if (value === 254) first = slot
    if (value === 255) second = slot
  }
  return first ?? second
}
