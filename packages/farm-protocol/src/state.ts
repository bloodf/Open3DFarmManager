import { z } from 'zod'
import {
  ExtendedControlAction,
  SpeedModes,
  ToolIndex,
  MACRO_PARAM_MAX_KEYS,
  MacroName,
  MacroParamName,
  MacroParamValue,
} from './control-actions.ts'
import { MachineProfile } from './machine-profile.ts'
import {
  isWellFormedJsonString,
  PRINTER_STRING_MAX_UNITS,
  REFUSAL_TEXT_PATTERN,
} from './string-bounds.ts'

export const ToolHeaters = z
  .array(
    z.strictObject({
      tool: ToolIndex,
      maxC: z.number().int().nonnegative().max(1000),
    }),
  )
  .min(1)
  .max(4)
  .refine(
    (heaters) =>
      new Set(heaters.map((heater) => heater.tool)).size === heaters.length,
  )
export type ToolHeaters = z.infer<typeof ToolHeaters>

export const PRINTER_HMS_MAX_ENTRIES = 64

export const FilamentUsage = z.strictObject({
  tool: z.string().min(1).max(32),
  millimetres: z.number().finite().nonnegative().optional(),
  grams: z.number().finite().nonnegative().optional(),
})
export type FilamentUsage = z.infer<typeof FilamentUsage>

const LocalWebUiOrigin = z
  .string()
  .max(512)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.origin === value &&
        !url.username &&
        !url.password
      )
    } catch {
      return false
    }
  }, 'Expected a credential-free local web UI origin')

export { firmwareUpdateAvailable } from './firmware.ts'

/**
 * Original RFID identity fields, as one printer reported them, kept beside the
 * display `rfid.tag`. Provenance is the field name; the literal keeps the
 * reported spelling (case, separators, byte array). An observation only: it
 * identifies no Spoolman spool, assigns nothing and feeds no command.
 */
export const RFID_EVIDENCE_MAX_FIELDS = 3
/** 64 hex digits: the display tag bound. */
export const RFID_EVIDENCE_MAX_TEXT = 64
/** 32 bytes print as 64 hex digits, the display tag bound. */
export const RFID_EVIDENCE_MAX_BYTES = 32

const BambuTagLiteral = z
  .string()
  .regex(/^[0-9a-fA-F]{8,64}$/)
  .refine((value) => !/^0+$/.test(value), 'All-zero tag is no identity')
const CardUidText = z
  .string()
  .min(1)
  .max(RFID_EVIDENCE_MAX_TEXT)
  .refine(
    (value) =>
      REFUSAL_TEXT_PATTERN.test(value) && isWellFormedJsonString(value),
    'Invalid card UID text',
  )
const CardUidBytes = z
  .array(z.number().int().min(0).max(255))
  .min(1)
  .max(RFID_EVIDENCE_MAX_BYTES)
  .refine((bytes) => bytes.some((byte) => byte !== 0), 'All-zero card UID')

export const RfidEvidenceIdentity = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('tray_uuid'), literal: BambuTagLiteral }),
  z.strictObject({ field: z.literal('tag_uid'), literal: BambuTagLiteral }),
  z.strictObject({
    field: z.literal('CARD_UID'),
    literal: z.union([CardUidText, CardUidBytes]),
    /** Physical U1 toolhead 0..3, never a logical filament index. */
    physicalHead: z.number().int().min(0).max(3),
  }),
])
export type RfidEvidenceIdentity = z.infer<typeof RfidEvidenceIdentity>

export const RfidEvidence = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('observed'),
    identities: z
      .array(RfidEvidenceIdentity)
      .min(1)
      .max(RFID_EVIDENCE_MAX_FIELDS)
      .refine(
        (items) =>
          new Set(items.map((item) => item.field)).size === items.length,
        'Duplicate identity field',
      ),
  }),
  /** A reported field could not be kept whole: no identity is offered. */
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: z.enum(['malformed', 'oversized']),
  }),
])
export type RfidEvidence = z.infer<typeof RfidEvidence>

