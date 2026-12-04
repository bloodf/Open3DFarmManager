/**
 * Command journal boundaries for the full review (#576) and the printer/API
 * scope (#668).
 *
 * The journal has exactly one external dependency: its own store. This file
 * doubles that boundary in process, so nothing here opens a database, runs a
 * statement, listens on a socket, drives a browser or reaches a printer. The
 * only files written are the task-owned fixture directory the module insists
 * on and the empty placeholder it creates next to the journal; the placeholder
 * is never opened as a database.
 *
 * The double keeps the journal's documented storage contract (command rows,
 * actions, restart marks, tool arguments and the metadata watermark) and
 * answers the statements the module issues. A statement the double does not
 * know raises, so a changed statement fails loudly instead of passing
 * quietly.
 *
 * What the existing Node journal tests do not cover, and what is covered
 * here:
 * - the API envelope path (`claimApiCommand`), which had no journal coverage;
 * - a stored record that does not match the outcome schema;
 * - a failed write: no partial claim, and never an automatic retry;
 * - a duplicate found by its key and nonce rather than by its command id;
 * - the previous writer's receipt after a reload: it may not resolve a row;
 * - a local write with no printer effect: an uncertain outcome must not hold
 *   the printer, in the same process or after a reload.
 */
import { afterEach, expect, test } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  API_ENVELOPE_ISSUER,
  type ApiEnvelopeV1,
} from '../../packages/farm-protocol/src/api-envelope.ts'

const RETENTION_MS = 600_000
const RESTART_HOLD_MS = 60_000

type StoredRow = {
  cmd_id: string
  key_id: string
  nonce: string
  farm_id: string
  agent_id: string
  assignment_id: string
  account_id: string
  transport_id: string
  capability_id: string
  printer_key: string
  wire_sha256: string
  writer_id: string
  claimed_at: number
  write_started_at: number | null
  finished_at: number | null
  status: string
  reason: string | null
  retain_until: number | null
}

type StoredJournal = {
  version: number
  applicationId: number
  schema: string[]
  highWater: number
  rows: Map<string, StoredRow>
  actions: Map<string, string>
  restarts: Set<string>
  toolArgs: Map<string, { tool: number; target_c: number }>
  /** Every statement the module issued, in order. */
  statements: string[]
  /** Statement names that fail on demand. */
  faults: Set<string>
}

const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim()

/**
 * The statements the journal issues, named by what they do. The double
 * answers only these; anything else raises.
 */
