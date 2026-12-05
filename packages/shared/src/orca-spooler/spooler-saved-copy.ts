// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/spoolman_sync.py
// Copyright (C) 2026 Dan J Moore, Heitor Ramon Ribeiro and Spooler contributors.
// See third_party/orca-ports/spooler-saved-copy for the upstream licence and notices.
import {
  ORCA_SETTINGS_KEYS,
  calibration_mode,
  offer_calibration,
  type CalibrationChanges,
  type CalibrationSettings,
  type OfferCalibrationResult,
} from './spooler-calibration-offers'
import type { Preset } from './spooler-sync-selection'

const prefix = '_local/spooler/'

/** The latest five distinct selected names, in selection order. */
export function noteFilamentSelected(
  recent: readonly string[],
  name: string,
): string[] {
  return name
    ? [...recent.filter((item) => item !== name).slice(-4), name]
    : [...recent]
}

export function savedCopyChanges(
  name: string,
  recent: readonly string[],
  presets: readonly Preset[],
): { name: string; changes: CalibrationChanges } | null {
  if (!name || name.startsWith(prefix)) return null
  const copy = presets.find((preset) => preset.name === name)
  const origin = recent.filter((item) => item !== name).at(-1) ?? ''
  const spooler = origin.startsWith(prefix)
    ? presets.find((preset) => preset.name === origin)
    : undefined
  if (!copy || !spooler) return null
  for (const key of [
    'inherits',
    'filament_vendor',
    'default_filament_colour',
  ]) {
    const mine = copy.values[key] ?? null
    if (
      mine !== (spooler.values[key] ?? null) &&
      !(key === 'inherits' && mine === origin)
    )
      return null
  }
  const changes: Record<string, readonly [string, string]> = {}
  for (const key of [...ORCA_SETTINGS_KEYS].sort()) {
    const mine = copy.values[key] ?? null
    const theirs = spooler.values[key] ?? null
    if (mine !== null && mine !== theirs) changes[key] = [mine, theirs || '']
  }
  return Object.keys(changes).length
    ? { name: origin.slice(prefix.length), changes }
    : null
}

export type SavedCopyPlan =
  | { kind: 'none' }
  | { kind: 'offer'; offer: OfferCalibrationResult }
  | { kind: 'send'; name: string; changes: CalibrationChanges }
  | { kind: 'error' }

/** Describe the requested action; callers remain responsible for all effects. */
export function sendSavedCopy(
  name: string,
  recent: readonly string[],
  presets: readonly Preset[],
  source: string,
  settings: CalibrationSettings,
): SavedCopyPlan {
  try {
    const mode = calibration_mode(settings)
    if (source !== 'spoolman' || mode === 'never') return { kind: 'none' }
    const edits = savedCopyChanges(name, recent, presets)
    if (!edits) return { kind: 'none' }
    if (mode === 'ask')
      return {
        kind: 'offer',
        offer: offer_calibration(settings, edits.name, edits.changes),
      }
    return { kind: 'send', ...edits }
  } catch {
    return { kind: 'error' }
  }
}
