import { createJournalLifetime } from './journal-lifetime.ts'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statfsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  LibraryPrintArgs,
  ToolTemperatureArgs,
} from '../../../farm-protocol/src/control-actions.ts'
import {
  SignedCommandV2,
  decodeCommandV2,
  encodeCommandV2,
} from '../../../farm-protocol/src/command-v2.ts'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import { canonicalize } from '../../../farm-protocol/src/canonical.ts'
import {
  API_ENVELOPE_CLOCK_SKEW_MS,
  API_RUN_CONTROLS,
  ApiRunAction,
  ApiEnvelopeV1,
} from '../../../farm-protocol/src/api-envelope.ts'
import {
  ReplayAttemptRef,
  ReplayInspectionReceipt,
  ReplayRecoveryRequest,
  ReplayRecoveryReply,
} from '../../../farm-protocol/src/replay-recovery.ts'
import type { QuiescentWriter } from './attempt-writer-registry.ts'
import { appendPrivateAudit } from './private-audit.ts'

const originalEmitWarning = process.emitWarning.bind(process)
process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning?.message
  const type =
    typeof args[0] === 'string'
      ? args[0]
      : typeof args[0] === 'object' && args[0] !== null && 'type' in args[0]
        ? (args[0] as { type?: string }).type
        : warning instanceof Error
          ? warning.name
          : undefined
  if (
    type === 'ExperimentalWarning' &&
    typeof message === 'string' &&
    message.includes('SQLite is an experimental feature')
  ) {
    return
  }
  return (originalEmitWarning as (...a: unknown[]) => void)(warning, ...args)
}) as typeof process.emitWarning

const { DatabaseSync } = process.getBuiltinModule(
  'node:sqlite',
) as typeof import('node:sqlite')
if (
  typeof (DatabaseSync.prototype as { enableDefensive?: unknown })
    .enableDefensive !== 'function'
) {
  ;(
    DatabaseSync.prototype as { enableDefensive?: (active: boolean) => void }
  ).enableDefensive = () => {}
}

const RETENTION_MS = 600_000
const MAX_CAPACITY = 10_000
const APPLICATION_ID = 0x4f334450
const SCHEMA_VERSION = 22
const MAX_CLOCK_STEP_MS = RETENTION_MS + 1_000
const reasons = [
  'guard-denied',
  'rpc-rejected',
  'rpc-acknowledged',
  'rpc-unknown',
  'state-unconfirmed',
  'deadline',
  'aborted',
  'driver-contract',
  'storage',
  'dispatcher-closed',
  'applied',
  'not-sent',
  'outcome-unknown',
] as const
const Reason = z.enum(reasons)
export type CommandJournalReason = z.infer<typeof Reason>
export type CommandJournalOutcome = 'not-sent' | 'applied' | 'outcome-unknown'
/**
 * Actions whose send was acknowledged but whose effect the printer never
 * reported back (`state-unconfirmed`). They are shown as an unknown result, yet
 * must not hold the printer's single active row: nothing later depends on them
 * the way it depends on an unconfirmed pause, cancel, emergency stop or
 * firmware restart. Of those, only the restart holds are released on their own
 * (see RESTART_HOLDS); the others wait for the operator's `clear_hold`.
 */
const holdsPrinterWhenUnconfirmed = new Set([
  'pause',
  'resume',
  'cancel',
  'emergency_stop',
  'firmware_restart',
])
const actionlessCommands = new Set(['confirm_collection', 'clear_hold'])
/**
 * The longest a restart hold (RESTART_HOLDS) keeps its printer busy (#938,
 * #947). A restart drops the state read-back, so its outcome is usually never
 * learned. It matches the Service restart window, so the release never admits an
 * earlier second restart. Releasing authorizes nothing: every later command
 * still needs fresh ready state, and nothing is ever retried.
 */
export const FIRMWARE_RESTART_HOLD_MS = 60_000
/**
 * How long after the unknown outcome a ready printer counts as evidence. A
 * printer that has not yet begun to restart still reports ready.
 */
export const READY_EVIDENCE_SETTLE_MS = 5_000
/** Local audit of every operator `clear_hold`, beside the journal. */
export const HOLD_AUDIT_FILE = 'hold-audit.jsonl'
/**
 * Unconfirmed commands a restart explains: a firmware restart, a config save
 * with restart, and an emergency stop claimed while a restart that may have been
 * sent was in progress or recorded less than the hold time before.
 */
const RESTART_HOLDS = `SELECT h.cmd_id FROM pause_commands h
  JOIN control_command_actions a ON a.cmd_id=h.cmd_id
  WHERE h.status='outcome-unknown' AND (
    a.action='firmware_restart'
    OR (a.action='config_write' AND h.cmd_id IN (SELECT cmd_id FROM control_command_restarts))
    OR (a.action='emergency_stop' AND EXISTS (
      SELECT 1 FROM pause_commands r
      JOIN control_command_restarts x ON x.cmd_id=r.cmd_id
      WHERE r.status<>'not-sent'
        AND (r.assignment_id=h.assignment_id OR (r.farm_id=h.farm_id AND r.printer_key=h.printer_key))
        AND r.claimed_at<=h.claimed_at
        AND (r.finished_at IS NULL OR h.claimed_at<r.finished_at+${FIRMWARE_RESTART_HOLD_MS}))))`
/** The rows that exclude one printer; parameters: assignment, farm, printer. */
const SAME_PRINTER = '(assignment_id=? OR (farm_id=? AND printer_key=?))'
/**
 * Accepted claims per printer in one minute. Every action shares this allowance
 * except `exclude_object`, which has its own of the same size.
 */
const RATE_LIMIT = 10
/** Stricter caps applied on top of the shared allowance. */
const ACTION_RATE_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  bed_mesh: 1,
  power: 2,
  config_write: 2,
})
/**
 * One cap for every printer restart, whichever action asks for it (#929).
 * Unlike the caps above it ignores `not-sent` rows: a refusal before the send
 * restarted nothing. Claimed, sent and unknown rows all count.
 */
const RESTART_RATE_LIMIT = 1
function restartsPrinter(action: string, args: unknown): boolean {
  return (
    action === 'firmware_restart' ||
    action === 'service' ||
    (action === 'config_write' &&
      (args as { restart?: unknown } | undefined)?.restart === true)
  )
}
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const printerKey = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    try {
      canonicalize(value)
      return !value.includes('\0')
    } catch {
      return false
    }
  })
/** Inactive evidence only. The signed command has no library item/version identity. */
// Internal claim metadata supplied only after live admission and signature verification.
// This schema parses evidence; it does not authenticate callers or grant authority.
const OriginalBrowserInput = z.strictObject({
  origin: ReplayAttemptRef.shape.origin,
  browser_thumbprint: ReplayAttemptRef.shape.browser_thumbprint,
  wire: z.string().max(8192),
  control_binding_sha256: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})