function classify(sql: string): string | null {
  const s = normalize(sql)
  if (s === 'PRAGMA user_version') return 'pragma:user_version'
  if (s === 'PRAGMA application_id') return 'pragma:application_id'
  if (s === 'PRAGMA journal_mode') return 'pragma:journal_mode'
  if (s === 'PRAGMA synchronous') return 'pragma:synchronous'
  if (s.startsWith('PRAGMA trusted_schema=OFF')) return 'pragma:setup'
  if (s === 'BEGIN IMMEDIATE') return 'tx:begin'
  if (s === 'COMMIT') return 'tx:commit'
  if (s === 'ROLLBACK') return 'tx:rollback'
  if (s.startsWith('INSERT INTO pause_meta VALUES(1,0)')) return 'schema:seed'
  if (s.startsWith('CREATE TABLE') || s.startsWith('CREATE INDEX'))
    return 'schema:create'
  if (s.startsWith('SELECT count(*) AS n FROM sqlite_schema'))
    return 'schema:count'
  if (s.startsWith('SELECT sql FROM sqlite_schema')) return 'schema:list'
  if (s === 'SELECT count(*) AS n,min(id) AS id FROM pause_meta')
    return 'meta:count'
  if (s === 'SELECT high_water FROM pause_meta WHERE id=1')
    return 'meta:high_water'
  if (s.startsWith('UPDATE pause_meta SET high_water='))
    return 'meta:high_water_set'
  if (s.startsWith("UPDATE pause_commands SET status='outcome-unknown'"))
    return 'rows:recover'
  if (s.startsWith("UPDATE pause_commands SET status='applied'")) {
    // Four settle shapes: the local writes, the restart holds, the ready
    // evidence and the operator clear.
    if (s.includes('NOT IN (SELECT cmd_id FROM control_command_actions)'))
      return 'rows:settle_local'
    if (s.includes('finished_at<=?') && s.includes('assignment_id=?'))
      return 'rows:settle_ready'
    if (s.includes('finished_at<=?')) return 'rows:settle_restart'
    return 'rows:settle_printer'
  }
  if (s.startsWith('DELETE FROM pause_commands WHERE status IN'))
    return 'rows:sweep'
  if (
    s ===
    'SELECT 1 FROM pause_commands WHERE cmd_id=? OR (key_id=? AND nonce=?) LIMIT 1'
  )
    return 'claim:replay'
  if (s.startsWith('SELECT 1 FROM pause_commands WHERE status IN ('))
    return 'claim:busy'
  if (s === 'SELECT count(*) AS n FROM pause_commands') return 'claim:count'
  if (s.startsWith('SELECT count(*) AS n FROM pause_commands LEFT JOIN'))
    return 'claim:rate'
  if (
    s.startsWith(
      'SELECT count(*) AS n FROM pause_commands p JOIN control_command_actions',
    )
  )
    return 'claim:action_rate'
  if (
    s.startsWith(
      'SELECT count(*) AS n FROM pause_commands p JOIN control_command_restarts',
    )
  )
    return 'claim:restart_rate'
  if (s.startsWith('INSERT INTO pause_commands(')) return 'claim:insert'
  if (s.startsWith('DELETE FROM control_command_actions'))
    return 'claim:prune_actions'
  if (s.startsWith('DELETE FROM control_command_restarts'))
    return 'claim:prune_restarts'
  if (s === 'INSERT INTO control_command_restarts VALUES(?)')
    return 'claim:insert_restart'
  if (s === 'INSERT INTO control_command_actions VALUES(?,?)')
    return 'claim:insert_action'
  if (s.startsWith('DELETE FROM control_tool_temperature_args'))
    return 'claim:prune_tool_args'
  if (s === 'INSERT INTO control_tool_temperature_args VALUES(?,?,?)')
    return 'claim:insert_tool_args'
  if (s.startsWith("UPDATE pause_commands SET status='write-started'"))
    return 'rows:write_started'
  if (s.startsWith('UPDATE pause_commands SET status=?,reason=?,finished_at=?'))
    return 'rows:finish'
  if (s.startsWith('SELECT cmd_id AS cmdId,assignment_id AS assignmentId'))
    return 'outcome:read'
  if (s === 'SELECT action FROM control_command_actions WHERE cmd_id=?')
    return 'action:read'
  if (s.startsWith('SELECT 1 FROM pause_commands WHERE finished_at<=?'))
    return 'hold:ready'
  if (
    s.startsWith(
      "SELECT 1 FROM pause_commands WHERE status='outcome-unknown' AND (assignment_id=?",
    )
  )
    return 'hold:uncertain'
  if (s.startsWith('SELECT p.farm_id,p.agent_id,p.assignment_id,p.printer_key'))
    return 'hold:own'
  if (
    s.startsWith('SELECT p.cmd_id,a.action,p.reason,p.claimed_at,p.finished_at')
  )
    return 'hold:cleared'
  return null
}

const stores = new Map<string, StoredJournal>()

function emptyJournal(): StoredJournal {
  return {
    version: 0,
    applicationId: 0,
    schema: [],
    highWater: 0,
    rows: new Map(),
    actions: new Map(),
    restarts: new Set(),
    toolArgs: new Map(),
    statements: [],
    faults: new Set(),
  }
}

function journalPath(directory: string) {
  return join(directory, 'pause-commands.sqlite')
}

/** The double's view of the store the module opened for a directory. */
function storedJournal(directory: string): StoredJournal {
  const path = journalPath(directory)
  const existing = stores.get(path)
  if (existing) return existing
  const created = emptyJournal()
  stores.set(path, created)
  return created
}

function snapshotOf(journal: StoredJournal): StoredJournal {
  return {
    ...journal,
    schema: [...journal.schema],
    rows: new Map(
      [...journal.rows].map(([id, row]) => [id, { ...row }] as const),
    ),
    actions: new Map(journal.actions),
    restarts: new Set(journal.restarts),
    toolArgs: new Map(journal.toolArgs),
    statements: [...journal.statements],
    faults: new Set(journal.faults),
  }
}

function restoreFrom(journal: StoredJournal, snapshot: StoredJournal): void {
  journal.schema = snapshot.schema
  journal.highWater = snapshot.highWater
  journal.rows = snapshot.rows
  journal.actions = snapshot.actions
  journal.restarts = snapshot.restarts
  journal.toolArgs = snapshot.toolArgs
}

