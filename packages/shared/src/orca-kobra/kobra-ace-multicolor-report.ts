// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export interface KobraMulticolorReport {
  failed: boolean
  boxes: Record<string, unknown>[]
  head_tools_model: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function modelNumber(value: unknown): number | null {
  if (typeof value === 'boolean') return Number(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  // Python float accepts decimal strings and underscores between digits.
  if (
    !/^[+-]?(?:(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?)$/i.test(
      text,
    )
  )
    return null
  const number = Number(text.replaceAll('_', ''))
  return Number.isFinite(number) ? number : null
}

/** Normalize the report envelope without interpreting the contents of each box. */
export function parseMulticolorReport(payload: unknown): KobraMulticolorReport {
  const empty = { failed: false, boxes: [], head_tools_model: null }
  if (!isRecord(payload)) return empty
  if (payload.state === 'failed') return { ...empty, failed: true }
  if (!isRecord(payload.data)) return empty
  const rawBoxes = payload.data.multi_color_box
  let boxes: Record<string, unknown>[] = []
  if (
    rawBoxes != null &&
    rawBoxes !== false &&
    rawBoxes !== 0 &&
    rawBoxes !== '' &&
    !(isRecord(rawBoxes) && Object.keys(rawBoxes).length === 0)
  ) {
    if (!Array.isArray(rawBoxes))
      throw new TypeError('multi_color_box is not iterable')
    boxes = rawBoxes.map((box: unknown) => {
      if (isRecord(box)) return { ...box }
      if (Array.isArray(box)) {
        const entries: [string, unknown][] = box.map((entry: unknown) => {
          if (
            !Array.isArray(entry) ||
            entry.length !== 2 ||
            typeof entry[0] !== 'string'
          ) {
            throw new TypeError('invalid box entry')
          }
          return [entry[0], entry[1]]
        })
        return Object.fromEntries(entries)
      }
      throw new TypeError('invalid box')
    })
  }
  return {
    failed: false,
    boxes,
    head_tools_model: modelNumber(payload.data.head_tools_model),
  }
}