const OriginalBrowserProvenance = z.strictObject({
  v: z.literal(1),
  attempt: ReplayAttemptRef,
  control_binding_sha256: OriginalBrowserInput.shape.control_binding_sha256,
  library_context: z.strictObject({
    kind: z.literal('signed-content-only'),
    args: LibraryPrintArgs,
    args_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
})
export type OriginalBrowserProvenance = z.infer<
  typeof OriginalBrowserProvenance
>
const sha256 = (wire: string) =>
  createHash('sha256').update(wire, 'utf8').digest('hex')
const ClaimInput = z.strictObject({
  command: SignedCommandV2,
  originalBrowser: OriginalBrowserInput.optional(),
  printerKey,
  wireSha256: z.string().regex(/^[0-9a-f]{64}$/),
})
const ApiClaimInput = z.strictObject({
  envelope: ApiEnvelopeV1,
  printerKey,
  wireSha256: z.string().regex(/^[0-9a-f]{64}$/),
})
/** One journal row, whichever signed path (browser v2 or API envelope) it came from. */
type ClaimRow = {
  cmd_id: string
  key_id: string
  nonce: string
  farm_id: string
  agent_id: string
  assignment_id: string
  account_id: string
  transport_id: string
  capability_id: string
  action: string
  toolArgs?: { tool: number; target_c: number }
  /** True when sending the command restarts the printer. */
  restart: boolean
  /** Earliest local time the command may be claimed. */
  not_before: number
  expires_at: number
}
const OutcomeRow = z.strictObject({
  cmdId: BrowserDeviceUuid,
  assignmentId: BrowserDeviceUuid,
  farmId: BrowserDeviceUuid,
  printerKey,
  status: z.enum([
    'claimed',
    'write-started',
    'not-sent',
    'applied',
    'outcome-unknown',
  ]),
  reason: Reason.nullable(),
  claimedAt: time,
  writeStartedAt: time.nullable(),
  finishedAt: time.nullable(),
})
export type BoundedCommandOutcome = Readonly<
  Omit<z.infer<typeof OutcomeRow>, 'status'> & { status: CommandJournalOutcome }
>
class JournalHandle {
  #opaque = true
  constructor() {
    Object.freeze(this)
  }
  toJSON(): never {
    throw new Error('Command journals cannot be serialized')
  }
}
class ClaimHandle {
  #opaque = true
  constructor() {
    Object.freeze(this)
  }
  toJSON(): never {
    throw new Error('Command receipts cannot be serialized')
  }
}
Object.freeze(JournalHandle.prototype)
Object.freeze(ClaimHandle.prototype)
export type CommandJournalHandle = JournalHandle
export type CommandClaimHandle = ClaimHandle
export type CommandClaimResult =
  | { ok: true; receipt: CommandClaimHandle }
  | {
      ok: false
      reason:
        | 'replay'
        | 'assignment-busy'
        | 'capacity'
        | 'rate-limited'
        | 'clock-regressed'
        | 'storage-unavailable'
    }
type State = {
  database: DatabaseSyncType
  directory: string
  path: string
  clock: () => number
  capacity: number
  writerId: string
  wallBase: number
  monotonicBase: number
  closed: boolean
  guarded: boolean
  sealed: boolean
  poison?: (error: unknown) => void
  consumeProof?: ReturnType<typeof createJournalLifetime>['consumeProof']
  identity: string
  directoryIdentity: string
}
type Receipt = {
  journal: State
  cmdId: string
  markAttempted: boolean
  marked: boolean
  finishAttempted: boolean
}
const journals = new WeakMap<JournalHandle, State>()
// Strong ownership survives dropped public handles and failed close.
const openInodes = new Map<string, Set<State>>()
const failedStartupCloses = new Map<
  string,
  { database: DatabaseSyncType; error: unknown }
>()
function inode(path: string): string {
  const stat = lstatSync(path)
  return `${stat.dev}:${stat.ino}`
}
const receipts = new WeakMap<ClaimHandle, Receipt>()

const legacyActionSchema = `CREATE TABLE control_command_actions (cmd_id TEXT PRIMARY KEY, action TEXT NOT NULL CHECK(action IN ('pause','resume','cancel'))) STRICT`
const previousActionSchema = legacyActionSchema.replace(
  "'pause','resume','cancel'",
  "'pause','resume','cancel','emergency_stop','firmware_restart','set_temperature','set_fan','home','set_light','set_speed','start_print'",
)
const macroActionSchema = previousActionSchema.replace(
  "'firmware_restart',",
  "'firmware_restart','run_macro','load_filament','unload_filament',",
)
const motionActionSchema = macroActionSchema.replace(
  "'unload_filament'",
  "'unload_filament','extrude','jog','motors_off','z_babystep','set_factor'",
)
const outputActionSchema = motionActionSchema.replace(
  "'extrude'",
  "'extrude','set_led','set_pin'",
)
const fileActionSchema = motionActionSchema.replace(
  "'set_factor'",
  "'set_factor','file_op'",
)
const mergedFileActionSchema = outputActionSchema.replace(
  "'set_factor'",
  "'set_factor','file_op'",
)
const queueActionSchema = outputActionSchema.replace(
  "'set_factor'",
  "'set_factor','queue_op'",
)
const queuedFileActionSchema = queueActionSchema.replace(
  "'set_factor'",
  "'set_factor','file_op'",
)
const serviceActionSchema = queueActionSchema.replace(
  "'queue_op'",
  "'queue_op','service'",
)
const fileServiceActionSchema = queuedFileActionSchema.replace(
  "'queue_op'",
  "'queue_op','service'",
)
const excludeActionSchema = serviceActionSchema.replace(
  "'service'",
  "'service','exclude_object'",
)
const powerActionSchema = excludeActionSchema.replace(
  "'exclude_object'",
  "'exclude_object','power'",
)
const timelapseActionSchema = excludeActionSchema.replace(
  "'exclude_object'",
  "'exclude_object','timelapse'",
)
const powerTimelapseActionSchema = timelapseActionSchema.replace(
  "'timelapse'",
  "'timelapse','power'",
)
const gcodeActionSchema = powerTimelapseActionSchema.replace(
  "'set_pin'",
  "'set_pin','gcode'",
)
const fileOpActionSchema = gcodeActionSchema.replace(
  "'set_factor'",
  "'set_factor','file_op'",
)
const bedMeshActionSchema = fileOpActionSchema.replace(
  "'file_op'",
  "'file_op','bed_mesh'",
)
const configWriteActionSchema = bedMeshActionSchema.replace(
  "'bed_mesh'",
  "'bed_mesh','config_write'",
)
const v17ActionSchema = configWriteActionSchema.replace(
  "'config_write'",
  "'config_write','start_library_print'",
)
const v19ActionSchema = v17ActionSchema.replace(
  "'start_library_print'",
  "'start_library_print','set_tool_temperature'",
)
const actionSchema = v19ActionSchema.replace(
  "'set_tool_temperature'",
  "'set_tool_temperature','set_camera_stream','set_filament_slot'",
)
const toolArgsSchema = `CREATE TABLE control_tool_temperature_args (cmd_id TEXT PRIMARY KEY, tool INTEGER NOT NULL CHECK(tool BETWEEN 0 AND 3), target_c INTEGER NOT NULL CHECK(target_c >= 0)) STRICT`
/**
 * Journals from the power, timelapse and console units were rebuilt from the
 * merged schema, so their historical shapes also carry `bed_mesh` (and, for
 * the v9/v10 power and exclude_object journals, `gcode`) without `file_op`.
 * Each variant is an exact, enumerated schema; unknown shapes stay refused.
 */
const withBedMesh = (sql: string) =>
  sql.replace("'set_factor'", "'set_factor','bed_mesh'")
const withGcodeBedMesh = (sql: string) =>
  withBedMesh(sql.replace("'set_pin'", "'set_pin','gcode'"))
const servicePowerActionSchema = serviceActionSchema.replace(
  "'service'",
  "'service','power'",
)
const previousActionSchemas: Record<number, readonly string[]> = {
  2: [legacyActionSchema],
  3: [previousActionSchema],
  4: [macroActionSchema],
  5: [motionActionSchema],
  6: [outputActionSchema, fileActionSchema],
  7: [mergedFileActionSchema, queueActionSchema],
  8: [queuedFileActionSchema, serviceActionSchema],
  9: [
    fileServiceActionSchema,
    servicePowerActionSchema,
    excludeActionSchema,
    withGcodeBedMesh(servicePowerActionSchema),
    withGcodeBedMesh(excludeActionSchema),
  ],
  10: [
    powerActionSchema,
    timelapseActionSchema,
    withGcodeBedMesh(powerActionSchema),
    withGcodeBedMesh(timelapseActionSchema),
  ],
  11: [powerTimelapseActionSchema, withBedMesh(powerTimelapseActionSchema)],
  12: [gcodeActionSchema],
  13: [fileOpActionSchema],
  14: [bedMeshActionSchema],
  15: [configWriteActionSchema],
}
/** Claims that restart the printer; `config_write` only with `restart: true`. */
const restartSchema = `CREATE TABLE control_command_restarts (cmd_id TEXT PRIMARY KEY) STRICT`
const provenanceSchema = `CREATE TABLE original_browser_provenance (
    cmd_id TEXT PRIMARY KEY REFERENCES pause_commands(cmd_id) ON DELETE CASCADE,
    provenance TEXT NOT NULL CHECK(length(provenance)<=4096)
  ) STRICT`
const inspectionSchema = `CREATE TABLE replay_inspections (
    cmd_id TEXT PRIMARY KEY REFERENCES pause_commands(cmd_id),
    inspection_id TEXT NOT NULL UNIQUE,
    writer_id TEXT NOT NULL,
    finished_at INTEGER NOT NULL,
    receipt TEXT NOT NULL CHECK(length(receipt)<=4096)
  ) STRICT`
const schema = [
  inspectionSchema,
  provenanceSchema,
  actionSchema,
  toolArgsSchema,
  restartSchema,
  `CREATE TABLE pause_meta (id INTEGER PRIMARY KEY CHECK(id=1), high_water INTEGER NOT NULL CHECK(high_water BETWEEN 0 AND 9007199254140991)) STRICT`,
  `CREATE TABLE pause_commands (
    cmd_id TEXT PRIMARY KEY, key_id TEXT NOT NULL, nonce TEXT NOT NULL,
    farm_id TEXT NOT NULL, agent_id TEXT NOT NULL, assignment_id TEXT NOT NULL,
    account_id TEXT NOT NULL, transport_id TEXT NOT NULL, capability_id TEXT NOT NULL,
    printer_key TEXT NOT NULL, wire_sha256 TEXT NOT NULL, writer_id TEXT NOT NULL,
    claimed_at INTEGER NOT NULL, write_started_at INTEGER, finished_at INTEGER,
    status TEXT NOT NULL CHECK(status IN ('claimed','write-started','not-sent','applied','outcome-unknown')),
    reason TEXT CHECK(reason IN (${reasons.map((r) => "'" + r + "'").join(',')})), retain_until INTEGER,
    UNIQUE(key_id,nonce),
    CHECK(claimed_at BETWEEN 0 AND 9007199254140991),
    CHECK(write_started_at IS NULL OR write_started_at BETWEEN claimed_at AND 9007199254140991),
    CHECK((status='claimed' AND write_started_at IS NULL AND finished_at IS NULL AND reason IS NULL AND retain_until IS NULL)
       OR (status='write-started' AND write_started_at IS NOT NULL AND finished_at IS NULL AND reason IS NULL AND retain_until IS NULL)
       OR (status IN ('not-sent','applied','outcome-unknown') AND finished_at BETWEEN claimed_at AND 9007199254140991 AND reason IS NOT NULL
           AND (status<>'applied' OR write_started_at IS NOT NULL)
           AND ((status='outcome-unknown' AND retain_until IS NULL) OR (status IN ('not-sent','applied') AND retain_until=finished_at+600000))))
  ) STRICT`,
  `CREATE INDEX pause_active_assignment ON pause_commands(assignment_id) WHERE status IN ('claimed','write-started','outcome-unknown')`,
  `CREATE INDEX pause_active_printer ON pause_commands(farm_id,printer_key) WHERE status IN ('claimed','write-started','outcome-unknown')`,
  `CREATE INDEX pause_recent_printer ON pause_commands(farm_id,printer_key,claimed_at)`,
  `CREATE INDEX pause_terminal_retention ON pause_commands(retain_until) WHERE status IN ('not-sent','applied')`,
]
const v21Schema = schema.filter((sql) => sql !== inspectionSchema)
const v20Schema = v21Schema.filter((sql) => sql !== provenanceSchema)
// One outcome projection for reads, inspection and advertised recovery controls.
const NORMALIZED_OUTCOME = `CASE WHEN status IN ('claimed','write-started') OR (status='applied' AND reason='state-unconfirmed') THEN 'outcome-unknown' ELSE status END`
// The receipt releases this row's exclusion only; the original result stays unknown.
const NOT_INSPECTED =
  'NOT EXISTS (SELECT 1 FROM replay_inspections i WHERE i.cmd_id=pause_commands.cmd_id)'
const v19Schema = v20Schema.map((sql) =>
  sql === actionSchema ? v19ActionSchema : sql,
)
const v18Schema = v19Schema.filter((sql) => sql !== restartSchema)
const v17Schema = v18Schema
  .filter((sql) => sql !== toolArgsSchema)
  .map((sql) => (sql === v19ActionSchema ? v17ActionSchema : sql))
const previousSchema = v17Schema.map((sql) =>
  sql.replace(
    'CREATE INDEX pause_active_',
    'CREATE UNIQUE INDEX pause_active_',
  ),
)
/** Replaces the action allow-list, keeping every journaled action. */
function rebuildActions(database: DatabaseSyncType): void {
  database.exec(
    'ALTER TABLE control_command_actions RENAME TO legacy_control_command_actions',
  )
  database.exec(actionSchema)
  database.exec(
    'INSERT INTO control_command_actions(cmd_id,action) SELECT cmd_id,action FROM legacy_control_command_actions',
  )
  database.exec('DROP TABLE legacy_control_command_actions')
}
function privateEntry(path: string, directory: boolean) {
  const stat = lstatSync(path)
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    (process.platform !== 'win32' &&
      ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))
  )
    throw new Error(
      'Command journal requires current-user private regular storage',
    )
}
function privateStorage(
  state: Pick<State, 'directory' | 'path'> &
    Partial<Pick<State, 'identity' | 'directoryIdentity'>>,
) {
  privateEntry(state.directory, true)
  if (
    state.identity !== undefined &&
    (state.identity !== inode(state.path) ||
      (state.directoryIdentity !== undefined &&
        state.directoryIdentity !== inode(state.directory)))
  )
    throw new Error('Command journal storage replaced')
  for (const suffix of ['', '-wal', '-shm', '-journal'])
    if (lstatSync(state.path + suffix, { throwIfNoEntry: false }))
      privateEntry(state.path + suffix, false)
}
function stateOf(handle: unknown): State | null {
  if (!(handle instanceof JournalHandle)) return null
  const state = journals.get(handle)
  if (!state || state.closed || state.sealed) return null
  if (state.guarded) {
    try {
      privateStorage(state)
    } catch (error) {
      state.poison?.(error)
      return null
    }
  }
  return state
}
function validateWall(now: number): number {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now > Number.MAX_SAFE_INTEGER - RETENTION_MS
  )
    throw new Error('Invalid command journal clock')
  return now
}
function sample(state: State): number {
  return validateWall(state.clock())
}
function clockStep(state: State, observedWall = sample(state)): number | null {
  const now = validateWall(observedWall)
  const row = state.database
    .prepare('SELECT high_water FROM pause_meta WHERE id=1')
    .get()
  if (
    !row ||
    typeof row.high_water !== 'number' ||
    !Number.isSafeInteger(row.high_water) ||
    row.high_water < 0
  )
    throw new Error('Invalid command journal metadata')
  if (
    now < row.high_water ||
    now >
      state.wallBase +
        (performance.now() - state.monotonicBase) +
        MAX_CLOCK_STEP_MS
  )
    return null
  state.database
    .prepare('UPDATE pause_meta SET high_water=? WHERE id=1')
    .run(now)
  return now
}
/**
 * The form every released row takes: kept for replay protection and the restart
 * cap, read back as an unknown outcome, and no longer excluding other commands.
 */