function actionOf(journal: StoredJournal, cmdId: string): string | undefined {
  return journal.actions.get(cmdId)
}

function samePrinter(
  row: StoredRow,
  assignment: string,
  farm: string,
  printer: string,
): boolean {
  return (
    row.assignment_id === assignment ||
    (row.farm_id === farm && row.printer_key === printer)
  )
}

/** The journal's documented restart holds. */
function isRestartHold(journal: StoredJournal, row: StoredRow): boolean {
  const action = actionOf(journal, row.cmd_id)
  if (action === 'firmware_restart') return true
  if (action === 'config_write') return journal.restarts.has(row.cmd_id)
  if (action !== 'emergency_stop') return false
  for (const other of journal.rows.values()) {
    if (!journal.restarts.has(other.cmd_id)) continue
    if (other.status === 'not-sent') continue
    if (!samePrinter(other, row.assignment_id, row.farm_id, row.printer_key))
      continue
    if (other.claimed_at > row.claimed_at) continue
    if (
      other.finished_at !== null &&
      row.claimed_at >= other.finished_at + RESTART_HOLD_MS
    )
      continue
    return true
  }
  return false
}

/** The settled form every released row takes. */
function settle(journal: StoredJournal, row: StoredRow): void {
  row.status = 'applied'
  row.reason = 'state-unconfirmed'
  row.write_started_at = row.write_started_at ?? row.finished_at
  row.retain_until = (row.finished_at ?? 0) + RETENTION_MS
}

class FakeStatement {
  constructor(
    private readonly db: FakeDatabase,
    private readonly sql: string,
  ) {}
  get(...params: unknown[]): unknown {
    return this.db.execute(this.sql, 'get', params)
  }
  all(...params: unknown[]): unknown {
    return this.db.execute(this.sql, 'all', params)
  }
  run(...params: unknown[]): unknown {
    return this.db.execute(this.sql, 'run', params)
  }
}

