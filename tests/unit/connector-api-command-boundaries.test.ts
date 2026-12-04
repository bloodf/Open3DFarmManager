import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPrinterBindingRegistry,
  provisionSdcpPrinter,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import { withCollectionHold } from '../../packages/connector/src/control/queue-collection-hold.ts'
import { createApiCommandRunner } from '../../packages/connector/src/runtime/api-command.ts'
import {
  API_ENVELOPE_ISSUER,
  decodeApiEnvelopeResultFrame,
  encodeApiEnvelopeFrame,
  newApiEnvelopeNonce,
  signApiEnvelope,
  type ApiEnvelopeV1,
} from '../../packages/farm-protocol/src/api-envelope.ts'
import { acceptedArtifact } from '../fixtures/resin-artifacts/contracts.ts'

// The real journal opens SQLite. This double keeps only the claim contract the
// runner depends on: one claim per cmd_id and per (kid, nonce).
const journal = vi.hoisted(() => {
  const rows = new Map<string, { status: string; reason?: string }>()
  const used = new Set<string>()
  return {
    rows,
    used,
    claimApiCommand(
      _handle: unknown,
      input: { envelope: { cmd_id: string; kid: string; nonce: string } },
    ) {
      const { cmd_id, kid, nonce } = input.envelope
      if (rows.has(cmd_id) || used.has(`${kid}:${nonce}`))
        return { ok: false, reason: 'replay' }
      used.add(`${kid}:${nonce}`)
      rows.set(cmd_id, { status: 'claimed' })
      return { ok: true, receipt: cmd_id }
    },
    markWriteStarted(_handle: unknown, receipt: string) {
      const row = rows.get(receipt)
      if (row?.status !== 'claimed') return false
      row.status = 'write-started'
      return true
    },
    finishCommand(
      _handle: unknown,
      receipt: string,
      status: string,
      reason: string,
    ) {
      rows.set(receipt, { status, reason })
      return true
    },
  }
})
vi.mock('../../packages/connector/src/control/command-journal.ts', () => ({
  claimApiCommand: journal.claimApiCommand,
  markWriteStarted: journal.markWriteStarted,
  finishCommand: journal.finishCommand,
}))
// No file transfer client is loaded; these commands never deliver a job file.
vi.mock('../../packages/connector/src/runtime/file-upload.ts', () => ({
  supportsFileUpload: () => false,
}))

beforeEach(() => {
  journal.rows.clear()
  journal.used.clear()
})

type RunnerConfig = Parameters<typeof createApiCommandRunner>[0]

const farmId = randomUUID()
const agentId = randomUUID()
const appId = randomUUID()
const grantId = randomUUID()
const assignmentId = randomUUID()
const origin = 'http://127.0.0.1:7125'

function moonraker(
  scope: Partial<Record<'farm_id' | 'agent_id' | 'assignment_id', string>> = {},
) {
  return createPrinterBindingRegistry({ allowedOrigins: [origin] }).provision({
    assignment_id: assignmentId,
    farm_id: farmId,
    agent_id: agentId,
    printer_key: 'fixture',
    moonraker_origin: origin,
    ...scope,
  })
}