const SETTLE_UNCONFIRMED = `UPDATE pause_commands SET status='applied',reason='state-unconfirmed',write_started_at=COALESCE(write_started_at,finished_at),retain_until=finished_at+${RETENTION_MS} WHERE status='outcome-unknown' AND ${NOT_INSPECTED}`
/** Settles the restart holds whose outcome was recorded by `finishedBy`. */
function releaseRestartHolds(
  database: DatabaseSyncType,
  finishedBy: number,
): void {
  database
    .prepare(
      `${SETTLE_UNCONFIRMED} AND finished_at<=? AND cmd_id IN (${RESTART_HOLDS})`,
    )
    .run(finishedBy)
}
function transaction<T>(state: State, run: () => T): T {
  if (!state.guarded) {
    privateStorage(state)
    state.database.exec('BEGIN IMMEDIATE')
  }
  let committed = false
  try {
    if (state.guarded) {
      privateStorage(state)
      state.database.exec('BEGIN IMMEDIATE')
    }
    const result = run()
    state.database.exec('COMMIT')
    committed = true
    return result
  } catch (error) {
    state.poison?.(error)
    throw error
  } finally {
    if (!committed)
      try {
        state.database.exec('ROLLBACK')
      } catch {
        /* Preserve uncertainty; never manufacture a receipt. */
      }
  }
}
/** Opens only the distinct v2 pause journal. Unknown schemas and unsafe files are not repaired. */
function openJournal(
  input: {
    directory: string
    clock: () => number
    capacity?: number
  },
  guarded: boolean,
): CommandJournalHandle {
  const capacity = input.capacity ?? MAX_CAPACITY
  if (
    typeof input.directory !== 'string' ||
    !input.directory ||
    typeof input.clock !== 'function' ||
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > MAX_CAPACITY
  )
    throw new Error('Invalid command journal configuration')
  mkdirSync(input.directory, { recursive: true, mode: 0o700 })
  privateEntry(input.directory, true)
  if (guarded) {
    if (
      process.version !== 'v24.22.2' ||
      process.platform !== 'linux' ||
      process.arch !== 'x64' ||
      realpathSync(input.directory) !== input.directory ||
      ![0xef53, 0x58465342, 0x9123683e].includes(
        statfsSync(input.directory).type,
      )
    )
      throw new Error('Unsupported guarded journal storage or runtime')
  }
  const path = join(input.directory, 'pause-commands.sqlite')
  for (const states of openInodes.values()) {
    if (
      [...states].some(
        (state) =>
          resolve(state.path) === resolve(path) && (guarded || state.guarded),
      )
    )
      throw new Error('Command journal inode already owned')
  }
  const directoryIdentity = inode(input.directory)
  let created = false
  if (!existsSync(path)) {
    try {
      closeSync(openSync(path, 'wx', 0o600))
      created = true
    } catch (error) {
      if (!(
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'EEXIST'
      ))
        throw error
    }
  }
  privateStorage({ directory: input.directory, path })
  const identity = inode(path)
  if (failedStartupCloses.has(identity))
    throw new Error('Journal close failed; ownership retained')
  const owners = openInodes.get(identity)
  if (owners && (guarded || [...owners].some((owner) => owner.guarded)))
    throw new Error('Command journal inode already owned')
  const writerId = randomUUID()
  const database = new DatabaseSync(path, {
    timeout: 100,
    allowExtension: false,
  })
  try {
    if (guarded) {
      // Set this before even preparing a version query: prepare may read schema.
      database.exec('PRAGMA locking_mode=EXCLUSIVE')
      const version = database
        .prepare(
          'SELECT sqlite_version() AS version, sqlite_source_id() AS source',
        )
        .get()
      if (
        version?.version !== '3.53.4' ||
        version.source !==
          '2026-07-24 19:02:57 bf7c7f30031888f4e796e429ab3978879485813aaca6f641c7b33e4e09459bcc'
      )
        throw new Error('Unsupported guarded SQLite build')
      database.exec('BEGIN EXCLUSIVE; COMMIT')
    }
    // Inspect identity before any persistent pragma can alter an unrelated database.
    const initialVersion = database
      .prepare('PRAGMA user_version')
      .get()?.user_version
    const initialApplication = database
      .prepare('PRAGMA application_id')
      .get()?.application_id
    if (
      !(created && initialVersion === 0 && initialApplication === 0) &&
      (![
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
        9,
        10,
        11,
        12,
        13,
        14,
        15,
        16,
        17,
        18,
        19,
        20,
        21,
        SCHEMA_VERSION,
      ].includes(Number(initialVersion)) ||
        initialApplication !== APPLICATION_ID)
    )
      throw new Error('Unknown command journal version')
    database.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;',
    )
    database.exec('BEGIN IMMEDIATE')
    try {
      const version = database
        .prepare('PRAGMA user_version')
        .get()?.user_version
      const app = database
        .prepare('PRAGMA application_id')
        .get()?.application_id
      if (created && version === 0 && app === 0) {
        const count = database
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
          )
          .get()?.n
        if (count !== 0) throw new Error('Unknown command journal schema')
        for (const statement of schema) database.exec(statement)
        database.exec(
          `INSERT INTO pause_meta VALUES(1,0); PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=${SCHEMA_VERSION};`,
        )
      } else if (version === 1 && app === APPLICATION_ID) {
        database.exec(actionSchema)
        database.exec(toolArgsSchema)
        database.exec(
          "INSERT INTO control_command_actions(cmd_id,action) SELECT cmd_id,'pause' FROM pause_commands",
        )
        database.exec(
          'DROP INDEX pause_active_assignment; DROP INDEX pause_active_printer',
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_assignment'),
          )!,
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_printer'),
          )!,
        )
        database.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
      } else if ((version === 16 || version === 17) && app === APPLICATION_ID) {
        const definitions = database
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql",
          )
          .all()
          .map((row) => row.sql)
        if (
          definitions.length !== v17Schema.length ||
          definitions.some(
            (sql, index) =>
              sql !==
              [...(version === 16 ? previousSchema : v17Schema)].sort()[index],
          )
        )
          throw new Error('Invalid command journal schema')
        database.exec(
          'ALTER TABLE control_command_actions RENAME TO legacy_control_command_actions',
        )
        database.exec(actionSchema)
        database.exec(
          'INSERT INTO control_command_actions(cmd_id,action) SELECT cmd_id,action FROM legacy_control_command_actions',
        )
        database.exec('DROP TABLE legacy_control_command_actions')
        database.exec(toolArgsSchema)
        database.exec(
          'DROP INDEX pause_active_assignment; DROP INDEX pause_active_printer',
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_assignment'),
          )!,
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_printer'),
          )!,
        )
        database.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
      } else if ((version === 18 || version === 19) && app === APPLICATION_ID) {
        const definitions = database
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql",
          )
          .all()
          .map((row) => row.sql)
        const expected = [...(version === 18 ? v18Schema : v19Schema)].sort()
        if (
          definitions.length !== expected.length ||
          definitions.some((sql, index) => sql !== expected[index])
        )
          throw new Error('Invalid command journal schema')
        rebuildActions(database)
        database.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
      } else if (
        Object.hasOwn(previousActionSchemas, Number(version)) &&
        app === APPLICATION_ID
      ) {
        const definitions = database
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql",
          )
          .all()
          .map((row) => row.sql)
        const matchesLegacy = previousActionSchemas[Number(version)]?.some(
          (previous) => {
            const expected = previousSchema
              .map((sql) => (sql === v17ActionSchema ? previous : sql))
              .sort()
            return (
              definitions.length === expected.length &&
              definitions.every((sql, index) => sql === expected[index])
            )
          },
        )
        if (!matchesLegacy) throw new Error('Invalid command journal schema')
        database.exec(
          'ALTER TABLE control_command_actions RENAME TO legacy_control_command_actions',
        )
        database.exec(actionSchema)
        database.exec(
          'INSERT INTO control_command_actions(cmd_id,action) SELECT cmd_id,action FROM legacy_control_command_actions',
        )
        database.exec('DROP TABLE legacy_control_command_actions')
        database.exec(toolArgsSchema)
        database.exec(
          'DROP INDEX pause_active_assignment; DROP INDEX pause_active_printer',
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_assignment'),
          )!,
        )
        database.exec(
          schema.find((sql) =>
            sql.startsWith('CREATE INDEX pause_active_printer'),
          )!,
        )
        database.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
      } else if ((version === 20 || version === 21) && app === APPLICATION_ID) {
        const definitions = database
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql",
          )
          .all()
          .map((row) => row.sql)
        const hasInspection = definitions.includes(inspectionSchema)
        const expected = [
          ...(version === 20 ? v20Schema : v21Schema),
          ...(hasInspection ? [inspectionSchema] : []),
        ].sort()
        if (
          definitions.length !== expected.length ||
          definitions.some((sql, index) => sql !== expected[index])
        )
          throw new Error('Invalid command journal schema')
        // Historical versions cannot have issued inspection receipts. Permit
        // only the exact empty additive extension; imported rows could release
        // unknown-outcome holds without a guarded inspection.
        if (
          hasInspection &&
          database.prepare('SELECT 1 FROM replay_inspections LIMIT 1').get()
        )
          throw new Error('Invalid command journal inspection history')
        if (!hasInspection) database.exec(inspectionSchema)
        database.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
      } else if (version !== SCHEMA_VERSION || app !== APPLICATION_ID)
        throw new Error('Unknown command journal version')
      // Every upgrade from before v19 gains the restart table. A restart action
      // claimed just before the upgrade still counts; old rows never kept a
      // config write's `restart` flag.
      if (
        !created &&
        version !== 19 &&
        version !== 20 &&
        version !== 21 &&
        version !== SCHEMA_VERSION
      ) {
        database.exec(restartSchema)
        database.exec(
          "INSERT INTO control_command_restarts(cmd_id) SELECT cmd_id FROM control_command_actions WHERE action IN ('firmware_restart','service')",
        )
      }
      if (!created && version !== 21 && version !== SCHEMA_VERSION)
        database.exec(provenanceSchema)
      if (
        !created &&
        version !== 20 &&
        version !== 21 &&
        version !== SCHEMA_VERSION
      )
        database.exec(inspectionSchema)
      const definitions = database
        .prepare(
          "SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql",
        )
        .all()
        .map((row) => row.sql)
      if (
        definitions.length !== schema.length ||
        definitions.some((sql, index) => sql !== [...schema].sort()[index])
      )
        throw new Error('Invalid command journal schema')
      const meta = database
        .prepare('SELECT count(*) AS n,min(id) AS id FROM pause_meta')
        .get()
      if (meta?.n !== 1 || meta.id !== 1)
        throw new Error('Invalid command journal metadata')
      // A previous writer's unfinished operation is never resumed or retried.
      database
        .prepare(
          "UPDATE pause_commands SET status='outcome-unknown', reason='outcome-unknown', finished_at=COALESCE(write_started_at, claimed_at), retain_until=NULL WHERE writer_id<>? AND status IN ('claimed','write-started')",
        )
        .run(writerId)
      // A restart hold never outlives the Connector that sent it.
      releaseRestartHolds(database, Number.MAX_SAFE_INTEGER)
      database.exec('COMMIT')
    } catch (error) {
      try {
        database.exec('ROLLBACK')
      } catch {}
      throw error
    }
    if (
      database.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal' ||
      database.prepare('PRAGMA synchronous').get()?.synchronous !== 2
    )
      throw new Error('Command journal durability unavailable')
    privateStorage({
      directory: input.directory,
      path,
      ...(guarded ? { identity, directoryIdentity } : {}),
    })
    const handle = new JournalHandle()
    const state: State = {
      database,
      directory: input.directory,
      path,
      clock: input.clock,
      capacity,
      writerId,
      wallBase: validateWall(input.clock()),
      monotonicBase: performance.now(),
      closed: false,
      guarded,
      sealed: false,
      identity,
      directoryIdentity,
    }
    journals.set(handle, state)
    const registered = openInodes.get(identity) ?? new Set<State>()
    registered.add(state)
    openInodes.set(identity, registered)
    return handle
  } catch (error) {
    try {
      database.close()
    } catch (closeError) {
      failedStartupCloses.set(identity, { database, error: closeError })
    }
    throw error
  }
}
/** Durable replay and exclusion only. A receipt never authorizes a driver. */
export function claimCommand(
  handle: CommandJournalHandle,
  input: {
    command: SignedCommandV2
    printerKey: string
    wireSha256: string
    originalBrowser?: z.infer<typeof OriginalBrowserInput>
  },
): CommandClaimResult {
  const parsed = ClaimInput.safeParse(input)
  if (!parsed.success) return { ok: false, reason: 'storage-unavailable' }
  const command = parsed.data.command
  let provenance: OriginalBrowserProvenance | undefined
  if (parsed.data.originalBrowser) {
    try {
      const original = parsed.data.originalBrowser
      if (
        command.action !== 'start_library_print' ||
        encodeCommandV2(decodeCommandV2(original.wire)) !==
          encodeCommandV2(command)
      )
        return { ok: false, reason: 'storage-unavailable' }
      const args = LibraryPrintArgs.parse(command.args)
      provenance = OriginalBrowserProvenance.parse({
        v: 1,
        control_binding_sha256: original.control_binding_sha256,
        attempt: {
          command_origin: 'browser-v2',
          cmd_id: command.cmd_id,
          farm_id: command.farm_id,
          agent_id: command.agent_id,
          assignment_id: command.assignment_id,
          account_id: command.account_id,
          key_id: command.key_id,
          origin: original.origin,
          browser_thumbprint: original.browser_thumbprint,
          printer_key: parsed.data.printerKey,
          action: command.action,
          command_wire_sha256: sha256(original.wire),
        },
        library_context: {
          kind: 'signed-content-only',
          args,
          args_sha256: sha256(canonicalize(args)),
        },
      })
    } catch {
      return { ok: false, reason: 'storage-unavailable' }
    }
  }
  return claimRow(
    handle,
    {
      ...command,
      ...(command.action === 'set_tool_temperature'
        ? { toolArgs: ToolTemperatureArgs.parse(command.args) }
        : {}),
      restart: restartsPrinter(command.action, command.args),
      not_before: command.issued_at,
    },
    parsed.data.printerKey,
    parsed.data.wireSha256,
    provenance,
  )
}
/**
 * Claims a verified API envelope in the same table as browser commands, so it
 * shares replay protection (`cmd_id` and `(key_id, nonce)`), the single active
 * command per assignment and printer, the rate limit and the no-retry rule.
 * The issuer kid is the key id, the app the account and the grant the capability.
 */