class FakeDatabase {
  readonly journal: StoredJournal
  private pending: StoredJournal | null = null
  closed = false
  constructor(path: string) {
    const existing = stores.get(path)
    this.journal = existing ?? emptyJournal()
    stores.set(path, this.journal)
  }
  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql)
  }
  exec(sql: string): void {
    this.execute(sql, 'exec', [])
  }
  close(): void {
    this.closed = true
  }
  execute(
    sql: string,
    mode: 'get' | 'all' | 'run' | 'exec',
    params: unknown[],
  ): unknown {
    const kind = classify(sql)
    if (!kind)
      throw new Error(`unexpected journal statement: ${normalize(sql)}`)
    const journal = this.journal
    journal.statements.push(kind)
    if (journal.faults.has(kind))
      throw new Error(`synthetic storage failure: ${kind}`)
    switch (kind) {
      case 'pragma:user_version':
        return { user_version: journal.version }
      case 'pragma:application_id':
        return { application_id: journal.applicationId }
      case 'pragma:journal_mode':
        return { journal_mode: 'wal' }
      case 'pragma:synchronous':
        return { synchronous: 2 }
      case 'pragma:setup':
        return undefined
      case 'tx:begin':
        this.pending = snapshotOf(journal)
        return undefined
      case 'tx:commit':
        this.pending = null
        return undefined
      case 'tx:rollback':
        if (this.pending) restoreFrom(journal, this.pending)
        this.pending = null
        return undefined
      case 'schema:seed': {
        const seeded =
          /PRAGMA application_id=(\d+); PRAGMA user_version=(\d+);/.exec(
            normalize(sql),
          )
        journal.applicationId = Number(seeded?.[1] ?? 0)
        journal.version = Number(seeded?.[2] ?? 0)
        return undefined
      }
      case 'schema:create':
        journal.schema.push(sql)
        return undefined
      case 'schema:count':
        return { n: journal.schema.length }
      case 'schema:list':
        return journal.schema
          .slice()
          .sort()
          .map((text) => ({ sql: text }))
      case 'meta:count':
        return { n: 1, id: 1 }
      case 'meta:high_water':
        return { high_water: journal.highWater }
      case 'meta:high_water_set':
        journal.highWater = Number(params[0])
        return { changes: 1 }
      case 'rows:recover': {
        const writerId = String(params[0])
        let changes = 0
        for (const row of journal.rows.values()) {
          if (row.writer_id === writerId) continue
          if (row.status !== 'claimed' && row.status !== 'write-started')
            continue
          row.status = 'outcome-unknown'
          row.reason = 'outcome-unknown'
          row.finished_at = row.write_started_at ?? row.claimed_at
          row.retain_until = null
          changes += 1
        }
        return { changes }
      }
      case 'rows:settle_local': {
        let changes = 0
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (actionOf(journal, row.cmd_id) !== undefined) continue
          settle(journal, row)
          changes += 1
        }
        return { changes }
      }
      case 'rows:settle_restart': {
        const finishedBy = Number(params[0])
        let changes = 0
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (row.finished_at === null || row.finished_at > finishedBy) continue
          if (!isRestartHold(journal, row)) continue
          settle(journal, row)
          changes += 1
        }
        return { changes }
      }
      case 'rows:settle_ready': {
        const finishedBy = Number(params[0])
        const assignment = String(params[1])
        const farm = String(params[2])
        const printer = String(params[3])
        let changes = 0
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (row.finished_at === null || row.finished_at > finishedBy) continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          if (!isRestartHold(journal, row)) continue
          settle(journal, row)
          changes += 1
        }
        return { changes }
      }
      case 'rows:settle_printer': {
        const assignment = String(params[0])
        const farm = String(params[1])
        const printer = String(params[2])
        let changes = 0
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          settle(journal, row)
          changes += 1
        }
        return { changes }
      }
      case 'rows:sweep': {
        const now = Number(params[0])
        let changes = 0
        for (const [id, row] of journal.rows) {
          if (row.status !== 'not-sent' && row.status !== 'applied') continue
          if (row.retain_until === null || row.retain_until > now) continue
          journal.rows.delete(id)
          changes += 1
        }
        return { changes }
      }
      case 'claim:replay': {
        const cmdId = String(params[0])
        const keyId = String(params[1])
        const nonce = String(params[2])
        for (const row of journal.rows.values()) {
          if (
            row.cmd_id === cmdId ||
            (row.key_id === keyId && row.nonce === nonce)
          )
            return { 1: 1 }
        }
        return undefined
      }
      case 'claim:busy': {
        const statuses = /status IN \(([^)]*)\)/.exec(normalize(sql))?.[1] ?? ''
        const allowed = new Set(
          statuses.split(',').map((value) => value.trim().replace(/'/g, '')),
        )
        const assignment = String(params[0])
        const farm = String(params[1])
        const printer = String(params[2])
        for (const row of journal.rows.values()) {
          if (!allowed.has(row.status)) continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          return { 1: 1 }
        }
        return undefined
      }
      case 'claim:count':
        return { n: journal.rows.size }
      case 'claim:rate': {
        const farm = String(params[0])
        const printer = String(params[1])
        const exclude = Number(params[2]) === 1
        const since = Number(params[3])
        let n = 0
        for (const row of journal.rows.values()) {
          if (row.farm_id !== farm || row.printer_key !== printer) continue
          const isExclude = actionOf(journal, row.cmd_id) === 'exclude_object'
          if (isExclude !== exclude) continue
          const at = isExclude ? row.write_started_at : row.claimed_at
          if (at === null || at <= since) continue
          n += 1
        }
        return { n }
      }
      case 'claim:action_rate': {
        const farm = String(params[0])
        const printer = String(params[1])
        const action = String(params[2])
        const since = Number(params[3])
        let n = 0
        for (const row of journal.rows.values()) {
          if (row.farm_id !== farm || row.printer_key !== printer) continue
          if (actionOf(journal, row.cmd_id) !== action) continue
          if (row.claimed_at <= since) continue
          n += 1
        }
        return { n }
      }
      case 'claim:restart_rate': {
        const farm = String(params[0])
        const printer = String(params[1])
        const since = Number(params[2])
        let n = 0
        for (const row of journal.rows.values()) {
          if (row.farm_id !== farm || row.printer_key !== printer) continue
          if (!journal.restarts.has(row.cmd_id)) continue
          if (row.status === 'not-sent') continue
          if (row.claimed_at <= since) continue
          n += 1
        }
        return { n }
      }
      case 'claim:insert': {
        const text = (index: number) => String(params[index])
        const cmdId = text(0)
        const keyId = text(1)
        const nonce = text(2)
        const farm = text(3)
        const agent = text(4)
        const assignment = text(5)
        const account = text(6)
        const transport = text(7)
        const capability = text(8)
        const printer = text(9)
        const wire = text(10)
        const writerId = text(11)
        const claimedAt = Number(text(12))
        journal.rows.set(cmdId, {
          cmd_id: cmdId,
          key_id: keyId,
          nonce,
          farm_id: farm,
          agent_id: agent,
          assignment_id: assignment,
          account_id: account,
          transport_id: transport,
          capability_id: capability,
          printer_key: printer,
          wire_sha256: wire,
          writer_id: writerId,
          claimed_at: claimedAt,
          write_started_at: null,
          finished_at: null,
          status: 'claimed',
          reason: null,
          retain_until: null,
        })
        return { changes: 1 }
      }
      case 'claim:prune_actions': {
        let changes = 0
        for (const cmdId of [...journal.actions.keys()]) {
          if (journal.rows.has(cmdId)) continue
          journal.actions.delete(cmdId)
          changes += 1
        }
        return { changes }
      }
      case 'claim:prune_restarts': {
        let changes = 0
        for (const cmdId of [...journal.restarts]) {
          if (journal.rows.has(cmdId)) continue
          journal.restarts.delete(cmdId)
          changes += 1
        }
        return { changes }
      }
      case 'claim:insert_restart':
        journal.restarts.add(String(params[0]))
        return { changes: 1 }
      case 'claim:insert_action':
        journal.actions.set(String(params[0]), String(params[1]))
        return { changes: 1 }
      case 'claim:prune_tool_args': {
        let changes = 0
        for (const cmdId of [...journal.toolArgs.keys()]) {
          if (journal.rows.has(cmdId)) continue
          journal.toolArgs.delete(cmdId)
          changes += 1
        }
        return { changes }
      }
      case 'claim:insert_tool_args':
        journal.toolArgs.set(String(params[0]), {
          tool: Number(params[1]),
          target_c: Number(params[2]),
        })
        return { changes: 1 }
      case 'rows:write_started': {
        const now = Number(params[0])
        const cmdId = String(params[1])
        const writerId = String(params[2])
        const row = journal.rows.get(cmdId)
        if (!row || row.writer_id !== writerId || row.status !== 'claimed')
          return { changes: 0 }
        row.status = 'write-started'
        row.write_started_at = now
        return { changes: 1 }
      }
      case 'rows:finish': {
        const status = String(params[0])
        const reason = String(params[1])
        const finishedAt = Number(params[2])
        const retainUntil = params[3] === null ? null : Number(params[3])
        const cmdId = String(params[4])
        const writerId = String(params[5])
        const row = journal.rows.get(cmdId)
        if (!row || row.writer_id !== writerId) return { changes: 0 }
        if (row.status !== 'claimed' && row.status !== 'write-started')
          return { changes: 0 }
        row.status = status
        row.reason = reason
        row.finished_at = finishedAt
        row.retain_until = retainUntil
        return { changes: 1 }
      }
      case 'outcome:read': {
        const row = journal.rows.get(String(params[0]))
        if (!row) return undefined
        return {
          cmdId: row.cmd_id,
          assignmentId: row.assignment_id,
          farmId: row.farm_id,
          printerKey: row.printer_key,
          status: row.status,
          reason: row.reason,
          claimedAt: row.claimed_at,
          writeStartedAt: row.write_started_at,
          finishedAt: row.finished_at,
        }
      }
      case 'action:read': {
        const action = actionOf(journal, String(params[0]))
        return action === undefined ? undefined : { action }
      }
      case 'hold:ready': {
        const finishedBy = Number(params[0])
        const assignment = String(params[1])
        const farm = String(params[2])
        const printer = String(params[3])
        for (const row of journal.rows.values()) {
          if (row.finished_at === null || row.finished_at > finishedBy) continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          if (!isRestartHold(journal, row)) continue
          return { 1: 1 }
        }
        return undefined
      }
      case 'hold:uncertain': {
        const assignment = String(params[0])
        const farm = String(params[1])
        const printer = String(params[2])
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          return { 1: 1 }
        }
        return undefined
      }
      case 'hold:own': {
        const cmdId = String(params[0])
        const writerId = String(params[1])
        const row = journal.rows.get(cmdId)
        if (
          !row ||
          row.writer_id !== writerId ||
          row.status !== 'write-started'
        )
          return undefined
        if (actionOf(journal, cmdId) !== undefined) return undefined
        return {
          farm_id: row.farm_id,
          agent_id: row.agent_id,
          assignment_id: row.assignment_id,
          printer_key: row.printer_key,
          account_id: row.account_id,
          key_id: row.key_id,
          capability_id: row.capability_id,
        }
      }
      case 'hold:cleared': {
        const assignment = String(params[0])
        const farm = String(params[1])
        const printer = String(params[2])
        const cleared: Array<Record<string, unknown>> = []
        for (const row of journal.rows.values()) {
          if (row.status !== 'outcome-unknown') continue
          if (!samePrinter(row, assignment, farm, printer)) continue
          cleared.push({
            cmd_id: row.cmd_id,
            action: actionOf(journal, row.cmd_id) ?? null,
            reason: row.reason,
            claimed_at: row.claimed_at,
            finished_at: row.finished_at,
          })
        }
        return cleared
      }
      default:
        throw new Error(`unexpected journal statement: ${kind}`)
    }
  }
}

