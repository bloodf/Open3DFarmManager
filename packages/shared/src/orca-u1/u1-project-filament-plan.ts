// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

export interface ProjectSyncSlot {
  readonly type?: string | null
  readonly colour?: string | null
  readonly preset?: string | null
  readonly loaded?: boolean
}
export interface ProjectFilament {
  readonly preset?: string | null
  readonly colour?: string | null
}
export interface ProjectSyncStep {
  readonly slot: number
  readonly type: string
  readonly current: string
  readonly preset: string | null
  readonly colour: string | null
}
export type ProjectFilamentPlan =
  | {
      readonly kind: 'planned'
      readonly steps: readonly ProjectSyncStep[]
      readonly count: number
      readonly add: number
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'invalid-input' | 'too-many-items' | 'input-too-large'
    }

const families: Readonly<Record<string, string>> = {
  PLA: 'PLA',
  'PLA-CF': 'PLA-CF',
  'PLA SILK': 'PLA Silk',
  'PLA-SILK': 'PLA Silk',
  'PLA MATTE': 'PLA Matte',
  'PLA HIGH SPEED': 'PLA High Speed',
  'PLA-HS': 'PLA High Speed',
  'PLA HS': 'PLA High Speed',
  ABS: 'ABS',
  ASA: 'ASA',
  PETG: 'PETG',
  PET: 'PETG',
  PCTG: 'PCTG',
  PA: 'PA',
  NYLON: 'PA',
  'PA-CF': 'PA-CF',
  PPA: 'PPA-CF',
  'PPA-CF': 'PPA-CF',
  'PPA-GF': 'PPA-GF',
  PC: 'PC',
  PE: 'PE',
  PP: 'PP',
  PVA: 'PVA',
  HIPS: 'HIPS',
  BVOH: 'BVOH',
  TPU: 'TPU',
  EVA: 'EVA',
  PHA: 'PHA',
  COPE: 'CoPE',
  SBS: 'SBS',
}
const familyNames = Object.keys(families).sort((a, b) => b.length - a.length)
function genericPreset(
  material: string,
  available: readonly string[] | null,
): string | null {
  const text = material.trim().replace(/\s+/g, ' ').toUpperCase()
  const key = familyNames.find((name) => {
    const pattern = new RegExp(`(^|[^A-Z0-9])${name}(?=$|[^A-Z0-9])`)
    return pattern.test(text)
  })
  const family = families[text] ?? (key ? families[key] : undefined)
  if (!family) return null
  const name = `Generic ${family}`
  if (available === null || available.includes(name)) return name
  return (
    available.find((candidate) => candidate.startsWith(`${name} @`)) ?? null
  )
}
function colour(value: string | null | undefined): string | null {
  const match = /^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(
    (value ?? '').trim(),
  )
  return match ? `#${match[1]?.toUpperCase()}` : null
}
function validText(value: unknown): value is string | null | undefined {
  return value == null || typeof value === 'string'
}
/** Plan project changes only. The caller decides whether and how to apply them. */
export function planProjectFilaments(input: {
  readonly printer: readonly ProjectSyncSlot[]
  readonly project: readonly ProjectFilament[]
  readonly available?: readonly string[] | null
  readonly keepPositions?: boolean
}): ProjectFilamentPlan {
  if (
    !input ||
    !Array.isArray(input.printer) ||
    !Array.isArray(input.project) ||
    (input.available != null && !Array.isArray(input.available)) ||
    (input.keepPositions !== undefined &&
      typeof input.keepPositions !== 'boolean')
  )
    return { kind: 'refused', reason: 'invalid-input' }
  if (
    input.printer.length > 256 ||
    input.project.length > 256 ||
    (input.available?.length ?? 0) > 4096
  )
    return { kind: 'refused', reason: 'too-many-items' }
  const texts: string[] = []
  for (const slot of input.printer) {
    if (
      !slot ||
      typeof slot !== 'object' ||
      Array.isArray(slot) ||
      !validText(slot.type) ||
      !validText(slot.preset) ||
      !validText(slot.colour) ||
      (slot.loaded !== undefined && typeof slot.loaded !== 'boolean')
    )
      return { kind: 'refused', reason: 'invalid-input' }
    texts.push(slot.type ?? '', slot.preset ?? '', slot.colour ?? '')
  }
  for (const slot of input.project) {
    if (
      !slot ||
      typeof slot !== 'object' ||
      Array.isArray(slot) ||
      !validText(slot.preset) ||
      !validText(slot.colour)
    )
      return { kind: 'refused', reason: 'invalid-input' }
    texts.push(slot.preset ?? '', slot.colour ?? '')
  }
  for (const name of input.available ?? []) {
    if (typeof name !== 'string')
      return { kind: 'refused', reason: 'invalid-input' }
    texts.push(name)
  }
  if (
    texts.some((text) => text.length > 1024) ||
    texts.reduce((sum, text) => sum + text.length, 0) > 1024 * 1024
  )
    return { kind: 'refused', reason: 'input-too-large' }
  const available = input.available ?? null
  const steps: ProjectSyncStep[] = []
  for (const [index, slot] of input.printer.entries()) {
    if (slot.loaded === false) continue
    const number = input.keepPositions ? index + 1 : steps.length + 1
    const now = input.project[number - 1]
    let wanted: string | null = slot.preset || ''
    if (!wanted || (available !== null && !available.includes(wanted)))
      wanted = genericPreset(slot.type ?? '', available)
    const nextColour = colour(slot.colour)
    steps.push({
      slot: number,
      type: slot.type || '',
      current: now?.preset || '',
      preset: wanted && wanted !== now?.preset ? wanted : null,
      colour:
        nextColour && nextColour !== colour(now?.colour) ? nextColour : null,
    })
  }
  const needed = steps.at(-1)?.slot ?? 0
  return {
    kind: 'planned',
    steps,
    count: input.project.length,
    add: Math.max(0, needed - input.project.length),
  }
}
