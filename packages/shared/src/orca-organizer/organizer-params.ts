// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

export const ORGANIZER_MAX_COPIES = 300

/** Spacing and resolution are in mm; step is in degrees. */
export interface OrganizerParams {
  plate: unknown
  spacing: unknown
  step: unknown
  res: unknown
  copies: unknown
  center: unknown
  refine: unknown
  fill: unknown
}

export class OrganizerParamsError extends Error {
  constructor(
    message: string,
    readonly code: 'bad_number' | 'bad_step' | 'bad_res' | 'bad_copies',
    readonly details: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'OrganizerParamsError'
  }
}

function validNumber(value: unknown, strict: boolean): boolean {
  let parsed: number
  if (typeof value === 'number') parsed = value
  else if (typeof value === 'string') {
    const text = value.trim()
    const digits = String.raw`\d(?:_?\d)*`
    const decimal = new RegExp(
      String.raw`^[+-]?(?:${digits}(?:\.(?:${digits})?)?|\.${digits})(?:[eE][+-]?${digits})?$`,
    )
    if (!decimal.test(text)) return false
    parsed = Number(text.replaceAll('_', ''))
  } else return false
  return Number.isFinite(parsed) && (strict ? parsed > 0 : parsed >= 0)
}

/** Validate in upstream order and return the same object without converting values. */
export function checkOrganizerParams<T extends OrganizerParams>(params: T): T {
  if (
    typeof params.plate !== 'number' ||
    !Number.isInteger(params.plate) ||
    params.plate < 1
  )
    throw new RangeError('plate must be a whole number >= 1')
  for (const [name, code, strict] of [
    ['spacing', 'bad_number', false],
    ['step', 'bad_step', false],
    ['res', 'bad_res', true],
  ] as const) {
    if (!validNumber(params[name], strict))
      throw new OrganizerParamsError(
        `${name} must be a finite number ${strict ? '>' : '>='} 0`,
        code,
        { name, minimum: 0, strict },
      )
  }
  if (
    typeof params.copies !== 'number' ||
    !Number.isInteger(params.copies) ||
    params.copies < 1 ||
    params.copies > ORGANIZER_MAX_COPIES
  )
    throw new OrganizerParamsError(
      'copies must be a whole number from 1 to 300',
      'bad_copies',
      { max: ORGANIZER_MAX_COPIES },
    )
  for (const name of ['center', 'refine', 'fill'] as const) {
    if (typeof params[name] !== 'boolean')
      throw new RangeError(`${name} must be True or False`)
  }
  return params
}