// The journal opens its store through the builtin module loader. The double
// replaces that one boundary before the module is imported, so no database is
// ever opened and no statement is ever executed.
const realGetBuiltinModule = process.getBuiltinModule
process.getBuiltinModule = ((id: string) =>
  id === 'node:sqlite'
    ? { DatabaseSync: FakeDatabase }
    : realGetBuiltinModule(id)) as unknown as typeof process.getBuiltinModule

const journal =
  await import('../../packages/connector/src/control/command-journal.ts')

process.getBuiltinModule = realGetBuiltinModule

const {
  claimApiCommand,
  claimCommand,
  closeCommandJournal,
  finishCommand,
  hasUncertainHold,
  markWriteStarted,
  openCommandJournal,
  readCommandAction,
  readCommandOutcome,
} = journal

const fixtures: string[] = []
afterEach(() => {
  for (const directory of fixtures.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), 'connector-command-journal-'))
  fixtures.push(directory)
  return directory
}

type Scope = {
  farm_id: string
  agent_id: string
  account_id: string
  key_id: string
  transport_id: string
  capability_id: string
  assignment_id: string
}

function scope(): Scope {
  return {
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'text_account',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: randomUUID(),
  }
}

type BrowserAction = 'pause' | 'confirm_collection' | 'clear_hold'