export function claimApiCommand(
  handle: CommandJournalHandle,
  input: { envelope: ApiEnvelopeV1; printerKey: string; wireSha256: string },
): CommandClaimResult {
  const parsed = ApiClaimInput.safeParse(input)
  if (!parsed.success) return { ok: false, reason: 'storage-unavailable' }
  const envelope = parsed.data.envelope
  const run = ApiRunAction.safeParse(envelope.action)
  const action =
    envelope.kind === 'job'
      ? 'start_print'
      : run.success
        ? API_RUN_CONTROLS[run.data.action]
        : envelope.action!.action
  return claimRow(
    handle,
    {
      cmd_id: envelope.cmd_id,
      key_id: envelope.kid,
      nonce: envelope.nonce,
      farm_id: envelope.farm_id,
      agent_id: envelope.agent_id,
      assignment_id: envelope.assignment_id,
      account_id: envelope.app_id,
      transport_id: 'api-envelope',
      capability_id: envelope.grant_id,
      action,
      restart: restartsPrinter(action, envelope.action?.args),
      ...(envelope.action?.action === 'set_tool_temperature'
        ? { toolArgs: envelope.action.args }
        : {}),
      not_before: Math.max(0, envelope.issued_at - API_ENVELOPE_CLOCK_SKEW_MS),
      expires_at: envelope.expires_at,
    },
    parsed.data.printerKey,
    parsed.data.wireSha256,
  )
}
function claimRow(
  handle: CommandJournalHandle,
  command: ClaimRow,
  printerKey: string,
  wireSha256: string,
  provenance?: OriginalBrowserProvenance,
): CommandClaimResult {
  const state = stateOf(handle)
  if (!state) return { ok: false, reason: 'storage-unavailable' }
  try {
    const result = transaction(
      state,
      (): { ok: true } | Exclude<CommandClaimResult, { ok: true }> => {
        const observed = sample(state)
        if (observed >= command.expires_at)
          return { ok: false, reason: 'storage-unavailable' }
        const now = clockStep(state, observed)
        if (now === null) return { ok: false, reason: 'clock-regressed' }
        if (now < command.not_before || now >= command.expires_at)
          return { ok: false, reason: 'storage-unavailable' }
        // Before the retention sweep: a released emergency stop is judged
        // against the restart row, which that sweep may remove.
        releaseRestartHolds(state.database, now - FIRMWARE_RESTART_HOLD_MS)
        state.database
          .prepare(
            "DELETE FROM pause_commands WHERE status IN ('not-sent','applied') AND retain_until<=?",
          )
          .run(now)
        if (
          state.database
            .prepare(
              'SELECT 1 FROM pause_commands WHERE cmd_id=? OR (key_id=? AND nonce=?) LIMIT 1',
            )
            .get(command.cmd_id, command.key_id, command.nonce)
        )
          return { ok: false, reason: 'replay' }
        // `clear_hold` exists to pass unconfirmed rows, never in-flight ones.
        const excluding =
          command.action === 'clear_hold'
            ? "'claimed','write-started'"
            : "'claimed','write-started','outcome-unknown'"
        if (
          command.action !== 'emergency_stop' &&
          state.database
            .prepare(
              `SELECT 1 FROM pause_commands WHERE status IN (${excluding}) AND ${NOT_INSPECTED} AND ${SAME_PRINTER} LIMIT 1`,
            )
            .get(command.assignment_id, command.farm_id, printerKey)
        )
          return { ok: false, reason: 'assignment-busy' }
        const count = state.database
          .prepare('SELECT count(*) AS n FROM pause_commands')
          .get()?.n
        if (typeof count !== 'number') throw new Error('Invalid command count')
        if (count >= state.capacity) return { ok: false, reason: 'capacity' }
        const recent = state.database
          .prepare(
            `SELECT count(*) AS n FROM pause_commands
             LEFT JOIN control_command_actions USING (cmd_id)
             WHERE farm_id=? AND printer_key=?
               AND (COALESCE(action,'')='exclude_object')=?
               AND CASE WHEN action='exclude_object' THEN write_started_at ELSE claimed_at END>?`,
          )
          .get(
            command.farm_id,
            printerKey,
            Number(command.action === 'exclude_object'),
            now - 60000,
          )?.n
        if (typeof recent !== 'number') throw new Error('Invalid rate count')
        if (command.action !== 'emergency_stop' && recent >= RATE_LIMIT)
          return { ok: false, reason: 'rate-limited' }
        if (Object.hasOwn(ACTION_RATE_LIMITS, command.action)) {
          const claims = state.database
            .prepare(
              'SELECT count(*) AS n FROM pause_commands p JOIN control_command_actions a ON a.cmd_id=p.cmd_id WHERE p.farm_id=? AND p.printer_key=? AND a.action=? AND p.claimed_at>?',
            )
            .get(command.farm_id, printerKey, command.action, now - 60000)?.n
          if (typeof claims !== 'number')
            throw new Error('Invalid action rate count')
          if (claims >= ACTION_RATE_LIMITS[command.action]!)
            return { ok: false, reason: 'rate-limited' }
        }
        if (command.restart) {
          const restarts = state.database
            .prepare(
              "SELECT count(*) AS n FROM pause_commands p JOIN control_command_restarts r ON r.cmd_id=p.cmd_id WHERE p.farm_id=? AND p.printer_key=? AND p.status<>'not-sent' AND p.claimed_at>?",
            )
            .get(command.farm_id, printerKey, now - 60000)?.n
          if (typeof restarts !== 'number')
            throw new Error('Invalid restart rate count')
          if (restarts >= RESTART_RATE_LIMIT)
            return { ok: false, reason: 'rate-limited' }
        }
        state.database
          .prepare(
            "INSERT INTO pause_commands(cmd_id,key_id,nonce,farm_id,agent_id,assignment_id,account_id,transport_id,capability_id,printer_key,wire_sha256,writer_id,claimed_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'claimed')",
          )
          .run(
            command.cmd_id,
            command.key_id,
            command.nonce,
            command.farm_id,
            command.agent_id,
            command.assignment_id,
            command.account_id,
            command.transport_id,
            command.capability_id,
            printerKey,
            wireSha256,
            state.writerId,
            now,
          )
        state.database
          .prepare(
            'DELETE FROM original_browser_provenance WHERE cmd_id NOT IN (SELECT cmd_id FROM pause_commands)',
          )
          .run()
        if (provenance)
          state.database
            .prepare('INSERT INTO original_browser_provenance VALUES(?,?)')
            .run(command.cmd_id, canonicalize(provenance))
        state.database
          .prepare(
            'DELETE FROM control_command_actions WHERE cmd_id NOT IN (SELECT cmd_id FROM pause_commands)',
          )
          .run()
        state.database
          .prepare(
            'DELETE FROM control_command_restarts WHERE cmd_id NOT IN (SELECT cmd_id FROM pause_commands)',
          )
          .run()
        if (command.restart)
          state.database
            .prepare('INSERT INTO control_command_restarts VALUES(?)')
            .run(command.cmd_id)
        // A plate confirmation and a hold clear are local journal writes with
        // no printer effect. The action table has neither, so their rows keep
        // replay protection, exclusion and the rate limit without an action.
        if (!actionlessCommands.has(command.action))
          state.database
            .prepare('INSERT INTO control_command_actions VALUES(?,?)')
            .run(command.cmd_id, command.action)
        state.database
          .prepare(
            'DELETE FROM control_tool_temperature_args WHERE cmd_id NOT IN (SELECT cmd_id FROM pause_commands)',
          )
          .run()
        if (command.toolArgs)
          state.database
            .prepare('INSERT INTO control_tool_temperature_args VALUES(?,?,?)')
            .run(
              command.cmd_id,
              command.toolArgs.tool,
              command.toolArgs.target_c,
            )
        return { ok: true }
      },
    )
    if (!result.ok) return result
    const receipt = new ClaimHandle()
    receipts.set(receipt, {
      journal: state,
      cmdId: command.cmd_id,
      markAttempted: false,
      marked: false,
      finishAttempted: false,
    })
    return { ok: true, receipt }
  } catch {
    return { ok: false, reason: 'storage-unavailable' }
  }
}
function receiptOf(state: State, handle: unknown): Receipt | null {
  if (!(handle instanceof ClaimHandle)) return null
  const receipt = receipts.get(handle)
  return receipt && receipt.journal === state && !receipt.finishAttempted
    ? receipt
    : null
}
/** The guarded dispatcher supplies its final sample to keep this write free of injected clock callbacks. */
export function markWriteStarted(
  handle: CommandJournalHandle,
  claim: CommandClaimHandle,
  observedWall?: number,
): boolean {
  const state = stateOf(handle),
    receipt = state && receiptOf(state, claim)
  if (!state || !receipt || receipt.markAttempted) return false
  receipt.markAttempted = true
  try {
    const marked = transaction(state, () => {
      const now = clockStep(state, observedWall)
      if (now === null) return false
      return (
        state.database
          .prepare(
            "UPDATE pause_commands SET status='write-started',write_started_at=? WHERE cmd_id=? AND writer_id=? AND status='claimed'",
          )
          .run(now, receipt.cmdId, state.writerId).changes === 1
      )
    })
    receipt.marked = marked
    return marked
  } catch {
    return false
  }
}
export function finishCommand(
  handle: CommandJournalHandle,
  claim: CommandClaimHandle,
  outcome: CommandJournalOutcome,
  reason: CommandJournalReason,
): boolean {
  return finishCommandInternal(handle, claim, outcome, reason, false, 0)
}
/** Trusted local measurement only. No injected clock is invoked after a dispatcher's final pure decision. */
export function finishCommandAt(
  handle: CommandJournalHandle,
  claim: CommandClaimHandle,
  outcome: CommandJournalOutcome,
  reason: CommandJournalReason,
  observedWall: number,
): boolean {
  return finishCommandInternal(
    handle,
    claim,
    outcome,
    reason,
    true,
    observedWall,
  )
}
function finishCommandInternal(
  handle: CommandJournalHandle,
  claim: CommandClaimHandle,
  outcome: CommandJournalOutcome,
  reason: CommandJournalReason,
  preSampled: boolean,
  observedWall: number,
): boolean {
  const state = stateOf(handle),
    receipt = state && receiptOf(state, claim)
  if (
    !state ||
    !receipt ||
    !['not-sent', 'applied', 'outcome-unknown'].includes(outcome) ||
    !Reason.safeParse(reason).success ||
    (outcome === 'applied' && !receipt.marked)
  )
    return false
  receipt.finishAttempted = true
  try {
    return transaction(state, () => {
      const now = clockStep(
        state,
        preSampled ? validateWall(observedWall) : sample(state),
      )
      if (now === null) return false
      const action = readCommandAction(handle, receipt.cmdId)
      // Stored as a settled row so it keeps replay protection for the usual
      // retention but no longer excludes later commands; the reason keeps it
      // an unknown outcome when read back.
      const released =
        outcome === 'outcome-unknown' &&
        reason === 'state-unconfirmed' &&
        receipt.marked &&
        action !== null &&
        !holdsPrinterWhenUnconfirmed.has(action)
      const stored = released ? 'applied' : outcome
      return (
        state.database
          .prepare(
            "UPDATE pause_commands SET status=?,reason=?,finished_at=?,retain_until=? WHERE cmd_id=? AND writer_id=? AND status IN ('claimed','write-started')",
          )
          .run(
            stored,
            reason,
            now,
            stored === 'outcome-unknown' ? null : now + RETENTION_MS,
            receipt.cmdId,
            state.writerId,
          ).changes === 1
      )
    })
  } catch {
    return false
  }
}
export type HoldScope = Readonly<{
  assignmentId: string
  farmId: string
  printerKey: string
}>
const scopeParams = (scope: HoldScope) =>
  [scope.assignmentId, scope.farmId, scope.printerKey] as const