async function fixture(overrides: Partial<RunnerConfig> = {}) {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const clock = { wall: Date.now() }
  const binding = moonraker()
  const writes: string[] = []
  const reports: ReturnType<typeof decodeApiEnvelopeResultFrame>[] = []
  const config: RunnerConfig = {
    farmId,
    agentId,
    journal: {} as RunnerConfig['journal'],
    keys: { issuer: () => keys.publicKey },
    grants: {
      lookup: () => ({
        grant_id: grantId,
        app_id: appId,
        farm_id: farmId,
        revoked: false,
        scopes: ['control:basic', 'jobs:write', 'jobs:start'],
      }),
      freshness: { freshAt: () => true },
    },
    printer: () => binding,
    observe: () => ({ ready: true, printState: 'idle' }),
    clock: { wallNow: () => clock.wall, monotonicNow: () => 1000 },
    driver: {
      controls: () => ['pause', 'start_print'],
      async execute(action, _args, request) {
        if (!request.beforeSend()) return { acknowledged: false }
        writes.push(action)
        return { acknowledged: true }
      },
    },
    report: (wire) => reports.push(decodeApiEnvelopeResultFrame(wire)),
    ...overrides,
  }
  async function wire(
    action: NonNullable<ApiEnvelopeV1['action']>,
    extra: Partial<ApiEnvelopeV1> = {},
  ) {
    return encodeApiEnvelopeFrame({
      v: 1,
      t: 'api-envelope.command',
      envelope: await signApiEnvelope(
        {
          v: 1,
          purpose: 'api-envelope',
          issuer: API_ENVELOPE_ISSUER,
          kid: 'fixture',
          app_id: appId,
          grant_id: grantId,
          farm_id: farmId,
          agent_id: agentId,
          assignment_id: assignmentId,
          resource_id: randomUUID(),
          cmd_id: randomUUID(),
          nonce: newApiEnvelopeNonce(),
          issued_at: clock.wall,
          expires_at: clock.wall + 30_000,
          kind: 'action',
          action,
          ...extra,
        },
        keys.privateKey,
      ),
    })
  }
  return {
    config,
    runner: createApiCommandRunner(config),
    wire,
    clock,
    writes,
    reports,
  }
}

const pause = { action: 'pause', args: {} } as const
const idlePause = { ready: true, printState: 'printing' }

describe('authority that changes between the claim and the write', () => {
  it.each([
    ['issuer key replaced', 'grant-revoked', 'issuer no longer trusted'],
    ['envelope expired', 'expired', 'envelope expired'],
  ] as const)(
    'refuses without writing or retrying (%s)',
    async (change, code, detail) => {
      let replaced: CryptoKey | undefined
      const f = await fixture({ observe: () => idlePause })
      const issuer = f.config.keys.issuer
      f.config.keys.issuer = (name, kid) => replaced ?? issuer(name, kid)
      f.config.driver.prepare = async () => {
        if (change === 'envelope expired') f.clock.wall += 30_000
        else
          replaced = (
            await crypto.subtle.generateKey('Ed25519', false, [
              'sign',
              'verify',
            ])
          ).publicKey
        return { connectionGeneration: 1 }
      }
      const command = await f.wire(pause)

      expect(await f.runner.run(command)).toEqual({
        kind: 'refused',
        code,
        detail,
      })
      expect(f.writes).toEqual([])
      expect([...journal.rows.values()]).toEqual([
        { status: 'not-sent', reason: 'guard-denied' },
      ])
      expect(f.reports).toMatchObject([
        { outcome: 'refused', refusal_code: code },
      ])
    },
  )
})

describe('printer binding identity', () => {
  it.each(['farm_id', 'agent_id', 'assignment_id'] as const)(
    'claims nothing when the local binding has another %s',
    async (field) => {
      const other: PrinterBinding = moonraker({ [field]: randomUUID() })
      const f = await fixture({
        printer: () => other,
        observe: () => idlePause,
      })

      expect(await f.runner.run(await f.wire(pause))).toMatchObject({
        kind: 'refused',
        code: 'not-ready',
      })
      expect(f.writes).toEqual([])
      expect(journal.rows.size).toBe(0)
    },
  )
})

const replay = {
  action: 'start_library_print',
  args: {
    ...acceptedArtifact,
    versionId: randomUUID(),
    sha256: 'a'.repeat(64),
  },
} as const

type Dispatch = NonNullable<
  ReturnType<NonNullable<RunnerConfig['resinCapabilities']>>
>[number]['dispatch']

