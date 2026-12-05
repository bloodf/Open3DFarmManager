// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
// Sources: src/kobracontrol/printsetup.py and src/kobracontrol/ace.py
import {
  colourDistance,
  type KobraFilament,
  type KobraMode,
  type KobraSlot,
} from './kobra-material-auto-match'
import {
  materialFamily,
  normalizeMaterial,
  type RfidMaterialResult,
} from './kobra-rfid-material'

function compare(
  a: string,
  b: string,
  normalize: typeof normalizeMaterial,
): RfidMaterialResult<boolean> {
  const left = normalize(a)
  if (left.kind === 'refused') return left
  const right = normalize(b)
  if (right.kind === 'refused') return right
  return { kind: 'ok', value: !a || !b || left.value === right.value }
}
export const sameMaterial = (
  a: string,
  b: string,
): RfidMaterialResult<boolean> => compare(a, b, normalizeMaterial)
export const sameFamily = (a: string, b: string): RfidMaterialResult<boolean> =>
  compare(a, b, materialFamily)

export type SetupIssueKind =
  'none' | 'empty' | 'material' | 'variant' | 'colour'
export interface SetupIssue {
  id: string
  kind: SetupIssueKind
  f: number
  tray: number
}
export type SetupCheck =
  | {
      kind: 'checked'
      blocking: SetupIssue[]
      warnings: SetupIssue[]
      hints: SetupIssue[]
    }
  | { kind: 'refused'; reason: 'invalid-input' | 'input-too-long' }
export function check(
  filaments: readonly KobraFilament[],
  slots: readonly KobraSlot[],
  mode: KobraMode,
  trays: Readonly<Record<number, number>>,
): SetupCheck {
  const blocking: SetupIssue[] = [],
    warnings: SetupIssue[] = [],
    hints: SetupIssue[] = []
  for (const f of filaments) {
    const tray = trays[f.index] ?? -1
    const slot =
      tray >= 0
        ? slots.find((s) => s.box_pos * 4 + s.index === tray)
        : undefined
    let issue: SetupIssueKind | undefined
    if (tray < 0) issue = 'none'
    else if (
      !slot ||
      slot.status !== 5 ||
      !(
        mode === 'ace_hub' ||
        (mode === 'ace_direct' ? slot.box_id >= 0 : slot.box_id === -1)
      )
    )
      issue = 'empty'
    else {
      const family = sameFamily(f.type, slot.type)
      if (family.kind === 'refused') return family
      const material = sameMaterial(f.type, slot.type)
      if (material.kind === 'refused') return material
      if (!family.value) issue = 'material'
      else if (!material.value) issue = 'variant'
      else if (colourDistance(f.colour, slot.color) > 0.25) issue = 'colour'
    }
    if (issue) {
      const item = {
        id: `${issue}:${f.index}:${tray}`,
        kind: issue,
        f: f.index,
        tray,
      }
      ;(issue === 'variant'
        ? warnings
        : issue === 'colour'
          ? hints
          : blocking
      ).push(item)
    }
  }
  return { kind: 'checked', blocking, warnings, hints }
}

const options = [
  'auto_leveling',
  'vibration_compensation',
  'flow_calibration',
  'timelapse',
] as const
export type SetupOptionKey = (typeof options)[number]
export interface OfferedOption {
  key: SetupOptionKey
  on: boolean
  lock: '' | 'unsupported' | 'setting'
}
const features: Record<SetupOptionKey, string> = {
  auto_leveling: 'auto_leveling_support',
  vibration_compensation: 'vibration_compensation_support',
  flow_calibration: 'flow_calibration_support',
  timelapse: 'camera_timelapse_support',
}
function pythonBool(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '')
    return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}
export function offeredOptions(
  defaults: Readonly<Record<string, unknown>>,
  reportedFeatures: Readonly<Record<string, unknown>> | null,
  orcaTask: Readonly<Record<string, unknown>>,
  remembered: Readonly<Record<string, unknown>>,
): OfferedOption[] {
  return options.map((key) => {
    const lock =
      reportedFeatures?.[features[key]] === false
        ? 'unsupported'
        : (key === 'auto_leveling' && defaults[key] === false) ||
            ((key === 'flow_calibration' || key === 'timelapse') &&
              defaults[key] !== true)
          ? 'setting'
          : ''
    const saved = remembered[key]
    return {
      key,
      lock,
      on: lock
        ? false
        : typeof saved === 'boolean'
          ? saved
          : pythonBool(orcaTask[key]),
    }
  })
}
