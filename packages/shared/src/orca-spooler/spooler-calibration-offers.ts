// SPDX-License-Identifier: GPL-3.0-only
// Spooler - Spoolman inventory for OrcaSlicer, a fork of Spoolio
// Copyright (C) 2026 Dan J Moore
// Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors
//
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/spoolman_sync.py
// (parse_calibration_mode, calibration_mode, _asks, _save_asks, calibration_asks, _calib_mark,
// offer_calibration, answer_calibration and its nested done callback), with the key and unit
// tables it reads from plugin/spooler/filament_profiles.py at the same revision.
// The upstream LICENSE and NOTICE (including the previous MIT notice) are kept in
// third_party/orca-ports/spooler-calibration-offers/. This GPL-3.0-only module is combined with
// the AGPL-3.0-or-later OpenFarm work under section 13 of both licences.
//
// Modifications, 2026-12-04:
// - The plugin globals (_core settings, _calib_lock, _plate_check, _i18n, start_send) are
//   replaced by an explicit settings snapshot in and typed results out: a settings patch to
//   apply atomically against that same snapshot, and effect intents (notice, page message,
//   send request). Nothing here writes settings, sends to Spoolman or retries on its own.
// - The nested `done` callback of answer_calibration is exported as answer_calibration_done,
//   taking the snapshot read when the send finished.
// - Python str() of persisted values and Python truthiness are reproduced by private helpers;
//   Python exceptions on corrupt settings are raised as CalibrationSettingsError.

export const CALIBRATION_MODES = ['ask', 'auto', 'never'] as const
export type CalibrationMode = (typeof CALIBRATION_MODES)[number]

/** filament_profiles.BED_TEMP_KEYS: every bed plate type, then the initial-layer variant. */
const BED_TEMP_KEYS: readonly string[] = [
  'cool',
  'eng',
  'hot',
  'supertack',
  'textured_cool',
  'textured',
].flatMap((plate) =>
  ['', '_initial_layer'].map((layer) => `${plate}_plate_temp${layer}`),
)

/** filament_profiles.ORCA_SETTINGS_KEYS: the only keys a persisted change set may carry. */
export const ORCA_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  ...BED_TEMP_KEYS,
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'filament_flow_ratio',
  'filament_max_volumetric_speed',
  'pressure_advance',
  'enable_pressure_advance',
  'filament_retraction_length',
  'filament_retraction_speed',
  'filament_deretraction_speed',
  'filament_z_hop',
  'filament_ironing_flow',
  'filament_ironing_speed',
  'filament_ironing_spacing',
  'filament_ironing_inset',
  'fan_min_speed',
  'fan_max_speed',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'filament_shrink',
  'temperature_vitrification',
  'filament_density',
  'filament_diameter',
  'filament_cost',
  'filament_shrinkage_compensation_z',
  'filament_notes',
  'nozzle_temperature_range_low',
  'nozzle_temperature_range_high',
  'chamber_temperature',
  'overhang_fan_speed',
  'close_fan_the_first_x_layers',
  'full_fan_speed_layer',
  'additional_cooling_fan_speed',
  'filament_minimal_purge_on_wipe_tower',
])

function unitsFor(keys: readonly string[], unit: string): [string, string][] {
  return keys.map((key) => [key, unit])
}

/**
 * spoolman_sync.CALIBRATION_UNITS: OrcaSlicer's own units for these settings, shown beside the
 * values in a prompt. The calibration fields with an empty unit (flow ratio, pressure advance)
 * are left out, as upstream does, so they read as "".
 */