function browserCommand(ids: Scope, action: BrowserAction = 'pause') {
  return {
    v: 2 as const,
    purpose: (action === 'pause' ? 'printer-pause' : 'printer-control') as
      'printer-pause' | 'printer-control',
    cmd_id: randomUUID(),
    ...ids,
    action,
    args: action === 'confirm_collection' ? { attempt: '1' } : {},
    issued_at: 1000,
    expires_at: 6000,
    nonce: randomBytes(16).toString('base64url'),
    sig: 'A'.repeat(86),
  }
}

function apiEnvelope(ids: Scope, action: 'pause' | 'job_pause'): ApiEnvelopeV1 {
  return {
    v: 1,
    purpose: 'api-envelope',
    issuer: API_ENVELOPE_ISSUER,
    kid: 'api-issuer-key',
    app_id: randomUUID(),
    grant_id: randomUUID(),
    farm_id: ids.farm_id,
    agent_id: ids.agent_id,
    assignment_id: ids.assignment_id,
    resource_id: randomUUID(),
    cmd_id: randomUUID(),
    nonce: randomBytes(16).toString('base64url'),
    issued_at: 1000,
    expires_at: 61000,
    kind: 'action',
    action:
      action === 'job_pause'
        ? {
            action: 'job_pause',
            args: { expectedRunId: randomUUID() },
          }
        : { action: 'pause', args: {} },
  }
}

const wire = 'a'.repeat(64)

