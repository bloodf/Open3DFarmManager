// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import type { OrganizerArrangementReport } from './organizer-progress'

export type OrganizerCause = Readonly<
  { code: string } & Record<string, string | number | boolean | null>
>

export class OrganizerPlanError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details: Readonly<
      Record<string, string | number | boolean | null>
    > = {},
  ) {
    super(message)
  }
}

export function organizerErrorArgs(error: unknown): OrganizerCause {
  return error instanceof OrganizerPlanError
    ? { code: error.code, ...error.details }
    : { code: 'unexpected' }
}

const errors: Readonly<Record<string, readonly [string, string]>> = {
  bad_number: [
    'Spacing must be a number, 0 mm or more.',
    'Enter a value such as 2 and try again.',
  ],
  bad_step: [
    'The rotation step must be a number, 0° or more.',
    "Use a step such as 15, or 0 to keep each part's orientation, and try again.",
  ],
  bad_res: [
    'The grid size must be a number above 0 mm.',
    'Use a grid size such as 0.5 and try again.',
  ],
  bad_copies: [
    'The number of copies must be a whole number from 1 to {max}.',
    'Enter a number of copies such as 10, or leave it empty to fill the plate, and try again.',
  ],
  bad_rotation: [
    'Rotation must be automatic, only 90° steps or keep orientation.',
    'Choose one of the three options.',
  ],
  no_model: [
    'The project file has no 3D model.',
    'Save the project again in OrcaSlicer and retry.',
  ],
  bad_unit: [
    'The project uses {unit} as its unit; only millimetres can be arranged.',
    'Convert the model to millimetres in OrcaSlicer, save it and retry.',
  ],
  no_build: [
    'The project file has no build section.',
    'Save the project again in OrcaSlicer and retry.',
  ],
  build_layout: [
    "The project file's layout cannot be edited safely.",
    'Save the project again in OrcaSlicer (this rewrites the file) and retry.',
  ],
  plate_missing: [
    "Plate {plate} is not in the project's plate list.",
    'Select an existing plate and retry.',
  ],
  plate_gone: [
    'Plate {plate} does not exist: the project has {plates} {plate_word}.',
    'Select one of the existing plates and retry.',
  ],
  plate_empty: [
    'Plate {plate} has no printable objects.',
    'Select another plate, or add parts to this one.',
  ],
  bed_small: [
    'The bed is smaller than the {res:g} mm grid used to place parts.',
    "Check the printer's bed shape in OrcaSlicer.",
  ],
  spacing_large: [
    'A spacing of {spacing:g} mm leaves no room on this bed.',
    'Enter a spacing below {limit:g} mm and try again.',
  ],
  clearance_large: [
    "The plate prints by object, and the printer's extruder clearance radius of {clearance:g} mm leaves no room on this bed.",
    'Set the extruder clearance radius below {limit:g} mm in the printer settings, or print layer by layer, and try again.',
  ],
  missing_requirements: [
    'Arrange and Fill need {names}, which could not be loaded.',
    'Reinstall the plugin from Orca Cloud, restart OrcaSlicer and try again.',
  ],
}
const unexpected = [
  'Something unexpected went wrong.',
  'Try again. If it keeps happening, the details below help to diagnose it.',
] as const

function format(template: string, cause: OrganizerCause): string {
  return template.replace(
    /\{(\w+)(:g)?\}/g,
    (_match, key: string, general: string | undefined) => {
      const value =
        key === 'plate_word'
          ? cause.plates === 1
            ? 'plate'
            : 'plates'
          : cause[key]
      if (value === undefined)
        throw new Error(`Missing format argument: ${key}`)
      if (general) {
        if (typeof value !== 'number')
          throw new TypeError(`Expected number: ${key}`)
        if (!Number.isFinite(value))
          return Number.isNaN(value) ? 'nan' : value < 0 ? '-inf' : 'inf'
        if (Object.is(value, -0)) return '-0'
        const rounded = Number(value.toPrecision(6))
        const exponent =
          rounded === 0 ? 0 : Math.floor(Math.log10(Math.abs(rounded)))
        if (exponent < -4 || exponent >= 6) {
          const [mantissa, power] = rounded.toExponential().split('e')
          const parsedPower = Number(power)
          return `${mantissa}e${parsedPower < 0 ? '-' : '+'}${String(Math.abs(parsedPower)).padStart(2, '0')}`
        }
        return String(rounded)
      }
      return value === null
        ? 'None'
        : typeof value === 'boolean'
          ? value
            ? 'True'
            : 'False'
          : String(value)
    },
  )
}

export function organizerErrorEn(
  cause: OrganizerCause,
): readonly [string, string] {
  const messages = Object.hasOwn(errors, cause.code)
    ? errors[cause.code]
    : undefined
  return messages
    ? [format(messages[0], cause), format(messages[1], cause)]
    : unexpected
}

export function organizerFailureText(
  action: string,
  label: string,
  cause: OrganizerCause,
  detail: string,
): string {
  const [why, next] = organizerErrorEn(cause)
  const lines = [`${label}: could not ${action}.`, why, `Next: ${next}`]
  if (!Object.hasOwn(errors, cause.code)) lines.push(`Details: ${detail}`)
  return lines.join('\n')
}

export function organizerResultMsg(
  report: OrganizerArrangementReport,
  params: { copies: number; spacing: number; step: number },
) {
  return {
    placed: report.placed,
    added: report.added,
    by_object: report.addedByObject ?? {},
    limit: report.added >= params.copies && Boolean(report.added),
    max: params.copies,
    tower: Boolean(report.primeTower),
    clearance: report.spacing > params.spacing ? report.spacing : null,
    keep: params.step === 0,
    right: params.step === 90,
    unplaced: [...report.unplaced],
  }
}