export const CALIBRATION_UNITS: Readonly<Record<string, string>> =
  Object.freeze(
    Object.fromEntries([
      ['filament_max_volumetric_speed', 'mm³/s'],
      ...unitsFor(
        [
          ...BED_TEMP_KEYS,
          'nozzle_temperature',
          'nozzle_temperature_initial_layer',
          'nozzle_temperature_range_low',
          'nozzle_temperature_range_high',
          'chamber_temperature',
          'temperature_vitrification',
        ],
        '°C',
      ),
      ...unitsFor(
        [
          'filament_retraction_speed',
          'filament_deretraction_speed',
          'filament_ironing_speed',
          'slow_down_min_speed',
        ],
        'mm/s',
      ),
      ...unitsFor(
        [
          'filament_retraction_length',
          'filament_z_hop',
          'filament_ironing_spacing',
          'filament_ironing_inset',
          'filament_diameter',
        ],
        'mm',
      ),
      ...unitsFor(
        [
          'fan_min_speed',
          'fan_max_speed',
          'overhang_fan_speed',
          'additional_cooling_fan_speed',
        ],
        '%',
      ),
      ['filament_density', 'g/cm³'],
      ['slow_down_layer_time', 's'],
      ['filament_minimal_purge_on_wipe_tower', 'mm³'],
    ]),
  )

/**
 * Raised where the upstream code would raise on a corrupt settings value. writtenPatch is what
 * upstream had already written before raising (a Skip takes the set off the waiting list first);
 * it is reported, not applied, so the caller decides.
 */
export class CalibrationSettingsError extends Error {
  readonly writtenPatch: CalibrationSettingsPatch | null

  constructor(
    message: string,
    writtenPatch: CalibrationSettingsPatch | null = null,
  ) {
    super(message)
    this.name = 'CalibrationSettingsError'
    this.writtenPatch = writtenPatch
  }
}

/** The settings snapshot read under one hold of the caller's calibration lock. */
export type CalibrationSettings = Readonly<Record<string, unknown>>

/** One setting's change: [new value, old value], both as OrcaSlicer text. */
export type CalibrationPair = readonly [string, string]
/** A change set: {OrcaSlicer setting: [new, old]}. */
export type CalibrationChanges = Readonly<Record<string, CalibrationPair>>

export interface CalibrationAskChange {
  readonly key: string
  readonly old: string
  readonly new: string
  readonly unit: string
}

export interface CalibrationAsk {
  readonly name: string
  readonly changes: readonly CalibrationAskChange[]
}

export interface CalibrationAsksMessage {
  readonly type: 'calibration'
  readonly asks: readonly CalibrationAsk[]
}

/** Top-level settings keys to merge, the way _core.update_settings merges them. */
export type CalibrationSettingsPatch = Readonly<{
  calibration_asks?: Record<string, Record<string, [string, string]>>
  calibration_skipped?: Record<string, unknown>
}>

export type CalibrationEffect =
  | {
      /** _plate_check.push_notice; template is the untranslated upstream text. */
      readonly kind: 'notice'
      readonly level: 'info'
      readonly template: 'Spooler: {name} has new calibrated values. Open Spooler to save them to Spoolman or skip them.'
      readonly params: { readonly name: string }
    }
  | {
      /** _plate_check.send_plate_message: broadcast to the page. */
      readonly kind: 'plate_message'
      readonly message: CalibrationAsksMessage
    }
  | {
      /** The answer's post(): a reply to the page that asked. */
      readonly kind: 'post'
      readonly message:
        CalibrationAsksMessage | Readonly<Record<string, unknown>>
    }

// --- Python semantics the upstream code relies on --------------------------------------------

type PyDict = Readonly<Record<string, unknown>>

function isPyDict(value: unknown): value is PyDict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Python bool(): None, False, 0, "", empty list and empty dict are false; NaN is true. */
function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  if (isPyDict(value)) return Object.keys(value).length > 0
  return true
}

function pyTypeName(value: unknown): string {
  if (typeof value === 'string') return 'str'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number')
    return Number.isInteger(value) ? 'int' : 'float'
  if (Array.isArray(value)) return 'list'
  return typeof value
}