test('the API envelope path shares the browser exclusion and its replay protection', () => {
  const directory = fixture()
  const ids = scope()
  // Another assignment on the same farm and printer: the printer is what
  // the journal excludes.
  const browser = browserCommand({ ...ids, assignment_id: randomUUID() })
  const envelope = apiEnvelope(ids, 'pause')
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    // The API envelope claims the printer.
    const api = claimApiCommand(handle, {
      envelope,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(api.ok).toBe(true)
    // The same envelope twice is a replay, not a second command.
    expect(
      claimApiCommand(handle, {
        envelope,
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'replay' })
    // Another assignment on the same printer is still the same printer.
    expect(
      claimCommand(handle, {
        command: browser,
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'assignment-busy' })
    // And the other way round: a browser command holds the printer for an
    // API envelope too.
    const other = scope()
    const otherBrowser = browserCommand(other)
    expect(
      claimCommand(handle, {
        command: otherBrowser,
        printerKey: 'printer-2',
        wireSha256: wire,
      }).ok,
    ).toBe(true)
    expect(
      claimApiCommand(handle, {
        envelope: apiEnvelope(other, 'pause'),
        printerKey: 'printer-2',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'assignment-busy' })
  } finally {
    closeCommandJournal(handle)
  }
})

test('an API run control is journalled as the printer action it stops', () => {
  const directory = fixture()
  const ids = scope()
  const envelope = apiEnvelope(ids, 'job_pause')
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    const claim = claimApiCommand(handle, {
      envelope,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(claim.ok).toBe(true)
    if (!claim.ok) return
    expect(readCommandAction(handle, envelope.cmd_id)).toBe('pause')
    expect(markWriteStarted(handle, claim.receipt)).toBe(true)
    expect(
      finishCommand(
        handle,
        claim.receipt,
        'outcome-unknown',
        'state-unconfirmed',
      ),
    ).toBe(true)
    // A stop that may have reached the printer keeps holding it.
    expect(
      hasUncertainHold(handle, {
        assignmentId: ids.assignment_id,
        farmId: ids.farm_id,
        printerKey: 'printer-1',
      }),
    ).toBe(true)
    expect(
      claimCommand(handle, {
        command: browserCommand({ ...ids, assignment_id: randomUUID() }),
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'assignment-busy' })
  } finally {
    closeCommandJournal(handle)
  }
})

test('a stored record that does not match the outcome schema is not reported', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids)
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    const claim = claimCommand(handle, {
      command,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(claim.ok).toBe(true)
    const stored = storedJournal(directory)
    const row = stored.rows.get(command.cmd_id)
    expect(row).toBeDefined()
    if (!row) return
    // A record the schema does not describe must not become a result.
    row.assignment_id = 'not-a-uuid'
    expect(readCommandOutcome(handle, command.cmd_id)).toBeNull()
    row.assignment_id = ids.assignment_id
    row.status = 'settled-somehow'
    expect(readCommandOutcome(handle, command.cmd_id)).toBeNull()
  } finally {
    closeCommandJournal(handle)
  }
})

test('a failed write leaves no claim behind and is never retried', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids)
  const stored = storedJournal(directory)
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    stored.faults.add('claim:insert')
    expect(
      claimCommand(handle, {
        command,
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'storage-unavailable' })
    // Nothing was half written: the claim left no row behind.
    expect(stored.rows.size).toBe(0)
    stored.faults.delete('claim:insert')
    const claim = claimCommand(handle, {
      command,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(claim.ok).toBe(true)
    if (!claim.ok) return
    stored.faults.add('rows:write_started')
    expect(markWriteStarted(handle, claim.receipt)).toBe(false)
    expect(stored.rows.get(command.cmd_id)?.status).toBe('claimed')
    // The attempt is spent: it is never repeated on its own.
    const before = stored.statements.length
    expect(markWriteStarted(handle, claim.receipt)).toBe(false)
    expect(stored.statements.length).toBe(before)
    stored.faults.delete('rows:write_started')
    // Without a confirmed write start the outcome may not be reported applied.
    expect(finishCommand(handle, claim.receipt, 'applied', 'applied')).toBe(
      false,
    )
    expect(readCommandOutcome(handle, command.cmd_id)?.status).toBe(
      'outcome-unknown',
    )
  } finally {
    closeCommandJournal(handle)
  }
})

test('a duplicate is refused by its key and nonce and stays refused after a reload', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids)
  const stored = storedJournal(directory)
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    const claim = claimCommand(handle, {
      command,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(claim.ok).toBe(true)
    // Another command id under the same key and nonce is the same command.
    const before = stored.statements.length
    expect(
      claimCommand(handle, {
        command: { ...command, cmd_id: randomUUID() },
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'replay' })
    expect(
      stored.statements.slice(before).filter((kind) => kind === 'claim:insert'),
    ).toEqual([])
    expect(stored.rows.size).toBe(1)
  } finally {
    closeCommandJournal(handle)
  }
  const reopened = openCommandJournal({ directory, clock: () => 1000 })
  try {
    expect(
      claimCommand(reopened, {
        command,
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'replay' })
  } finally {
    closeCommandJournal(reopened)
  }
})

test('an interrupted command is durable unknown after a reload and its writer may not resolve it', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids)
  const stored = storedJournal(directory)
  const first = openCommandJournal({ directory, clock: () => 1000 })
  const claim = claimCommand(first, {
    command,
    printerKey: 'printer-1',
    wireSha256: wire,
  })
  expect(claim.ok).toBe(true)
  if (!claim.ok) return
  expect(markWriteStarted(first, claim.receipt)).toBe(true)
  // The writer dies here: the row stays open for another writer.
  const second = openCommandJournal({ directory, clock: () => 1000 })
  try {
    const outcome = readCommandOutcome(second, command.cmd_id)
    expect(outcome?.status).toBe('outcome-unknown')
    expect(outcome?.finishedAt).toBe(outcome?.writeStartedAt)
    // The interrupted command still holds the printer.
    expect(
      claimCommand(second, {
        command: browserCommand({ ...ids, assignment_id: randomUUID() }),
        printerKey: 'printer-1',
        wireSha256: wire,
      }),
    ).toEqual({ ok: false, reason: 'assignment-busy' })
    // The writer that died may not resolve the row it left behind.
    expect(finishCommand(first, claim.receipt, 'not-sent', 'not-sent')).toBe(
      false,
    )
    expect(stored.rows.get(command.cmd_id)?.status).toBe('outcome-unknown')
  } finally {
    closeCommandJournal(second)
    closeCommandJournal(first)
  }
})

test('a local write with no printer effect does not hold the printer when uncertain', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids, 'confirm_collection')
  const handle = openCommandJournal({ directory, clock: () => 1000 })
  try {
    const claim = claimCommand(handle, {
      command,
      printerKey: 'printer-1',
      wireSha256: wire,
    })
    expect(claim.ok).toBe(true)
    if (!claim.ok) return
    expect(markWriteStarted(handle, claim.receipt)).toBe(true)
    expect(
      finishCommand(
        handle,
        claim.receipt,
        'outcome-unknown',
        'state-unconfirmed',
      ),
    ).toBe(true)
    // The result stays unknown.
    expect(readCommandOutcome(handle, command.cmd_id)?.status).toBe(
      'outcome-unknown',
    )
    // A plate confirmation never reaches the printer, so it must not hold it.
    expect(
      hasUncertainHold(handle, {
        assignmentId: ids.assignment_id,
        farmId: ids.farm_id,
        printerKey: 'printer-1',
      }),
    ).toBe(false)
    expect(
      claimCommand(handle, {
        command: browserCommand(ids),
        printerKey: 'printer-1',
        wireSha256: wire,
      }).ok,
    ).toBe(true)
  } finally {
    closeCommandJournal(handle)
  }
})

test('an interrupted local write does not hold the printer after a reload', () => {
  const directory = fixture()
  const ids = scope()
  const command = browserCommand(ids, 'confirm_collection')
  const first = openCommandJournal({ directory, clock: () => 1000 })
  const claim = claimCommand(first, {
    command,
    printerKey: 'printer-1',
    wireSha256: wire,
  })
  expect(claim.ok).toBe(true)
  if (!claim.ok) return
  expect(markWriteStarted(first, claim.receipt)).toBe(true)
  const second = openCommandJournal({ directory, clock: () => 1000 })
  try {
    // The result of the interrupted local write stays unknown.
    expect(readCommandOutcome(second, command.cmd_id)?.status).toBe(
      'outcome-unknown',
    )
    // It never reached the printer, so it must not hold the printer.
    expect(
      hasUncertainHold(second, {
        assignmentId: ids.assignment_id,
        farmId: ids.farm_id,
        printerKey: 'printer-1',
      }),
    ).toBe(false)
    expect(
      claimCommand(second, {
        command: browserCommand(ids),
        printerKey: 'printer-1',
        wireSha256: wire,
      }).ok,
    ).toBe(true)
  } finally {
    closeCommandJournal(second)
    closeCommandJournal(first)
  }
})
