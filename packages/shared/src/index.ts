import manifest from '../../../package.json' with { type: 'json' }

export function flagEnabled(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

export const projectVersion = manifest.version

export { createLogger, redact } from './log.ts'
export type { Logger, LogLevel } from './log.ts'

export { checkCompatibility } from './print-file/compatibility.ts'

export {
  checkOrganizerParams,
  OrganizerParamsError,
  ORGANIZER_MAX_COPIES,
} from './orca-organizer/organizer-params.ts'
export type { OrganizerParams } from './orca-organizer/organizer-params.ts'
export {
  cylinder_mesh,
  triangle_normal,
} from './orca-embedder/embedder-cylinder.ts'
export type {
  CylinderMesh,
  CylinderTriangle,
  CylinderVertex,
} from './orca-embedder/embedder-cylinder.ts'
export { vented_box_mesh } from './orca-embedder/embedder-vented-box.ts'
export type {
  VentedBoxMesh,
  VentedBoxTriangle,
  VentedBoxVertex,
} from './orca-embedder/embedder-vented-box.ts'
export {
  checkPause,
  pauseText,
  pauseItems,
  pauses,
} from './orca-embedder/embedder-pauses.ts'
export type { PausePocket, PauseItem } from './orca-embedder/embedder-pauses.ts'
export {
  from_3mf,
  to_3mf,
  from_config,
  to_config,
} from './orca-embedder/embedder-transforms.ts'
export { bottom_triangles } from './orca-embedder/bottom-facets.ts'
export type {
  BottomTriangle,
  MeshPart,
  Point3,
  Triangle,
} from './orca-embedder/bottom-facets.ts'
export {
  default_shape,
  fit,
  hexagon_turned,
  vent_radius,
} from './orca-embedder/embedder-fit.ts'
export type { FitInsert } from './orca-embedder/embedder-fit.ts'
export {
  instancesRigid,
  hasCutConnectors,
} from './orca-embedder/embedder-instance-transforms.ts'
export type {
  InstanceState,
  CutConnectorState,
} from './orca-embedder/embedder-instance-transforms.ts'
export {
  filamentDensity,
  magnetPullN,
  magnetShearHoldN,
  requiredHoldN,
} from './orca-embedder/embedder-magnet-force.ts'
export { openEdgeCount } from './orca-embedder/embedder-open-edges.ts'
export {
  parseUser,
  cleanUserPresets,
  resolve,
  parse_user,
  clean_user_presets,
} from './orca-embedder/embedder-presets-parse.ts'
export {
  aggregateAceDryingState,
  defaultAceDryPresets,
  sanitizeAceDryPresets,
} from './orca-kobra/kobra-ace-drying.ts'
export type {
  AceDryingUnit,
  AceDryingState,
  AceDryPresets,
} from './orca-kobra/kobra-ace-drying.ts'
export {
  humidityFrom,
  currentTempFrom,
  minutesFrom,
  aggregateAceUnits,
} from './orca-kobra/kobra-ace-environment.ts'
export type {
  AceEnvironmentDrying,
  AceEnvironmentUnit,
} from './orca-kobra/kobra-ace-environment.ts'
export { parseMulticolorReport } from './orca-kobra/kobra-ace-multicolor-report.ts'
export type { KobraMulticolorReport } from './orca-kobra/kobra-ace-multicolor-report.ts'
export {
  slotUsableForPrint,
  slotActivityMap,
} from './orca-kobra/kobra-ace-slot-activity.ts'
export type {
  AceActivitySlot,
  AceActivityBox,
  AceSlotActivity,
} from './orca-kobra/kobra-ace-slot-activity.ts'
export {
  MAX_TAG,
  DEFAULT_DURATION,
  FlvReader,
  Remuxer,
} from './orca-kobra/kobra-annexb-stream.ts'
export type {
  KobraFlvTag,
  KobraFlvRefusalReason,
  KobraFlvRefusal,
  KobraFlvFeed,
  KobraAnnexbRefusalReason,
  KobraAnnexbRefusal,
  KobraAnnexbEvent,
  KobraAnnexbFeed,
} from './orca-kobra/kobra-annexb-stream.ts'
export {
  buildAutoAmsBoxMapping,
  autoMappingSlots,
  mappingFromTrays,
} from './orca-kobra/kobra-auto-ams-map.ts'
export type { TraySlot, TrayFilament } from './orca-kobra/kobra-auto-ams-map.ts'
export { kobraCameraArgv } from './orca-kobra/kobra-camera-argv.ts'
export {
  searchPacket as kobraDiscoverySearchPacket,
  lanAddress as kobraDiscoveryLanAddress,
  headers as kobraDiscoveryHeaders,
  isPrinterReply as isKobraDiscoveryPrinterReply,
} from './orca-kobra/kobra-discovery-replies.ts'
export {
  MAX_LENGTH as KOBRA_MQTT_MAX_LENGTH,
  MAX_PACKET as KOBRA_MQTT_MAX_PACKET,
  MqttError,
  encodeLength as encodeKobraMqttLength,
  decodeLength as decodeKobraMqttLength,
  splitPackets as splitKobraMqttPackets,
  parsePublish as parseKobraMqttPublish,
} from './orca-kobra/kobra-mqtt-framing.ts'
export type { MqttPacket } from './orca-kobra/kobra-mqtt-framing.ts'
export {
  validName,
  validNames,
  validVideoName,
  videoRows,
  plan,
} from './orca-kobra/kobra-file-plans.ts'
export type {
  VideoRow,
  FilePlanSlot,
  FilePlan,
} from './orca-kobra/kobra-file-plans.ts'
export {
  box,
  full,
  initSegment,
  init_segment,
} from './orca-kobra/kobra-fmp4-init.ts'
export type { KobraFmp4InitResult } from './orca-kobra/kobra-fmp4-init.ts'
export {
  check,
  offeredOptions,
  sameMaterial,
  sameFamily,
} from './orca-kobra/kobra-setup-compatibility.ts'
export type {
  SetupIssueKind,
  SetupIssue,
  SetupCheck,
  SetupOptionKey,
  OfferedOption,
} from './orca-kobra/kobra-setup-compatibility.ts'
export {
  plateSummary,
  gcodeSummary,
  setupLine,
  readSetup,
  jobFilaments,
} from './orca-kobra/kobra-setup-summary.ts'
export type {
  SummaryFilament,
  KobraSummary,
} from './orca-kobra/kobra-setup-summary.ts'
export {
  printerIdent as kobraUsageAckPrinterIdent,
  jobOptions,
  acknowledge,
  jobKey as kobraUsageAckJobKey,
  unconfirmedUse,
} from './orca-kobra/kobra-usage-ack.ts'
export type {
  UsageEntry,
  UsageLedger,
  UsageResult,
  SavedPrinter,
  UsageTarget,
} from './orca-kobra/kobra-usage-ack.ts'
export {
  jobKey as kobraUsageIdentityJobKey,
  printerIdent as kobraUsageIdentityPrinterIdent,
  fromDict,
  key,
  toDict,
} from './orca-kobra/kobra-usage-identity.ts'
export type { UsageJob } from './orca-kobra/kobra-usage-identity.ts'
export {
  organizerPatternFits,
  organizerNextSpot,
  organizerFill,
  organizerNest,
  ORGANIZER_MAX_COPIES as ORGANIZER_NEST_MAX_COPIES,
} from './orca-organizer/organizer-nest.ts'
export type {
  OrganizerGrid,
  OrganizerShape,
  OrganizerSpot,
  OrganizerBBox,
  OrganizerNestItem,
  OrganizerPrepared,
  OrganizerPlacement,
  OrganizerCopy,
  OrganizerPhase,
  OrganizerProgress,
  OrganizerFillPattern,
  OrganizerNextSpot,
  OrganizerFillOps,
  OrganizerNestParams,
  OrganizerLayout,
  OrganizerNestOps,
  OrganizerNestResult,
} from './orca-organizer/organizer-nest.ts'
export {
  plateOrigin,
  perPlate,
} from './orca-organizer/organizer-plate-origin.ts'
export {
  organizerErrorArgs,
  organizerErrorEn,
  organizerFailureText,
  organizerResultMsg,
  OrganizerPlanError,
} from './orca-organizer/organizer-result-status.ts'
export type { OrganizerCause } from './orca-organizer/organizer-result-status.ts'
export { mapBambuStockSnapshot } from './orca-spooler/bambu-stock-snapshot.ts'
export type {
  BambuStockSnapshot,
  BambuStockSpool,
} from './orca-spooler/bambu-stock-snapshot.ts'
export {
  loadedTargets,
  useWith,
  spoolTargets,
  stockedFilaments,
} from './orca-spooler/filament-profile-targets.ts'
export type {
  PrinterPreset,
  ConfiguredPrinter,
  LivePrinter,
  Spool,
  Filament,
} from './orca-spooler/filament-profile-targets.ts'
export {
  orcaSettingsData,
  orcaSettings,
} from './orca-spooler/filament-settings-normalization.ts'
export { historyLoad } from './orca-spooler/history-load.ts'
export type { HistoryLoadObservation } from './orca-spooler/history-load.ts'
export { period_start as history_period_start } from './orca-spooler/history-period.ts'
export type {
  LocalClock as HistoryPeriodLocalClock,
  LocalTime as HistoryPeriodLocalTime,
} from './orca-spooler/history-period.ts'
export {
  matchSpools,
  groupSlots,
  checkGroup,
} from './orca-spooler/plate-material-groups.ts'
export type {
  PlateSlot as PlateGroupSlot,
  PlateSpool,
  PlateGroup,
} from './orca-spooler/plate-material-groups.ts'
export { plateSpools, plateRows } from './orca-spooler/plate-supply-rows.ts'
export type {
  PlateSlot as PlateSupplySlot,
  PlateStatus,
  PlateResult,
  PlateRow,
} from './orca-spooler/plate-supply-rows.ts'
export {
  parse_calibration_mode,
  calibration_mode,
  calibration_asks,
  offer_calibration,
  answer_calibration,
  answer_calibration_done,
  CALIBRATION_MODES,
  ORCA_SETTINGS_KEYS,
  CALIBRATION_UNITS,
  CalibrationSettingsError,
} from './orca-spooler/spooler-calibration-offers.ts'
export type {
  CalibrationMode,
  CalibrationSettings,
  CalibrationPair,
  CalibrationChanges,
  CalibrationAskChange,
  CalibrationAsk,
  CalibrationAsksMessage,
  CalibrationSettingsPatch,
  CalibrationEffect,
  OfferCalibrationResult,
  CalibrationAnswer,
  AnswerCalibrationResult,
  AnswerCalibrationDoneResult,
} from './orca-spooler/spooler-calibration-offers.ts'
export {
  spoolman_currency,
  stats_currency,
} from './orca-spooler/spooler-currency.ts'
export type {
  SpoolmanCurrency,
  StatsCurrency,
  SpoolmanCurrencyCache,
  SpoolmanCurrencyDeps,
  StatsCurrencySettings,
  CurrencyResolution,
} from './orca-spooler/spooler-currency.ts'
export {
  csv_cell,
  is_calibration,
  period_start as history_export_period_start,
  export_history,
} from './orca-spooler/spooler-history-export.ts'
export type {
  LocalTime as HistoryExportLocalTime,
  LocalClock as HistoryExportLocalClock,
  HistoryExportState,
  HistoryExportIntent,
} from './orca-spooler/spooler-history-export.ts'
export { sameLink, virExt } from './orca-spooler/spooler-live-link.ts'
export type { LiveValue, LiveRecord } from './orca-spooler/spooler-live-link.ts'
export {
  loadedSpoolIds,
  subTypePick,
  swapSpool,
} from './orca-spooler/spooler-plate-substitution.ts'
export type {
  SubstitutionSpool,
  LoadedSnapshot,
} from './orca-spooler/spooler-plate-substitution.ts'
export {
  reviewOrphan,
  reviewMissed,
} from './orca-spooler/spooler-rfid-orphan-review.ts'
export type { MissedJobSnapshot } from './orca-spooler/spooler-rfid-orphan-review.ts'
export {
  rfidSkipped,
  rfidSkippedCount,
  rfidSkip,
  rfidUnskip,
  rfidKnown,
} from './orca-spooler/spooler-rfid-skips.ts'
export type {
  RfidKnownInput,
  RfidKnownResult,
} from './orca-spooler/spooler-rfid-skips.ts'
export {
  noteFilamentSelected,
  savedCopyChanges,
  sendSavedCopy,
} from './orca-spooler/spooler-saved-copy.ts'
export type { SavedCopyPlan } from './orca-spooler/spooler-saved-copy.ts'
export {
  tuningFor,
  tunedParent,
  tuningNumber,
  TUNING_RANGES,
} from './orca-spooler/spooler-tuning-selection.ts'
export type {
  TuningKey,
  TuningRow,
  TuningOptions,
  TuningParent,
} from './orca-spooler/spooler-tuning-selection.ts'
export {
  py_truthy,
  job_ident,
  same_job,
  usage_orphan,
  usage_event,
  apply_usage_store_intent,
  JOB_KEYS,
  UsageKeyError,
  ORPHAN_TEXT,
} from './orca-spooler/spooler-usage-orphans.ts'
export type {
  JobKey,
  JobIdent,
  JobRecord,
  UsageRun,
  EndedRun,
  UsageStore,
  UsageStoreIntent,
  UsageIntent,
  UsageOrphanInput,
  UsageEventKind,
} from './orca-spooler/spooler-usage-orphans.ts'
export {
  statsPeriod,
  parseLowStock,
  localMidnight,
  statsCalendar,
  statsProjection,
  LOW_STOCK_DEFAULT,
} from './orca-spooler/statistics-projection.ts'
export type {
  StatsProjection,
  StatsProjectionInput,
  StatsCalendar,
} from './orca-spooler/statistics-projection.ts'
export {
  planUsageAction,
  usageActionNotice,
} from './orca-spooler/usage-action-plan.ts'
export type { UsageActionPlan } from './orca-spooler/usage-action-plan.ts'
export {
  cleanU1Dashboard,
  cleanU1Printers,
} from './orca-u1/u1-dashboard-settings.ts'
export type {
  U1DashboardScalar,
  U1DashboardItem,
  U1Dashboard,
  U1SavedPrinter,
  U1PrinterNote,
} from './orca-u1/u1-dashboard-settings.ts'
export {
  observeU1ExtendedProbe,
  U1_EXTENDED_PROBE_REQUEST,
} from './orca-u1/u1-extended-probe.ts'
export type { U1ExtendedProbeObservation } from './orca-u1/u1-extended-probe.ts'
export { storedPressureAdvance } from './orca-u1/u1-gcode-pressure-advance.ts'
export {
  prepareU1Gcode,
  U1GcodeRefusal,
} from './orca-u1/u1-gcode-process-plan.ts'
export type {
  PurifierMode as U1GcodePurifierMode,
  U1GcodePolicy,
  U1GcodeResult,
} from './orca-u1/u1-gcode-process-plan.ts'
export {
  readU1GcodeSettings,
  splitU1GcodeList,
} from './orca-u1/u1-gcode-summary-settings.ts'
export { extractU1Thumbnail } from './orca-u1/u1-gcode-thumbnail.ts'
export {
  sameU1Printer,
  u1PrinterChoices,
  u1PrinterLocations,
  chosenU1Printer,
} from './orca-u1/u1-printer-choice.ts'
export type { U1Printer, U1PrinterConfig } from './orca-u1/u1-printer-choice.ts'
export { ensureU1Purifier } from './orca-u1/u1-purifier-metadata.ts'
export type { U1PurifierFans } from './orca-u1/u1-purifier-metadata.ts'
export {
  printerAgents,
  extendedFirmware,
  spoolman,
  spooler,
  checkRequirements,
} from './orca-u1/u1-requirements.ts'
export type {
  U1Requirement,
  U1Firmware,
  U1SpoolerState,
} from './orca-u1/u1-requirements.ts'
export {
  timelapseVideos,
  timelapseCover,
  U1_TIMELAPSE_COVER_MAX,
} from './orca-u1/u1-timelapse-files.ts'
export type { U1TimelapseVideo } from './orca-u1/u1-timelapse-files.ts'
export { toolChanges } from './orca-u1/u1-toolchange-preview.ts'

export {
  classifyUsageApplication,
  describeSpoolmanError,
} from './orca-spooler/usage-application-evidence.ts'
export type {
  UsageResponseEvidence,
  UsageApplication,
  SpoolmanErrorEvidence,
  SpoolmanErrorDescription,
} from './orca-spooler/usage-application-evidence.ts'
export type { WriteFailure } from './orca-spooler/spooler-waste.ts'

export {
  MESH_DISPLAY_LIMITS,
  parseMeshDisplayResponse,
} from './print-file/library-mesh-selection.ts'
export type {
  MeshDisplayDTO,
  MeshDisplayRefusalCode,
  MeshDisplayResponse,
  MeshSelection,
} from './print-file/library-mesh-selection.ts'