const READY_HOLD = `finished_at<=? AND ${SAME_PRINTER} AND cmd_id IN (${RESTART_HOLDS})`
/**
 * True when ready evidence could release a hold of this printer now. The clock
 * is only sampled when the printer has a restart hold at all.
 */
export function hasReadyReleasableHold(
  handle: CommandJournalHandle,
  scope: HoldScope,
): boolean {
  const state = stateOf(handle)
  if (!state) return false
  try {
    const held = (finishedBy: number) =>
      !!state.database
        .prepare(
          `SELECT 1 FROM pause_commands WHERE ${NOT_INSPECTED} AND ${READY_HOLD} LIMIT 1`,
        )
        .get(finishedBy, ...scopeParams(scope))
    if (!held(Number.MAX_SAFE_INTEGER)) return false
    return transaction(state, () => {
      const now = clockStep(state)
      return now !== null && held(now - READY_EVIDENCE_SETTLE_MS)
    })
  } catch {
    return false
  }
}
/**
 * Releases the restart holds of a printer that was just observed ready. Only
 * trusted local evidence may call this; it sends and retries nothing.
 */
export function releaseHoldsOnReady(
  handle: CommandJournalHandle,
  scope: HoldScope,
): void {
  const state = stateOf(handle)
  if (!state) return
  try {
    transaction(state, () => {
      const now = clockStep(state)
      if (now === null) return
      state.database
        .prepare(`${SETTLE_UNCONFIRMED} AND ${READY_HOLD}`)
        .run(now - READY_EVIDENCE_SETTLE_MS, ...scopeParams(scope))
    })
  } catch {
    /* The hold stays: the timed release still bounds it. */
  }
}
/** Offer `clear_hold` for legacy holds and exact original-browser unknowns. */
export function hasUncertainHold(
  handle: CommandJournalHandle,
  scope: HoldScope,
): boolean {
  const state = stateOf(handle)
  if (!state) return false
  try {
    const held = () =>
      !!state.database
        .prepare(
          `SELECT 1 FROM pause_commands WHERE (${NORMALIZED_OUTCOME})='outcome-unknown' AND finished_at IS NOT NULL AND (status='outcome-unknown' OR EXISTS (SELECT 1 FROM original_browser_provenance b WHERE b.cmd_id=pause_commands.cmd_id)) AND ${NOT_INSPECTED} AND ${SAME_PRINTER} LIMIT 1`,
        )
        .get(...scopeParams(scope))
    if (!held()) return false
    return transaction(state, () => {
      const now = clockStep(state)
      if (now === null) return false
      releaseRestartHolds(state.database, now - FIRMWARE_RESTART_HOLD_MS)
      return held()
    })
  } catch {
    return false
  }
}
/**
 * The operator action behind a verified, claimed `clear_hold`: settles every
 * unconfirmed row of that printer. In-flight rows are left alone and nothing is
 * resent. The audit line is durable before the rows change; if it cannot be
 * written, every hold stays.
 */
