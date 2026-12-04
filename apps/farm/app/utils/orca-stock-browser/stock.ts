// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import type { SpoolSummary } from '../../../../../packages/farm-protocol/src/inventory.ts'

const fold = (value: string) =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const WORDS = /[\s_\-.,/]+/g
const inOrder = (token: string, word: string) => {
  if (word[0] !== token[0]) return false
  let at = 0
  for (const character of token) {
    at = word.indexOf(character, at) + 1
    if (!at) return false
  }
  return true
}

/** Search the fields actually supplied by the Connector's bounded inventory. */
export function spoolMatches(spool: SpoolSummary, query: string): boolean {
  const typed = fold(query).trim()
  const id = spool.spoolId === undefined ? '' : String(spool.spoolId)
  if (/^#\d+$/.test(typed)) return id === typed.slice(1)
  if (/^\d+$/.test(typed)) return id === typed
  const text = fold(
    [spool.name, spool.material, spool.location, spool.colorHex]
      .filter(Boolean)
      .join(' '),
  )
  const words = text.split(WORDS).filter(Boolean)
  const joined = words.join('')
  if (text.includes(typed) || joined.includes(typed.replace(WORDS, '')))
    return true
  return typed
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => {
      if (/^\d+$/.test(token)) return id === token
      if (token.length < 3) return words.includes(token)
      return (
        text.includes(token) ||
        joined.includes(token.replace(WORDS, '')) ||
        (/^\p{L}+$/u.test(token) && words.some((word) => inOrder(token, word)))
      )
    })
}

/** Empty is a reported weight at or below zero; missing values stay unknown. */
export function stockState(
  grams: number | null,
): 'empty' | 'available' | 'unknown' {
  if (grams === null || !Number.isFinite(grams)) return 'unknown'
  return grams <= 0 ? 'empty' : 'available'
}
