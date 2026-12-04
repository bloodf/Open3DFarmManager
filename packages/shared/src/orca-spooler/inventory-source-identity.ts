// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type InventorySource = 'spoolman' | 'bambu'
export type IdentityResult =
  | {
      ok: true
      source: InventorySource
      sourceName: string
      sourceKey: string
      spoolKey: string
    }
  | {
      ok: false
      reason:
        | 'source-too-long'
        | 'invalid-source-key'
        | 'source-key-too-long'
        | 'invalid-spool-number'
    }

export function parseSource(value: unknown): InventorySource {
  return value === 'bambu' ? 'bambu' : 'spoolman'
}

export function inventorySourceIdentity(input: {
  source?: unknown
  spoolmanUrl?: unknown
  spoolNumber: unknown
}): IdentityResult {
  if (typeof input.source === 'string' && input.source.length > 2048)
    return { ok: false, reason: 'source-too-long' }
  const source = parseSource(input.source)
  let sourceKey = 'bambu'
  if (source === 'spoolman') {
    if (typeof input.spoolmanUrl !== 'string' || !input.spoolmanUrl)
      return { ok: false, reason: 'invalid-source-key' }
    if (input.spoolmanUrl.length > 2048)
      return { ok: false, reason: 'source-key-too-long' }
    sourceKey = input.spoolmanUrl
  }
  if (
    typeof input.spoolNumber !== 'number' ||
    !Number.isSafeInteger(input.spoolNumber) ||
    input.spoolNumber <= 0
  )
    return { ok: false, reason: 'invalid-spool-number' }
  return {
    ok: true,
    source,
    sourceName: source === 'bambu' ? 'Bambu Cloud' : 'Spoolman',
    sourceKey,
    spoolKey: JSON.stringify([source, sourceKey, input.spoolNumber]),
  }
}
