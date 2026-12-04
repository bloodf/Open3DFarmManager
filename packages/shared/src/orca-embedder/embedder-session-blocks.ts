// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { variableLayers, type LayerState } from './embedder-variable-layers'

type SettingValue = string | number | boolean | null

export interface PackageSettings {
  readonly layer_height?: SettingValue
  readonly initial_layer_print_height?: SettingValue
  readonly machine_pause_gcode?: SettingValue
  readonly print_sequence?: SettingValue
  readonly raft_layers?: SettingValue
}

export interface SessionSettings {
  readonly layer_height: number | null
  readonly first_layer_height: number | null
  readonly pause_gcode: boolean
  readonly print_sequence: string
  readonly raft_layers: number
}

export type GlobalBlock = 'by_object' | 'no_pause_gcode' | 'raft'
export type ObjectBlock =
  GlobalBlock | 'instances_other_plate' | 'variable_layer_height'

export interface SessionObservations {
  readonly settings: PackageSettings
  readonly plate: number
  readonly plateSequence?: string | null
  readonly items: readonly {
    readonly objectId: string
    readonly plate: number | null
  }[]
  readonly layers: LayerState
}

function settingText(value: SettingValue | undefined): string {
  if (value == null) return ''
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  return String(value)
}

// Python float accepts decimal exponents and underscores between digits, but not hex or an empty string.
function finiteFloat(value: SettingValue | undefined): number | null {
  const text = settingText(value).trim()
  if (
    !/^[+-]?(?:(?:\d(?:_?\d)*)?(?:\.\d(?:_?\d)*)|\d(?:_?\d)*(?:\.)?)(?:[eE][+-]?\d(?:_?\d)*)?$/.test(
      text,
    )
  )
    return null
  const number = Number(text.replaceAll('_', ''))
  return Number.isFinite(number) ? number : null
}

export function sessionSettings(pkg: PackageSettings): SessionSettings {
  return {
    layer_height: finiteFloat(pkg.layer_height),
    first_layer_height: finiteFloat(pkg.initial_layer_print_height),
    pause_gcode: settingText(pkg.machine_pause_gcode).trim().length > 0,
    print_sequence: settingText(pkg.print_sequence) || 'by layer',
    raft_layers: Math.trunc(finiteFloat(pkg.raft_layers) || 0) || 0,
  }
}

export function globalBlocks(job: SessionObservations): GlobalBlock[] {
  const settings = sessionSettings(job.settings)
  const sequence = job.plateSequence || settings.print_sequence
  const blocks: GlobalBlock[] = []
  if (sequence.trim().toLowerCase() === 'by object') blocks.push('by_object')
  if (!settings.pause_gcode) blocks.push('no_pause_gcode')
  if (settings.raft_layers > 0) blocks.push('raft')
  return blocks
}

export function objectBlock(
  job: SessionObservations,
  objectId: string,
): ObjectBlock | null {
  const blocks = globalBlocks(job)
  if (blocks.length) return blocks[0] ?? null
  if (
    job.items.some(
      (item) => item.objectId === objectId && item.plate !== job.plate,
    )
  )
    return 'instances_other_plate'
  if (variableLayers(job.layers, objectId)) return 'variable_layer_height'
  return null
}
