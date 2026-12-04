// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/session.py.

const magnetGrades = ['N35', 'N42', 'N52', 'ferrite'] as const
const fridgeSurfaces = ['steel', 'stainless', 'board'] as const

export type MagnetGrade = (typeof magnetGrades)[number]
export type FridgeSurface = (typeof fridgeSurfaces)[number]

type HoldChoiceSettings = {
  readonly magnet_grade?: MagnetGrade
  readonly fridge_surface?: FridgeSurface
}

export class HoldChoiceError extends Error {
  readonly code = 'bad_request'

  constructor(readonly detail: string) {
    super(detail)
    this.name = 'HoldChoiceError'
  }
}

function requestChoice<Choice extends string>(
  args: Readonly<Record<string, unknown>>,
  key: keyof HoldChoiceSettings,
  choices: readonly Choice[],
): Choice | undefined {
  if (!Object.hasOwn(args, key)) return undefined

  const supplied = args[key]
  const choice = choices.find((value) => value === supplied)
  if (choice === undefined)
    throw new HoldChoiceError(`${key} is one of ${choices.join(', ')}`)

  return choice
}

/** Resolves a request's grade and surface against validated settings. */
export function holdChoice(
  args: Readonly<Record<string, unknown>>,
  settings: HoldChoiceSettings,
): readonly [MagnetGrade, FridgeSurface] {
  const grade = requestChoice(args, 'magnet_grade', magnetGrades)
  const surface = requestChoice(args, 'fridge_surface', fridgeSurfaces)
  return [
    grade ?? settings.magnet_grade ?? 'N35',
    surface ?? settings.fridge_surface ?? 'steel',
  ]
}