/** repr() of a float, from the shortest round-trip digits JavaScript also uses. */
function pyFloatRepr(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf'
  const sign = value < 0 || Object.is(value, -0) ? '-' : ''
  const [mantissa = '0', exponentText = '0'] = Math.abs(value)
    .toExponential()
    .split('e')
  const digits = mantissa.replace('.', '')
  const exponent = Number(exponentText)
  if (exponent < -4 || exponent >= 16) {
    const fraction = digits.length > 1 ? `.${digits.slice(1)}` : ''
    const magnitude = String(Math.abs(exponent)).padStart(2, '0')
    return `${sign}${digits[0]}${fraction}e${exponent < 0 ? '-' : '+'}${magnitude}`
  }
  if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`
  const whole = digits.padEnd(exponent + 1, '0')
  const fraction = digits.slice(exponent + 1)
  return `${sign}${whole.slice(0, exponent + 1)}.${fraction || '0'}`
}

function pyStrRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
  let out = quote
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (char === '\\' || char === quote) out += `\\${char}`
    else if (char === '\n') out += '\\n'
    else if (char === '\r') out += '\\r'
    else if (char === '\t') out += '\\t'
    else if (code < 0x20 || (code >= 0x7f && code < 0xa0))
      out += `\\x${code.toString(16).padStart(2, '0')}`
    else out += char
  }
  return out + quote
}

function pyRepr(value: unknown): string {
  return typeof value === 'string' ? pyStrRepr(value) : pyStr(value)
}

/**
 * Python str() of a JSON value. Safe integers print as Python ints, because JSON.parse has
 * already dropped the int/float distinction (1.0 reads as 1); other numbers print as Python
 * float repr. Known gaps: JSON integers beyond 2^53 print in float form, and string repr only
 * escapes C0/C1 controls, not every non-printable Unicode character Python escapes.
 */
function pyStr(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? String(value) : pyFloatRepr(value)
  }
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(', ')}]`
  if (isPyDict(value)) {
    return `{${Object.entries(value)
      .map(([key, item]) => `${pyStrRepr(key)}: ${pyRepr(item)}`)
      .join(', ')}}`
  }
  return String(value)
}

/** `settings.get(key) or {}` followed by a mapping operation: a truthy non-dict raises upstream. */
function mappingOrEmpty(value: unknown, operation: string): PyDict {
  if (!pyTruthy(value)) return {}
  if (isPyDict(value)) return value
  throw new CalibrationSettingsError(
    `calibration_skipped is a ${pyTypeName(value)}, not a mapping (${operation})`,
  )
}

/** Python `name in value` for the truthy non-dict containers upstream may meet. */
function pyContains(container: unknown, name: string): boolean {
  if (isPyDict(container)) return Object.hasOwn(container, name)
  if (typeof container === 'string') return container.includes(name)
  if (Array.isArray(container)) return container.some((item) => item === name)
  throw new CalibrationSettingsError(
    `calibration_skipped is a ${pyTypeName(container)}, which supports no membership test`,
  )
}

function sameChanges(
  left: Readonly<Record<string, CalibrationPair>> | undefined,
  right: CalibrationChanges,
): boolean {
  if (left === undefined) return false
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  return leftKeys.every((key) => {
    const a = left[key]
    const b = Object.hasOwn(right, key) ? right[key] : undefined
    return (
      a !== undefined &&
      Array.isArray(b) &&
      b.length === 2 &&
      a[0] === b[0] &&
      a[1] === b[1]
    )
  })
}

function sameMark(
  skipped: unknown,
  mark: Readonly<Record<string, string>>,
): boolean {
  if (!isPyDict(skipped)) return false
  const keys = Object.keys(skipped)
  if (keys.length !== Object.keys(mark).length) return false
  return keys.every(
    (key) => Object.hasOwn(mark, key) && skipped[key] === mark[key],
  )
}

// --- Ported functions ------------------------------------------------------------------------

/** Any value other than an exact known mode reads as "ask". */
export function parse_calibration_mode(value: unknown): CalibrationMode {
  return typeof value === 'string' &&
    (CALIBRATION_MODES as readonly string[]).includes(value)
    ? (value as CalibrationMode)
    : 'ask'
}

