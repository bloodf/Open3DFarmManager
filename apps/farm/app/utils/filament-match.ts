// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
// OuiSpool paint inputs (MIT, Copyright (c) 2026 bloodf; see notices/orca-ui-foundation-MIT.txt).

/**
 * Whether the filament a job asks for is what a printer slot holds, with the
 * sentence that says so. The result is always text: colour and the drawn reel
 * are only support. Nothing is guessed: a missing material or colour is
 * reported as such, never assumed equal or different.
 */
export type FilamentRequirement = {
  type?: string | undefined
  /** `#RRGGBB` as the slicer wrote it. */
  colour?: string | undefined
}

export type FilamentSlot = {
  materialType?: string | undefined
  /** `RRGGBBAA`, as the Connector reports it. */
  colorHex?: string | undefined
}

export type MatchedSlot = {
  /** The slot's identity, for example "Slot 2". */
  label: string
  materialType?: string | undefined
  /** `RRGGBBAA`, as the Connector reports it. */
  colorHex?: string | undefined
  /** OuiSpool winding colours; independent of the colour used for matching. */
  colors?: string[] | null | undefined
  direction?: 'coaxial' | 'longitudinal' | null | undefined
  remainingPercent?: number | null | undefined
  /** Percentage Spoolman reports for the slot's active spool, 0 to 100. */
  spoolmanRemainingPercent?: number | null | undefined
  spoolmanRemainingWeight?: number | null | undefined
  spoolmanInitialWeight?: number | null | undefined
}

export type FilamentMatchKind =
  | 'match'
  | 'colour-differs'
  | 'colour-unknown'
  | 'material-differs'
  | 'material-unknown'
  | 'no-slot'

export type FilamentMatchResult = {
  kind: FilamentMatchKind
  tone: 'ok' | 'warn' | 'unknown'
  text: string
}

const COLOUR = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i

// Source type_score distinguishes variants from unrelated materials. Variants
// still require confirmation here because matching presets is not proof that
// the loaded filament is interchangeable with the file's requirement.
const MATERIAL_ALIASES: Record<string, string> = {
  'PLA+': 'PLA',
  PLAPLUS: 'PLA',
  PLAPRO: 'PLA',
  HSPLA: 'PLA',
  PLAHS: 'PLA',
  SILKPLA: 'PLA',
  PLASILK: 'PLA',
  MATTEPLA: 'PLA',
  PLAMATTE: 'PLA',
  'PETG+': 'PETG',
  HSPETG: 'PETG',
  PETGHS: 'PETG',
  PETGHF: 'PETG',
  'ABS+': 'ABS',
  NYLON: 'PA',
}

function variantMaterialKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9+]/g, '')
}

function isMaterialVariant(candidate: string, material: string): boolean {
  const have = variantMaterialKey(candidate)
  const want = variantMaterialKey(material)
  const alias = variantMaterialKey(MATERIAL_ALIASES[want] ?? material)
  return Boolean(
    have &&
    [want, alias].some(
      (key) => key && (have.startsWith(key) || key.startsWith(have)),
    ),
  )
}

/** Six lower-case hex digits, or undefined when the value is not a colour. */
export function normalizeColour(value: string | undefined): string | undefined {
  // RegExp.exec would turn a number or an array into text and accept it.
  if (typeof value !== 'string') return undefined
  const six = COLOUR.exec(value.trim())
  return six ? six[1]!.toLowerCase() : undefined
}

/** `#rrggbb` ready to paint from a Connector `RRGGBBAA`, else undefined. */
export function slotPaint(colorHex: string | undefined): string | undefined {
  const six = normalizeColour(colorHex)
  return six ? `#${six}` : undefined
}

/** Validate paint inputs before handing them to the pinned OuiSpool port. */
export function matchedSlotAppearance(slot: MatchedSlot | null | undefined) {
  const color = slotPaint(slot?.colorHex) ?? null
  const colors = Array.isArray(slot?.colors)
    ? slot.colors.flatMap((value) => {
        const paint = slotPaint(value)
        return paint ? [paint] : []
      })
    : []
  const direction =
    slot?.direction === 'coaxial' || slot?.direction === 'longitudinal'
      ? slot.direction
      : null
  const visibleColors =
    colors.length > 1
      ? colors
      : [color ?? colors[0]].filter(
          (value): value is string => typeof value === 'string',
        )
  const winding = direction ?? 'lado a lado'
  return {
    color,
    colors,
    direction,
    label:
      visibleColors.length > 1
        ? `Cores ${visibleColors.join(', ')} (${winding})`
        : visibleColors[0]
          ? `Cor ${visibleColors[0]}`
          : 'Cor não informada',
  }
}

/** The material as compared; undefined when the value is not text. */
function materialKey(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().toLowerCase() : undefined
}

export function matchFilament(
  required: FilamentRequirement,
  slot: FilamentSlot | null | undefined,
): FilamentMatchResult {
  if (!slot)
    return {
      kind: 'no-slot',
      tone: 'unknown',
      text: 'Nenhum slot escolhido para este filamento.',
    }
  const wantType = materialKey(required.type)
  const haveType = materialKey(slot.materialType)
  if (!wantType || !haveType)
    return {
      kind: 'material-unknown',
      tone: 'unknown',
      text: !haveType
        ? 'O slot não informa o material: não dá para conferir.'
        : 'O arquivo não informa o material: não dá para conferir.',
    }
  if (wantType !== haveType)
    return {
      kind: 'material-differs',
      tone: 'warn',
      text: isMaterialVariant(haveType, wantType)
        ? `Variante de material: o arquivo pede ${required.type}, o slot tem ${slot.materialType}. Confira antes de usar.`
        : `Material diferente: o arquivo pede ${required.type}, o slot tem ${slot.materialType}.`,
    }
  const wantColour = normalizeColour(required.colour)
  const haveColour = normalizeColour(slot.colorHex)
  if (!wantColour || !haveColour)
    return {
      kind: 'colour-unknown',
      tone: 'unknown',
      text: 'Material igual. A cor não foi informada nos dois lados: confira a cor.',
    }
  if (wantColour !== haveColour)
    return {
      kind: 'colour-differs',
      tone: 'warn',
      text: 'Material igual, cor diferente.',
    }
  return { kind: 'match', tone: 'ok', text: 'Combina: material e cor iguais.' }
}