export function clearUncertainHolds(
  handle: CommandJournalHandle,
  claim: CommandClaimHandle,
  role: string,
): boolean {
  const state = stateOf(handle),
    receipt = state && receiptOf(state, claim)
  if (!state || !receipt || !receipt.marked) return false
  try {
    return transaction(state, () => {
      const now = clockStep(state)
      if (now === null) return false
      const own = state.database
        .prepare(
          "SELECT p.farm_id,p.agent_id,p.assignment_id,p.printer_key,p.account_id,p.key_id,p.capability_id FROM pause_commands p LEFT JOIN control_command_actions a ON a.cmd_id=p.cmd_id WHERE p.cmd_id=? AND p.writer_id=? AND p.status='write-started' AND a.action IS NULL",
        )
        .get(receipt.cmdId, state.writerId)
      if (!own) return false
      const printer = [
        String(own.assignment_id),
        String(own.farm_id),
        String(own.printer_key),
      ] as const
      const cleared = state.database
        .prepare(
          `SELECT p.cmd_id,a.action,p.reason,p.claimed_at,p.finished_at FROM pause_commands p LEFT JOIN control_command_actions a ON a.cmd_id=p.cmd_id WHERE p.status='outcome-unknown' AND p.cmd_id NOT IN (SELECT cmd_id FROM replay_inspections) AND ${SAME_PRINTER}`,
        )
        .all(...printer)
      appendPrivateAudit(
        state.directory,
        HOLD_AUDIT_FILE,
        JSON.stringify({
          at: now,
          event: 'hold-cleared',
          cmd_id: receipt.cmdId,
          role,
          ...own,
          cleared,
        }) + '\n',
      )
      state.database
        .prepare(`${SETTLE_UNCONFIRMED} AND ${SAME_PRINTER}`)
        .run(...printer)
      return true
    })
  } catch {
    return false
  }
}
/** Claimed and write-started rows remain unresolved, never reconstructed as writable receipts. */
export function readCommandOutcome(
  handle: CommandJournalHandle,
  cmdId: string,
): BoundedCommandOutcome | null {
  const state = stateOf(handle)
  if (!state || !BrowserDeviceUuid.safeParse(cmdId).success) return null
  try {
    return transaction(state, () => {
      if (clockStep(state) === null) return null
      const row = state.database
        .prepare(
          `SELECT cmd_id AS cmdId,assignment_id AS assignmentId,farm_id AS farmId,printer_key AS printerKey,(${NORMALIZED_OUTCOME}) AS status,reason,claimed_at AS claimedAt,write_started_at AS writeStartedAt,finished_at AS finishedAt FROM pause_commands WHERE cmd_id=?`,
        )
        .get(cmdId)
      if (!row) return null
      const parsed = OutcomeRow.parse(row)
      return Object.freeze({
        ...parsed,
        status: z
          .enum(['not-sent', 'applied', 'outcome-unknown'])
          .parse(parsed.status),
      })
    })
  } catch {
    return null
  }
}
function closeState(state: State): void {
  state.database.close()
  state.closed = true
  const owners = openInodes.get(state.identity)
  owners?.delete(state)
  if (owners?.size === 0) openInodes.delete(state.identity)
}
export function closeCommandJournal(handle: CommandJournalHandle): void {
  const state = journals.get(handle)
  if (!state || state.closed) return
  if (state.guarded)
    throw new Error('Guarded journal requires revoke and drain')
  state.closed = true
  closeState(state)
}
export function openCommandJournal(input: {
  directory: string
  clock: () => number
  capacity?: number
}): CommandJournalHandle {
  return openJournal(input, false)
}
// Only a real completed attempt can supply current-epoch restart proof.
const completedProofEpochs = new WeakMap<QuiescentWriter, string>()

