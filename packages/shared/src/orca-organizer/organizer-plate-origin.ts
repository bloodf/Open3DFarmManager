// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// Copyright (C) 2026 Heitor Ramon

import type { OrganizerConfig, OrganizerPoint } from './organizer-prime-tower'

/** Orca's plate grid origin in millimetres, with a 20% gap between beds. */
export function plateOrigin(
  plate: number,
  nPlates: number,
  bedWidth: number,
  bedHeight: number,
): OrganizerPoint {
  if (!Number.isInteger(plate) || !Number.isInteger(nPlates) || nPlates < 0)
    throw new RangeError(
      'plate and nPlates must be integers, with nPlates >= 0',
    )
  const cols = Math.max(1, Math.ceil(Math.sqrt(nPlates)))
  const row = Math.floor((plate - 1) / cols)
  const col = plate - 1 - row * cols
  return [col * bedWidth * 1.2, -row * bedHeight * 1.2]
}

/** Select the upstream per-plate numeric setting, or null when absent. */
export function perPlate(
  config: OrganizerConfig,
  key: string,
  plate: number,
): number | null {
  if (!Number.isInteger(plate)) throw new RangeError('plate must be an integer')
  const raw = config[key]
  const values: unknown[] = (Array.isArray(raw) ? raw : [raw]).filter(
    (value) => value !== null && value !== undefined && value !== '',
  )
  if (values.length === 0) return null
  const index = values.length >= plate ? plate - 1 : 0
  const selectedIndex = index < 0 ? values.length + index : index
  if (selectedIndex < 0 || selectedIndex >= values.length)
    throw new RangeError('plate index out of range')
  const value = values[selectedIndex]
  let parsed = NaN
  if (typeof value === 'number') parsed = value
  else if (typeof value === 'string') {
    const text = value.trim()
    if (
      /^[+-]?(?:(?:[0-9](?:_?[0-9])*)(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:e[+-]?[0-9](?:_?[0-9])*)?$/i.test(
        text,
      )
    )
      parsed = Number(text.replaceAll('_', ''))
  }
  if (!Number.isFinite(parsed))
    throw new RangeError(`${key} must be a finite number`)
  return parsed
}
