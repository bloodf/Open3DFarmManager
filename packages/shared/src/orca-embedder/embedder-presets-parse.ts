// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/presets.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/presets.py
import {
  defaultLabel,
  find,
  PresetError,
  upsert,
} from './embedder-presets-edit'
import type {
  Preset,
  PresetData,
  PresetKind,
  PresetShape,
} from './embedder-presets-edit'

function object(value: unknown): value is PresetData {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fromData(data: PresetData): Preset {
  // upsert validates these fields before returning its normalized representation.
  const id = data.id as string
  const label = data.name as string
  const kind = data.kind as PresetKind
  const shape = data.shape as PresetShape
  const l = (shape === 'disc' ? data.d : data.l) as number
  const w = (shape === 'disc' ? data.d : data.w) as number
  const t = data.t as number
  return Object.freeze({
    id,
    label,
    kind,
    shape,
    l,
    w,
    t,
    d: l,
    builtin: false,
    as_dict: () => ({ ...data }),
  })
}

export function parseUser(raw: unknown): Preset {
  return fromData(upsert([], raw)[0]!)
}

export function cleanUserPresets(value: unknown): PresetData[] | null {
  if (!Array.isArray(value)) return null
  const result: PresetData[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    try {
      const parsed = parseUser(raw)
      if (!seen.has(parsed.id) && result.length < 200) {
        seen.add(parsed.id)
        result.push(parsed.as_dict())
      }
    } catch (error) {
      if (!(error instanceof PresetError)) throw error
    }
  }
  return result
}

export function resolve(args: PresetData, userPresets: unknown = null): Preset {
  if (object(args.custom)) {
    const p = parseUser({ ...args.custom, id: 'user-custom', name: 'custom' })
    const label = defaultLabel(p.kind, p.shape, p.l, p.w, p.t)
    const data = { ...p.as_dict(), id: 'custom', name: label }
    return fromData(data)
  }
  const id = args.preset
  if (typeof id !== 'string')
    throw new PresetError(
      'no_preset',
      'name a preset or give custom dimensions',
    )
  const builtin = find(id)
  if (builtin) return builtin
  if (Array.isArray(userPresets)) {
    for (const raw of userPresets) {
      if (object(raw) && raw.id === id) return parseUser(raw)
    }
  }
  throw new PresetError('unknown_preset', id)
}

export { parseUser as parse_user, cleanUserPresets as clean_user_presets }