/**
 * Node 24.22.2 / SQLite 3.53.4 / Linux x64 default VFS,
 * local ext/XFS/Btrfs only, per sqlite-exclusive-lifetime-contract.md.
 * The private directory must stay mounted and unchanged. All cooperating
 * journal users must use this module, with no independent file descriptors or
 * separately linked SQLite copies. This does not defend against privileged
 * replacement, mount aliases, detached work, or broken filesystem locking.
 */
export function openGuardedJournal(
  input: Parameters<typeof openCommandJournal>[0],
) {
  const handle = openJournal(input, true)
  const state = journals.get(handle)!
  const lifetime = createJournalLifetime(
    handle,
    () => closeState(state),
    () => {
      state.sealed = true
    },
  )
  state.poison = lifetime.poison
  state.consumeProof = lifetime.consumeProof
  function attemptIdentity(attempt: string, printer: string) {
    BrowserDeviceUuid.parse(attempt)
    printerKey.parse(printer)
    return Object.freeze({
      journal: state.identity,
      epoch: state.writerId,
      attempt,
      printer,
    })
  }
  return Object.freeze({
    ...lifetime,
    async completeAttempt(
      handle: Parameters<typeof lifetime.completeAttempt>[0],
    ) {
      const proof = await lifetime.completeAttempt(handle)
      completedProofEpochs.set(proof, state.writerId)
      return proof
    },
    /** Register before claim/preparation; retain all descendants on this handle. */
    registerCommandAttempt(
      cmdId: string,
      printer: string,
      cleanup: Parameters<typeof lifetime.register>[1],
    ) {
      return lifetime.register(attemptIdentity(cmdId, printer), cleanup)
    },
  })
}

export function readCommandAction(
  handle: CommandJournalHandle,
  cmdId: string,
): string | null {
  const state = stateOf(handle)
  if (!state) return null
  const row = state.database
    .prepare('SELECT action FROM control_command_actions WHERE cmd_id=?')
    .get(cmdId)
  return typeof row?.action === 'string' ? row.action : null
}

/** Trusted internal evidence accessor, never authorization, completion or release evidence.
 * `signed-content-only` cannot establish authoritative library item/version ownership.
 * It can still support an approved exact original-command and wire-digest read when
 * the original principal, browser and origin match, its context verifies, and fresh
 * authorization constraints pass.
 */