/** Save calibrated values to Spoolman: ask (the default), auto or never. */
export function calibration_mode(
  settings: CalibrationSettings,
): CalibrationMode {
  return parse_calibration_mode(settings['save_calibration'])
}

type AskEntries = [string, Record<string, CalibrationPair>][]

/**
 * _asks: change sets waiting for Save or Skip, oldest first. Pairs that are not two-item lists
 * and keys outside ORCA_SETTINGS_KEYS are dropped; a set left empty is dropped.
 */
function _asks(settings: CalibrationSettings): AskEntries {
  const saved = settings['calibration_asks']
  const asks: AskEntries = []
  for (const [name, changes] of isPyDict(saved) ? Object.entries(saved) : []) {
    if (!isPyDict(changes)) continue
    const kept: Record<string, CalibrationPair> = {}
    for (const [key, pair] of Object.entries(changes)) {
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        ORCA_SETTINGS_KEYS.has(key)
      ) {
        kept[key] = [pyStr(pair[0]), pyStr(pair[1])]
      }
    }
    asks.push([name, kept])
  }
  return asks.filter(([, changes]) => Object.keys(changes).length > 0)
}

/** _save_asks: the patch that stores the waiting change sets, pairs as lists. */
function _save_asks(asks: AskEntries): CalibrationSettingsPatch {
  return {
    calibration_asks: Object.fromEntries(
      asks.map(([name, changes]) => [
        name,
        Object.fromEntries(
          Object.entries(changes).map(([key, pair]) => [
            key,
            [pair[0], pair[1]],
          ]),
        ),
      ]),
    ),
  }
}

function withPatch(
  settings: CalibrationSettings,
  patch: CalibrationSettingsPatch,
): CalibrationSettings {
  return { ...settings, ...patch }
}

/** The change sets waiting on the page, oldest first, each one's settings sorted by key. */
export function calibration_asks(
  settings: CalibrationSettings,
): CalibrationAsk[] {
  return _asks(settings).map(([name, changes]) => ({
    name,
    changes: Object.keys(changes)
      .sort()
      .map((key) => {
        const [next, old] = changes[key] as CalibrationPair
        return { key, old, new: next, unit: CALIBRATION_UNITS[key] ?? '' }
      }),
  }))
}

function _calib_mark(
  changes: Readonly<Record<string, CalibrationPair>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(changes).map(([key, [next]]) => [key, next]),
  )
}

function asksMessage(settings: CalibrationSettings): CalibrationAsksMessage {
  return { type: 'calibration', asks: calibration_asks(settings) }
}

export type OfferCalibrationResult =
  | {
      /** Skipped with these exact values, or already waiting as it is: nothing to do. */
      readonly status: 'unchanged'
    }
  | {
      readonly status: 'offered'
      readonly patch: CalibrationSettingsPatch
      readonly effects: readonly CalibrationEffect[]
    }

/**
 * Put a change set up for Save or Skip on the page, unless it was skipped or is already waiting
 * as it is. A new set for the same preset replaces the waiting one and becomes the newest.
 */
export function offer_calibration(
  settings: CalibrationSettings,
  target: string,
  changes: CalibrationChanges,
): OfferCalibrationResult {
  const skipped = mappingOrEmpty(settings['calibration_skipped'], 'get')
  if (
    sameMark(
      Object.hasOwn(skipped, target) ? skipped[target] : undefined,
      _calib_mark(changes),
    )
  ) {
    return { status: 'unchanged' }
  }
  const asks = _asks(settings)
  const waiting = asks.find(([name]) => name === target)?.[1]
  if (sameChanges(waiting, changes)) return { status: 'unchanged' }
  const patch = _save_asks([
    ...asks.filter(([name]) => name !== target),
    [target, { ...changes }],
  ])
  return {
    status: 'offered',
    patch,
    effects: [
      {
        kind: 'notice',
        level: 'info',
        template:
          'Spooler: {name} has new calibrated values. Open Spooler to save them to Spoolman or skip them.',
        params: { name: target },
      },
      {
        kind: 'plate_message',
        message: asksMessage(withPatch(settings, patch)),
      },
    ],
  }
}

