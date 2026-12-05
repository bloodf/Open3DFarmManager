// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/gcode.py and u1.py

import type { PurifierMode } from './u1-gcode-process-plan'

export interface U1PurifierFans {
  exhaust_fan?: number | null
  inner_fan?: number | null
}

const commands: Record<Exclude<PurifierMode, 'off'>, string> = {
  'keep-warm':
    'SET_PURIFIER_MODE MODE=3 DESIRE_TEMP=45 FAN_SPEED=0.6 DELAY_OFF=600',
  weak: 'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.6 DELAY_OFF=0',
  strong:
    'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=42 ALARM_TEMP=48 FAN_SPEED=0.6 DELAY_OFF=0',
}
const marker = '; u1control: purifier'
const layer = /^\s*;\s*(CHANGE_LAYER|LAYER_CHANGE)\s*$/
const purifier = /^\s*SET_PURIFIER_MODE\b/i
const start = /^\s*PRINT_START\b/i

/** Transform G-code in memory; unknown modes leave the restored file unchanged. */
export function ensureU1Purifier(
  lines: readonly string[],
  mode: string,
  fans?: U1PurifierFans | null,
): string[] {
  const end = lines.findIndex((line) => layer.test(line))
  let out: string[] = []
  if (
    lines
      .slice(0, end < 0 ? undefined : end)
      .some((line) => line.startsWith(marker))
  ) {
    let pending = false
    let was: string | undefined
    for (const line of lines) {
      if (line.startsWith(marker)) {
        pending = true
        was = /\(was: (.*)\)$/.exec(line)?.[1]
        continue
      }
      if (pending) {
        pending = false
        if (purifier.test(line)) {
          if (was) out.push(was)
          continue
        }
      }
      out.push(line)
    }
  }
  if (!out.length) out = [...lines]
  if (mode !== 'keep-warm' && mode !== 'weak' && mode !== 'strong') return out
  let command = commands[mode]
  const speed = mode === 'keep-warm' ? fans?.inner_fan : fans?.exhaust_fan
  if (speed != null) {
    const value = Number.isNaN(speed)
      ? 1
      : Math.max(0, Math.min(100, speed)) / 100
    // The only exact binary halfway values at two decimal places are eighths.
    const eighths = value * 8
    const formatted =
      Number.isInteger(eighths) && eighths % 2 === 1
        ? ((Math.round((value * 100) / 2) * 2) / 100).toFixed(2)
        : value.toFixed(2)
    command = command.replace(/FAN_SPEED=[\d.]+/, `FAN_SPEED=${formatted}`)
  }
  const limit = out.findIndex((line) => layer.test(line))
  const first = out.findIndex(
    (line, index) => (limit < 0 || index < limit) && purifier.test(line),
  )
  if (first >= 0) {
    out.splice(
      first,
      1,
      `${marker} ${mode} (was: ${out[first]!.trim()})`,
      command,
    )
  } else {
    const index = out.findIndex((line) => start.test(line))
    if (index >= 0) out.splice(index + 1, 0, `${marker} ${mode}`, command)
  }
  return out
}