export function readOriginalBrowserProvenance(
  handle: CommandJournalHandle,
  commandId: unknown,
): OriginalBrowserProvenance | null {
  const state = stateOf(handle)
  const id = BrowserDeviceUuid.safeParse(commandId)
  if (!state || !id.success) return null
  try {
    const row = state.database
      .prepare(
        'SELECT p.*,a.action,b.provenance FROM original_browser_provenance b JOIN pause_commands p USING(cmd_id) JOIN control_command_actions a USING(cmd_id) WHERE cmd_id=?',
      )
      .get(id.data)
    if (typeof row?.provenance !== 'string' || row.provenance.length > 4096)
      return null
    const parsed = OriginalBrowserProvenance.safeParse(
      JSON.parse(row.provenance),
    )
    if (
      !parsed.success ||
      parsed.data.attempt.cmd_id !== id.data ||
      sha256(canonicalize(parsed.data.library_context.args)) !==
        parsed.data.library_context.args_sha256
    )
      return null
    const attempt = parsed.data.attempt
    if (attempt.command_wire_sha256 !== row.wire_sha256) return null
    for (const field of [
      'cmd_id',
      'account_id',
      'key_id',
      'farm_id',
      'agent_id',
      'assignment_id',
      'printer_key',
      'action',
    ] as const) {
      if (attempt[field] !== row[field]) return null
    }
    return parsed.data
  } catch {
    return null
  }
}

/** Trusted current verifier output, never request assertions or historical rows. */
export type ReplayInspectionAuthority = Readonly<
  Pick<
    ReplayAttemptRef,
    | 'account_id'
    | 'key_id'
    | 'browser_thumbprint'
    | 'origin'
    | 'farm_id'
    | 'agent_id'
    | 'assignment_id'
    | 'printer_key'
  > & {
    transport_id: string
    role: 'owner' | 'admin' | 'operator'
    clear_hold: boolean
    issued_at: number
    expires_at: number
  }
>
type InspectionRequest = Extract<
  ReplayRecoveryRequest,
  { t: 'control.recovery-inspect' }
>
function inspectionReplyFits(
  request: InspectionRequest,
  receipt: ReplayInspectionReceipt,
): boolean {
  return ReplayRecoveryReply.safeParse({
    v: request.v,
    t: 'control.recovery-inspection-result',
    request_id: request.request_id,
    transport_id: request.transport_id,
    seq: request.seq,
    attempt: request.attempt,
    inspection_id: request.inspection_id,
    result: { status: 'recorded', receipt },
  }).success
}

function inspectionAuthorityMatches(
  authority: ReplayInspectionAuthority | null,
  request: InspectionRequest,
  now: number,
): boolean {
  return (
    authority !== null &&
    (authority.role === 'owner' || authority.role === 'admin') &&
    authority.clear_hold === true &&
    Number.isSafeInteger(authority.issued_at) &&
    Number.isSafeInteger(authority.expires_at) &&
    authority.issued_at >= 0 &&
    authority.issued_at <= now &&
    authority.expires_at > now &&
    authority.transport_id === request.transport_id &&
    (
      [
        'account_id',
        'key_id',
        'browser_thumbprint',
        'origin',
        'farm_id',
        'agent_id',
        'assignment_id',
        'printer_key',
      ] as const
    ).every((field) => authority[field] === request.attempt[field])
  )
}

/** Inactive, guarded-owner-only operation. It creates no claim or send authority.
 * A consumed proof cannot retry a write, even after failure. An exact durable
 * receipt may be read back under fresh matching authority without another proof.
 */
export function recordReplayInspection(input: {
  journal: CommandJournalHandle
  request: InspectionRequest
  proof?: QuiescentWriter | undefined
  currentAuthority: () => ReplayInspectionAuthority | null
}): ReplayInspectionReceipt | null {
  const state = stateOf(input.journal)
  const parsed = ReplayRecoveryRequest.safeParse(input.request)
  if (
    !state?.guarded ||
    !state.consumeProof ||
    !parsed.success ||
    parsed.data.t !== 'control.recovery-inspect'
  )
    return null
  const request = parsed.data
  try {
    return transaction(state, () => {
      const now = clockStep(state)
      if (
        now === null ||
        !inspectionAuthorityMatches(input.currentAuthority(), request, now)
      )
        return null
      const provenance = readOriginalBrowserProvenance(
        input.journal,
        request.attempt.cmd_id,
      )
      if (
        !provenance ||
        canonicalize(provenance.attempt) !== canonicalize(request.attempt)
      )
        return null
      const row = state.database
        .prepare(
          `SELECT *,(${NORMALIZED_OUTCOME}) AS normalized_status FROM pause_commands WHERE cmd_id=?`,
        )
        .get(request.attempt.cmd_id)
      // Startup alone cannot establish a completed original outcome. Current
      // drained proof remains mandatory even for a genuine prior-epoch row.
      if (
        !row ||
        typeof row.writer_id !== 'string' ||
        row.normalized_status !== 'outcome-unknown' ||
        row.reason === 'outcome-unknown' ||
        typeof row.finished_at !== 'number' ||
        typeof row.write_started_at !== 'number' ||
        row.finished_at < Number(row.claimed_at) ||
        row.finished_at > now ||
        (row.status === 'outcome-unknown'
          ? row.retain_until !== null
          : row.retain_until !== row.finished_at + RETENTION_MS) ||
        row.wire_sha256 !== request.attempt.command_wire_sha256
      )
        return null
      const existing = state.database
        .prepare(
          'SELECT * FROM replay_inspections WHERE cmd_id=? OR inspection_id=?',
        )
        .get(request.attempt.cmd_id, request.inspection_id)
      if (existing) {
        if (
          existing.cmd_id !== request.attempt.cmd_id ||
          existing.inspection_id !== request.inspection_id ||
          existing.writer_id !== row.writer_id ||
          existing.finished_at !== row.finished_at ||
          typeof existing.receipt !== 'string'
        )
          return null
        const receipt = ReplayInspectionReceipt.parse(
          JSON.parse(existing.receipt),
        )
        return canonicalize(receipt.attempt) ===
          canonicalize(request.attempt) &&
          receipt.inspection_id === request.inspection_id &&
          receipt.declaration === request.declaration &&
          receipt.inspected_at >= row.finished_at &&
          inspectionReplyFits(request, receipt) &&
          inspectionAuthorityMatches(
            input.currentAuthority(),
            request,
            sample(state),
          ) &&
          stateOf(input.journal) === state
          ? receipt
          : null
      }
      if (
        !input.proof ||
        (row.writer_id !== state.writerId &&
          completedProofEpochs.get(input.proof) !== state.writerId)
      )
        return null
      const finishedAt = row.finished_at
      const originalWriterId = row.writer_id
      const consume = state.consumeProof
      if (!consume) return null
      return consume(
        input.proof,
        {
          journal: state.identity,
          epoch: state.writerId,
          attempt: request.attempt.cmd_id,
          printer: request.attempt.printer_key,
        },
        (valid) => {
          const inspectedAt = sample(state)
          const receipt = ReplayInspectionReceipt.parse({
            inspection_id: request.inspection_id,
            attempt: request.attempt,
            inspected_at: inspectedAt,
            declaration: request.declaration,
            original_outcome: 'outcome-unknown',
            hold: 'released',
          })
          if (
            inspectedAt < now ||
            !inspectionReplyFits(request, receipt) ||
            !inspectionAuthorityMatches(
              input.currentAuthority(),
              request,
              inspectedAt,
            ) ||
            stateOf(input.journal) !== state ||
            !valid()
          )
            return null
          state.database
            .prepare('INSERT INTO replay_inspections VALUES(?,?,?,?,?)')
            .run(
              request.attempt.cmd_id,
              request.inspection_id,
              originalWriterId,
              finishedAt,
              canonicalize(receipt),
            )
          return receipt
        },
      )
    })
  } catch {
    return null
  }
}

/** Evidence only. The recovery reader must still verify its current authority. */
export function readReplayInspection(
  handle: CommandJournalHandle,
  attempt: ReplayAttemptRef,
): ReplayInspectionReceipt | null {
  const state = stateOf(handle)
  if (!state) return null
  try {
    const row = state.database
      .prepare('SELECT receipt FROM replay_inspections WHERE cmd_id=?')
      .get(attempt.cmd_id)
    if (typeof row?.receipt !== 'string') return null
    const receipt = ReplayInspectionReceipt.parse(JSON.parse(row.receipt))
    return canonicalize(receipt.attempt) === canonicalize(attempt)
      ? receipt
      : null
  } catch {
    return null
  }
}