/** The page's answer: {"type": "calibration_skip" | anything else, "name": preset}. */
export type CalibrationAnswer = Readonly<Record<string, unknown>>

export type AnswerCalibrationResult =
  | {
      /** Skip, or nothing waiting under that name: reply with the waiting sets. */
      readonly status: 'answered'
      readonly name: string
      readonly patch: CalibrationSettingsPatch | null
      readonly effects: readonly CalibrationEffect[]
    }
  | {
      /**
       * Save: the set has been taken off the waiting list (patch) and must be sent the usual way
       * (read again and merged just before writing). Report the outcome to
       * answer_calibration_done; it is not retried here.
       */
      readonly status: 'send'
      readonly name: string
      readonly changes: Readonly<Record<string, CalibrationPair>>
      readonly patch: CalibrationSettingsPatch
    }

/**
 * The page's Save or Skip for one waiting change set. Save hands it to a send; Skip remembers
 * the values so the same ones aren't asked again.
 */
export function answer_calibration(
  settings: CalibrationSettings,
  data: CalibrationAnswer,
): AnswerCalibrationResult {
  const rawName = data['name']
  const name = pyTruthy(rawName) ? pyStr(rawName) : ''
  const skip = data['type'] === 'calibration_skip'
  const asks = _asks(settings)
  const index = asks.findIndex(([waiting]) => waiting === name)
  const changes = index >= 0 ? asks[index]?.[1] : undefined
  let patch: CalibrationSettingsPatch | null = null
  if (changes !== undefined) {
    patch = _save_asks(asks.filter((_, i) => i !== index))
    if (skip) {
      let skipped: PyDict
      try {
        skipped = mappingOrEmpty(settings['calibration_skipped'], 'unpack')
      } catch (error) {
        if (error instanceof CalibrationSettingsError) {
          throw new CalibrationSettingsError(error.message, patch)
        }
        throw error
      }
      patch = {
        ...patch,
        calibration_skipped: { ...skipped, [name]: _calib_mark(changes) },
      }
    }
  }
  if (changes === undefined || skip) {
    const after = patch === null ? settings : withPatch(settings, patch)
    return {
      status: 'answered',
      name,
      patch,
      effects: [{ kind: 'post', message: asksMessage(after) }],
    }
  }
  return {
    status: 'send',
    name,
    changes,
    patch: patch as CalibrationSettingsPatch,
  }
}

export interface AnswerCalibrationDoneResult {
  readonly patch: CalibrationSettingsPatch | null
  readonly effects: readonly CalibrationEffect[]
}

/**
 * answer_calibration's done callback, with the settings read when the send finished. A send
 * that did not succeed puts the set back as the newest, unless a newer set for the preset
 * already replaced it; a successful one forgets an earlier Skip of that preset.
 */
export function answer_calibration_done(
  settings: CalibrationSettings,
  name: string,
  changes: Readonly<Record<string, CalibrationPair>>,
  result: Readonly<Record<string, unknown>>,
): AnswerCalibrationDoneResult {
  let patch: CalibrationSettingsPatch | null = null
  if (!pyTruthy(result['ok'])) {
    const asks = _asks(settings)
    if (!asks.some(([waiting]) => waiting === name)) {
      patch = _save_asks([...asks, [name, changes]])
    }
  } else {
    const skippedValue = settings['calibration_skipped']
    if (pyTruthy(skippedValue) && pyContains(skippedValue, name)) {
      const skipped = mappingOrEmpty(skippedValue, 'items')
      patch = {
        calibration_skipped: Object.fromEntries(
          Object.entries(skipped).filter(([key]) => key !== name),
        ),
      }
    }
  }
  const after = patch === null ? settings : withPatch(settings, patch)
  return {
    patch,
    effects: [
      { kind: 'post', message: result },
      { kind: 'post', message: asksMessage(after) },
    ],
  }
}