async function resinFixture(input: {
  dispatch: Dispatch
  binding?: PrinterBinding
  onDownload?: () => void
}) {
  let offered = true
  const capability = {
    assignmentId,
    profile: acceptedArtifact.profile,
    extensions: ['.pm7m' as const],
    validate: async () => ({ ok: true }) as const,
    dispatch: input.dispatch,
  }
  const f = await fixture({
    ...(input.binding ? { printer: () => input.binding } : {}),
    resinCapabilities: () => (offered ? [capability] : []),
    libraryPrint: {
      async start() {
        throw new Error('A replay never uses the filament starter')
      },
      async withVerifiedArtifact(_sha256, _signal, use) {
        input.onDownload?.()
        await use('/fixture/artifact')
        return { ok: true }
      },
    },
  })
  const command = () =>
    f.wire(replay, {
      scope: 'jobs:write',
      grant_epoch: f.clock.wall,
      grant_proof: { v: 1, scopes: ['jobs:write', 'jobs:start'] },
    })
  return {
    ...f,
    command,
    withdraw: () => {
      offered = false
    },
  }
}

describe('SDCP resin replay on a plate held for collection', () => {
  it.each(['before the command', 'during the download'])(
    'names the hold when it appears %s',
    async (when) => {
      let awaiting: readonly string[] = []
      const finishRun = () => {
        awaiting = ['1']
      }
      if (when === 'before the command') finishRun()
      const started = vi.fn()
      const binding = provisionSdcpPrinter(
        {
          assignment_id: assignmentId,
          farm_id: farmId,
          agent_id: agentId,
          printer_key: 'resin',
        },
        {
          printerKey: 'resin',
          host: '192.168.1.20',
          mainboardId: 'AABBCCDDEEFF0011',
          model: 'Saturn 4 Ultra',
        },
      )
      const f = await resinFixture({
        binding,
        onDownload: () => {
          if (when === 'during the download') finishRun()
        },
        async dispatch({ startVerifiedSdcp }) {
          return startVerifiedSdcp!()
        },
      })
      f.config.driver = withCollectionHold(
        {
          controls: () => ['start_print' as const],
          async pauseOnce() {
            return { acknowledged: false }
          },
          async waitForPaused() {
            return null
          },
          async execute(_action, _args, request) {
            if (request.beforeSend()) started()
            return { acknowledged: true }
          },
        },
        {
          printerKey: () => 'resin',
          journal: {
            read: () => ({
              attempts: awaiting.map((id) => ({
                id,
                status: 'awaiting-collection' as const,
              })),
            }),
            awaiting: () => awaiting,
          } as unknown as Parameters<typeof withCollectionHold>[1]['journal'],
        },
      )

      expect(
        await createApiCommandRunner(f.config).run(await f.command()),
      ).toEqual({
        kind: 'refused',
        code: 'wrong-state',
        detail: 'awaiting-collection',
      })
      expect(started).not.toHaveBeenCalled()
    },
  )
})

describe('resin dispatch that calls the write guard twice', () => {
  it.each(['still offered', 'withdrawn'])(
    'stays uncertain when the capability is %s on the second call',
    async (capability) => {
      const guard: boolean[] = []
      const f: Awaited<ReturnType<typeof resinFixture>> = await resinFixture({
        async dispatch({ beforeSend }) {
          guard.push(beforeSend())
          if (capability === 'withdrawn') f.withdraw()
          guard.push(beforeSend())
          return true
        },
      })
      const command = await f.command()

      expect(await f.runner.run(command)).toEqual({ kind: 'outcome-unknown' })
      expect(guard).toEqual([true, false])
      expect([...journal.rows.values()]).toEqual([
        { status: 'outcome-unknown', reason: 'rpc-unknown' },
      ])
      expect(f.reports).toEqual([])
      expect(await f.runner.run(command)).toEqual({
        kind: 'dropped',
        reason: 'replay',
      })
      expect(guard).toHaveLength(2)
    },
  )
})