function printerStateSchema(legacy: boolean) {
  const text = (max: number, min = 0, wireMax = PRINTER_STRING_MAX_UNITS) => {
    const schema = z.string().min(min).max(max)
    return legacy
      ? schema
      : schema.refine(
          (value) => value.length <= wireMax && isWellFormedJsonString(value),
          'Expected well-formed Unicode within the telemetry string limit',
        )
  }
  const localWebUiOrigin = legacy
    ? LocalWebUiOrigin
    : LocalWebUiOrigin.refine(
        (value) => value.length <= PRINTER_STRING_MAX_UNITS,
        'Local web UI origin exceeds the telemetry string limit',
      )
  const machine = legacy
    ? MachineProfile
    : MachineProfile.refine(
        (profile) =>
          profile.model === undefined || isWellFormedJsonString(profile.model),
        { path: ['model'], message: 'Invalid Unicode' },
      )
  const macroParamValue = legacy
    ? MacroParamValue
    : MacroParamValue.refine(isWellFormedJsonString, 'Invalid Unicode')
  const filamentUsage = legacy
    ? FilamentUsage
    : FilamentUsage.extend({ tool: text(32, 1) })

  return z
    .strictObject({
      macros: z.array(MacroName).max(50).optional(),
      /** Parameters each macro reads (`params.X`), with a literal default if any. */
      macroParams: z
        .record(
          MacroName,
          z
            .array(
              z.strictObject({
                name: MacroParamName,
                default: macroParamValue.optional(),
              }),
            )
            .max(MACRO_PARAM_MAX_KEYS),
        )
        .refine((value) => Object.keys(value).length <= 50)
        .optional(),
      controls: z
        .array(ExtendedControlAction)
        .max(ExtendedControlAction.options.length)
        .refine((actions) => new Set(actions).size === actions.length)
        .optional(),
      speedModes: SpeedModes.optional(),
      toolHeaters: ToolHeaters.optional(),
      identity: z
        .strictObject({
          vendor: text(255, 1).optional(),
          model: text(1024, 1).optional(),
          firmware: text(1024, 1).optional(),
        })
        .optional(),
      /** Sent on change only; never part of the live status snapshot. */
      machine: machine.optional(),
      firmware: z
        .strictObject({
          current: text(64, 1).optional(),
          latest: text(64, 1).optional(),
          updateAvailable: z.boolean().optional(),
          components: z
            .array(
              z.strictObject({
                name: text(64, 1),
                current: text(64, 1),
                latest: text(64, 1).optional(),
              }),
            )
            .max(16)
            .optional(),
        })
        .optional(),
      printerKey: text(PRINTER_STRING_MAX_UNITS, 1),
      linkHealth: z
        .strictObject({
          state: z.enum(['connected', 'reconnecting', 'offline']),
          lastSuccessAt: z.number().int().nonnegative().nullable(),
          p50Ms: z.number().finite().nonnegative().nullable(),
          p95Ms: z.number().finite().nonnegative().nullable(),
          reconnects: z.number().int().nonnegative(),
          lastErrorCode: z
            .string()
            .regex(/^[a-zA-Z0-9_.-]{1,64}$/)
            .nullable(),
        })
        .optional(),
      localWebUiOrigin: localWebUiOrigin.optional(),
      state: z.enum([
        'idle',
        'printing',
        'paused',
        'error',
        'offline',
        'unknown',
      ]),
      preformStatus: text(256, 1).optional(),
      statusMessage: text(256, 1, 256)
        .refine((value) => !value.includes('\0'), 'Invalid diagnostic text')
        .optional(),
      statusReason: z
        .enum([
          'anycubic-resin-simulated',
          'anycubic-resin-unqualified',
          'client-certificate-missing',
          'prusa-link-unqualified',
          'firmware-shutdown',
          'flashforge-simulated',
          'flashforge-unqualified',
          'halot-simulated',
          'halot-unqualified',
          'phrozen-simulated',
          'phrozen-unqualified',
          'printer-fault',
          'qidi-simulated',
          'qidi-unqualified',
        ])
        .optional(),
      alarms: z
        .strictObject({
          printError: z
            .string()
            .length(9)
            .regex(/^[0-9A-F]{4}-[0-9A-F]{4}$/)
            .nullable()
            .optional(),
          hmsCount: z
            .number()
            .int()
            .min(0)
            .max(PRINTER_HMS_MAX_ENTRIES)
            .nullable()
            .optional(),
          hmsCode: z
            .string()
            .length(19)
            .regex(/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/)
            .nullable()
            .optional(),
        })
        .optional(),
      progress: z.number().min(0).max(1).optional(),
      materials: z
        .array(
          z.strictObject({
            slot: text(32),
            materialType: text(64).optional(),
            colorHex: z
              .string()
              .regex(/^[0-9A-F]{8}$/)
              .optional(),
            remainingPercent: z.number().min(0).max(100).optional(),
            active: z.boolean().optional(),
            // Tag identity as the printer reports it. An observation only:
            // it identifies no Spoolman spool.
            rfid: z
              .strictObject({
                tag: text(64).optional(),
                sku: text(64).optional(),
              })
              .optional(),
            rfidEvidence: RfidEvidence.optional(),
            // Filament seen at the tray's feeder inlet, as the printer reports
            // it. An observation only: it proves no loaded or unloaded state.
            filamentInlet: z.boolean().optional(),
            filamentDiameterMm: z.number().finite().positive().optional(),
            filamentDensityGramsPerCm3: z
              .number()
              .finite()
              .positive()
              .optional(),
          }),
        )
        .max(17)
        .optional(),
      fans: z
        .strictObject({
          part: z.number().int().min(0).max(100).optional(),
          aux: z.number().int().min(0).max(100).optional(),
          chamber: z.number().int().min(0).max(100).optional(),
        })
        .optional(),
      light: z
        .strictObject({
          chamber: z.boolean().optional(),
        })
        .optional(),
      filename: text(255).optional(),
      printDuration: z.number().finite().nonnegative().optional(),
      totalDuration: z.number().finite().nonnegative().optional(),
      currentLayer: z.number().int().nonnegative().optional(),
      totalLayer: z.number().int().nonnegative().optional(),
      estimatedRemainingSeconds: z.number().finite().nonnegative().optional(),
      lastJob: z
        .strictObject({
          outcome: z.enum(['completed', 'cancelled', 'failed']),
          filename: text(255).optional(),
          printDuration: z.number().finite().nonnegative().optional(),
          totalDuration: z.number().finite().nonnegative().optional(),
          filamentUsedMillimetres: z.number().finite().nonnegative().optional(),
          filamentUsage: z.array(filamentUsage).max(17).optional(),
          /** Library version that was printed; absent for jobs started outside the library. */
          sha256: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .optional(),
          plate: z.number().int().min(1).max(1000).optional(),
          endedAt: z.number().int().nonnegative(),
        })
        .optional(),
      toolTemperatureCelsius: z.number().finite().optional(),
      bedTemperatureCelsius: z.number().finite().optional(),
      toolTargetsCelsius: z
        .array(
          z.strictObject({
            tool: z.number().int().min(0).max(999),
            target: z.number().finite(),
          }),
        )
        .min(1)
        .max(32)
        .optional(),
      chamberTemperatureCelsius: z.number().finite().optional(),
      chamberTargetCelsius: z.number().finite().optional(),
      runEnergyWh: z.number().finite().nonnegative().optional(),
      observedAt: z.number().int().nonnegative(),
    })
    .refine(
      (value) =>
        value.statusReason !== 'firmware-shutdown' || value.state === 'error',
      {
        path: ['statusReason'],
        message: 'Firmware shutdown requires error state',
      },
    )
    .refine(
      (value) =>
        value.state === 'offline' ||
        // An idle printer reports no progress. Older servers require it, so the
        // Connector's telemetry sender adds 0 only after such a server refuses.
        (value.state === 'idle' &&
          value.lastJob !== undefined &&
          value.statusReason === undefined) ||
        (value.state === 'error' &&
          value.statusReason === 'firmware-shutdown') ||
        (value.state === 'unknown' && value.preformStatus !== undefined) ||
        // A printer-reported fault is news even before any progress is known.
        ((value.state === 'error' || value.state === 'paused') &&
          value.statusReason === 'printer-fault' &&
          value.statusMessage !== undefined) ||
        // A resin printer reports progress only for a current job.
        (value.identity?.vendor === 'Anycubic' &&
          value.state !== 'printing' &&
          value.state !== 'paused' &&
          (value.statusReason === 'anycubic-resin-simulated' ||
            value.statusReason === 'anycubic-resin-unqualified')) ||
        // A resin printer reports layers only for a current job.
        (value.identity?.vendor === 'Creality' &&
          value.state !== 'printing' &&
          value.state !== 'paused' &&
          (value.statusReason === 'halot-simulated' ||
            value.statusReason === 'halot-unqualified')) ||
        (value.statusReason === 'prusa-link-unqualified' &&
          value.identity?.vendor === 'Prusa' &&
          !value.controls?.length) ||
        (!value.controls?.length &&
          ((value.identity?.vendor === 'Phrozen' &&
            (value.statusReason === 'phrozen-simulated' ||
              value.statusReason === 'phrozen-unqualified')) ||
            (value.identity?.vendor === 'Qidi' &&
              value.state === 'unknown' &&
              (value.statusReason === 'qidi-simulated' ||
                value.statusReason === 'qidi-unqualified')) ||
            (value.identity?.vendor === 'Flashforge' &&
              value.state !== 'printing' &&
              value.state !== 'paused' &&
              (value.statusReason === 'flashforge-simulated' ||
                value.statusReason === 'flashforge-unqualified')))) ||
        value.progress !== undefined,
      {
        path: ['progress'],
        message: 'Online state requires progress',
      },
    )
}

/** Historical validation for on-disk queue recovery only. */
export const LegacyQueuedPrinterState = printerStateSchema(true)
export const PrinterState = printerStateSchema(false)
export type PrinterState = z.infer<typeof PrinterState>
