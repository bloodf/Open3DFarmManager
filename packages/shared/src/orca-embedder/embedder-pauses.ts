// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

import { round6 } from './embedder-plan'
export { checkPause } from './embedder-plan'

export interface PausePocket {
  readonly pauseZ: number | null
  readonly insert: { readonly label: string }
  readonly polarity: string | null
}
export interface PauseItem {
  readonly label: string
  readonly polarity: string | null
  readonly n: number
}

export function pauseText(labels: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  return `Embedder: insert ${[...counts].map(([label, n]) => `${n} x ${label}`).join(', ')}`
}

export function pauseItems(
  pockets: readonly PausePocket[],
  copies?: readonly number[] | null,
): Map<number, PauseItem[]> {
  const groups = new Map<number, PauseItem[]>()
  pockets.forEach((p, i) => {
    if (p.pauseZ === null) return
    const z = round6(p.pauseZ)
    const items = groups.get(z) ?? []
    groups.set(z, items)
    const polarity = p.polarity || null
    const item = items.find(
      (entry) => entry.label === p.insert.label && entry.polarity === polarity,
    )
    const n = copies?.length ? copies[i] : 1
    if (n === undefined) throw new RangeError('copies index out of range')
    if (item) items[items.indexOf(item)] = { ...item, n: item.n + n }
    else items.push({ label: p.insert.label, polarity, n })
  })
  return groups
}

export function pauses(
  pockets: readonly PausePocket[],
  existing: readonly number[],
  copies?: readonly number[] | null,
): readonly [
  readonly (readonly [number, string])[],
  readonly (readonly ['existing_gcode_at_layer', number])[],
] {
  const groups = new Map<number, string[]>()
  pockets.forEach((p, i) => {
    if (p.pauseZ === null) return
    const n = copies?.length ? copies[i] : 1
    if (n === undefined) throw new RangeError('copies index out of range')
    if (!Number.isInteger(n)) throw new TypeError('copies must be integers')
    const z = round6(p.pauseZ)
    const labels = groups.get(z) ?? []
    groups.set(z, labels)
    const label = p.polarity
      ? `${p.insert.label} (${p.polarity} up)`
      : p.insert.label
    for (let j = 0; j < n; j++) labels.push(label)
  })
  const taken = existing.map(round6)
  const out: [number, string][] = []
  const warnings: ['existing_gcode_at_layer', number][] = []
  for (const [z, labels] of [...groups].sort(([a], [b]) => a - b)) {
    if (taken.some((e) => Math.abs(z - e) < 1e-3))
      warnings.push(['existing_gcode_at_layer', z])
    else out.push([z, pauseText(labels)])
  }
  return [out, warnings]
}
