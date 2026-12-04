// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { aggregateAceDryingState, type AceDryingUnit } from './kobra-ace-drying'

type ObjectValue = Record<string, unknown>
export type AceEnvironmentDrying = Omit<AceDryingUnit, 'id'>
export type AceEnvironmentUnit = {
  id: number
  auto_feed: boolean
  humidity: number | null
  temp: number | null
  status: number | null
  model_id: number | null
  drying: AceEnvironmentDrying
}

const emptyDrying = (): AceEnvironmentDrying => ({
  status: 0,
  target_temp: 0,
  duration: 0,
  remain_time: 0,
  humidity: null,
  current_temp: null,
})

// The existing drying aggregation owns the shared upstream numeric conversions.
function converted(src: ObjectValue) {
  return aggregateAceDryingState(
    { drying_status: { ...src, _present: true } },
    [],
  )
}

export function humidityFrom(
  src: ObjectValue,
  fallback: number | null = null,
): number | null {
  return converted(src).humidity ?? fallback
}
export function currentTempFrom(
  src: ObjectValue,
  fallback: number | null = null,
): number | null {
  return converted(src).current_temp ?? fallback
}
export function minutesFrom(
  src: ObjectValue,
  key: string,
  fallback = 0,
): number {
  return converted({ duration: key in src ? src[key] : fallback }).duration ?? 0
}
function numberFrom(value: unknown, fallback: number | null): number | null {
  // Invalid status values use the current status as their fallback.
  const result = aggregateAceDryingState(
    { drying_status: { status: value } },
    [],
    { status: fallback ?? NaN },
  ).status
  return result == null || Number.isNaN(result) ? fallback : result
}

export function aggregateAceUnits(
  boxes: ObjectValue[],
  previous: AceEnvironmentUnit[],
): [AceEnvironmentUnit[], AceEnvironmentDrying] {
  const units: AceEnvironmentUnit[] = []
  for (const box of boxes) {
    const id = numberFrom(box.id, -1) ?? -1
    if (id < 0 || id > 3) continue
    const prev = previous.find((unit) => unit.id === id)
    const raw = box.drying_status ?? box.drying_settings
    let drying: AceEnvironmentDrying
    if (raw != null) {
      if (typeof raw !== 'object' || Array.isArray(raw))
        throw new TypeError('drying status must be an object')
      const state = converted(Object.fromEntries(Object.entries(raw)))
      drying = {
        status: state.status ?? 0,
        target_temp: state.target_temp ?? 0,
        duration: state.duration ?? 0,
        remain_time: state.remain_time ?? 0,
        humidity: state.humidity ?? humidityFrom(box),
        current_temp: state.current_temp ?? currentTempFrom(box),
      }
    } else drying = { ...(prev?.drying ?? emptyDrying()) }
    units.push({
      id,
      auto_feed:
        box.auto_feed == null
          ? (prev?.auto_feed ?? false)
          : numberFrom(box.auto_feed, 0) === 1,
      humidity: humidityFrom(box),
      temp: currentTempFrom(box),
      status: box.status == null ? null : numberFrom(box.status, null),
      model_id: box.model_id == null ? null : numberFrom(box.model_id, null),
      drying,
    })
  }
  units.sort((a, b) => a.id - b.id)
  const primary = units.find((unit) => unit.drying.status !== 0) ?? units[0]
  return [units, { ...(primary?.drying ?? emptyDrying()) }]
}
