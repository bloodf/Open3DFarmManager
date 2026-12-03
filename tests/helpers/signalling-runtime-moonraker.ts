import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { parseBoundedJson } from '../../packages/farm-protocol/src/json.ts'
import { API_ENVELOPE_ISSUER } from '../../packages/farm-protocol/src/api-envelope.ts'
import { loadOrCreateIdentity } from '../../packages/connector/src/identity/store.ts'
import type { PairingPollResponse } from '../../packages/farm-protocol/src/pairing.ts'
import {
  startMoonrakerMock,
  type MoonrakerMockInstance,
} from '../../packages/sim-tools/src/mocks/index.ts'
import {
  cameraFixtureFromEnv,
  cameraRuntimeSection,
} from './signalling-snapshot-camera-fixture.ts'
import { readPackagedConnectorManifest } from './packaged-connector-bounds.ts'

export { startMoonrakerMock }

/**
 * Fixed diagnostic reasons of the maintained Connector paths. Evidence reports
 * every other value as `other`; free text is never retained.
 */
export const RUNTIME_DIAGNOSTIC_REASONS: ReadonlySet<string> = new Set([
  // Relay admission and dispatch.
  'aborted',
  'applied',
  'busy',
  'closed',
  'deadline',
  'driver-contract',
  'error',
  'expired',
  'expired-or-inactive',
  'guard-denied',
  'invalid-admission',
  'invalid-authority',
  'invalid-command',
  'invalid-proof',
  'replay',
  'revoked',
  'rpc-unknown',
  'scope',
  'scope-mismatch',
  'signature',
  'signature-rejected',
  'state',
  'state-unconfirmed',
  'storage',
  'unknown-peer',
  'unsupported-action',
  'untrusted-issuer',
  // Inbox and signalling termination.
  'admission-callback',
  'context-expired',
  'disposed',
  'invalid-data-send',
  'invalid-phase-send',
  'invalid-server-frame',
  'late-peer',
  'lease-expired',
  'open-failed',
  'proofs-ready-callback',
  'receive-capacity',
  'runtime-stopped',
  'runtime-terminal',
  'send-failed',
  'socket-closed',
  'socket-error',
  'socket-start',
  'socket-write',
  'unclassified',
  'unexpected-admission',
  // Direct session and peer termination.
  'admission-rejected',
  'admission-replacement',
  'answer-failed',
  'answer-state',
  'api-job-report-write',
  'application-before-proof',
  'application-closed',
  'application-error',
  'application-frame',
  'auth-deadline',
  'auth-failed',
  'binding-expired',
  'binding-or-certificate',
  'binding-rejected',
  'capacity',
  'certificate-or-binding',
  'channel-closed',
  'channel-error',
  'construction-failed',
  'data-callback',
  'description-changed',
  'description-replacement',
  'duplicate-activation',
  'duplicate-or-expired-proof',
  'effective-description-changed',
  'identity-or-binding',
  'invalid-frame',
  'invalid-send',
  'local-proof',
  'offer-failed',
  'proof-closed',
  'proof-error',
  'proof-inbox',
  'prototype-lifetime',
  'remote-proof',
  'runtime-setup-failed',
  'send-state',
  'session-readonly',
  'session-unavailable',
  'source-expired',
  'source-invalid',
  'source-reentrancy',
  'source-unavailable',
  'status-backpressure',
  'status-buffer-invalid',
  'status-channel-closed',
  'status-frame',
  'subscription-failed',
  'transport-closed',
  'transport-disconnected',
  'transport-failed',
  'unexpected-channel',
  'unexpected-media',
  // Pause failure, stale authority and collection.
  'clock',
  'connecting',
  'credential',
  'invalid-response',
  'journal',
  'not-ready',
  'offline',
  'runtime',
  'stale',
  'unsupported-protocol',
])
/** Milestones kept as first events. Delivery and queue noise is not listed. */
const MILESTONE_KINDS: ReadonlySet<string> = new Set([
  'credential-expired',
  'file-list-failed',
  'pause-admitted',
  'pause-audit-failed',
  'pause-authority-confirm-refused',
  'pause-authority-stale',
  'pause-close-stalled',
  'pause-denied',
  'pause-failed',
  'pause-listening',
  'pause-outcome',
  'pause-terminal',
  'readonly-admitted',
  'readonly-listening',
  'readonly-terminal',
])
const COMMAND_OUTCOMES: ReadonlySet<string> = new Set([
  'applied',
  'not-sent',
  'outcome-unknown',
  'rejected',
])
const MAX_EVIDENCE_WINDOWS = 16
const MAX_WINDOW_EVENTS = 32

const fixed = (values: ReadonlySet<string>, value: string) =>
  values.has(value) ? value : 'other'

type FirstEvent = Readonly<{
  sequence: number
  /** `performance.now()` of this process when the diagnostic line was read. */
  atMs: number
  kind: string
  reason?: string
  outcome?: string
  /** Control inbox ordinal at that time (`pause-listening` count). */
  inbox: number
}>
type EvidenceWindow = {
  id: number
  openedAtMs: number
  dropped: number
  seen: Set<string>
  events: FirstEvent[]
}

/**
 * Bounded evidence of one fixture. Each window keeps the first occurrence of
 * every (kind, reason, outcome), so later delivery traffic cannot evict it.
 * The startup window is never dropped.
 */
function createControlEvidence() {
  const readonly = {
    listening: 0,
    admitted: 0,
    terminals: 0,
    terminalReason: null as string | null,
  }
  const control = {
    listening: 0,
    admitted: 0,
    denied: 0,
    outcomes: 0,
    terminals: 0,
    terminalReason: null as string | null,
  }
  let sequence = 0,
    windowId = 0,
    droppedWindows = 0
  const windows: EvidenceWindow[] = []
  function open() {
    windows.push({
      id: windowId,
      openedAtMs: Math.round(performance.now()),
      dropped: 0,
      seen: new Set(),
      events: [],
    })
    if (windows.length > MAX_EVIDENCE_WINDOWS) {
      windows.splice(1, 1)
      droppedWindows++
    }
    return windowId++
  }
  open()
  return {
    open,
    record(input: {
      kind: string
      reason?: string | undefined
      outcome?: unknown
    }) {
      const { kind } = input
      if (!MILESTONE_KINDS.has(kind)) return
      const reason =
        input.reason === undefined
          ? undefined
          : fixed(RUNTIME_DIAGNOSTIC_REASONS, input.reason)
      const outcome =
        typeof input.outcome === 'string'
          ? fixed(COMMAND_OUTCOMES, input.outcome)
          : undefined
      if (kind === 'readonly-listening') readonly.listening++
      if (kind === 'readonly-admitted') readonly.admitted++
      if (kind === 'readonly-terminal') {
        readonly.terminals++
        readonly.terminalReason = reason ?? 'unclassified'
      }
      if (kind === 'pause-listening') control.listening++
      if (kind === 'pause-admitted') control.admitted++
      if (kind === 'pause-denied') control.denied++
      if (kind === 'pause-outcome') control.outcomes++
      if (kind === 'pause-terminal') {
        control.terminals++
        control.terminalReason = reason ?? 'unclassified'
      }
      const current = windows[windows.length - 1]!
      const key = [kind, reason, outcome].join(':')
      sequence++
      if (current.seen.has(key)) return
      if (current.events.length >= MAX_WINDOW_EVENTS) {
        current.dropped++
        return
      }
      current.seen.add(key)
      current.events.push({
        sequence,
        atMs: Math.round(performance.now()),
        kind,
        ...(reason === undefined ? {} : { reason }),
        ...(outcome === undefined ? {} : { outcome }),
        inbox: control.listening,
      })
    },
    snapshot() {
      return {
        readonly: { ...readonly },
        control: { ...control },
        droppedWindows,
        windows: windows.map((entry) => ({
          id: entry.id,
          openedAtMs: entry.openedAtMs,
          dropped: entry.dropped,
          events: [...entry.events],
        })),
      }
    },
  }
}

// Kept outside `observe()`: its shape is the strict child IPC contract.
const controlEvidence = new Map<
  string,
  ReturnType<typeof createControlEvidence>
>()

/** Evidence of a live fixture, addressed by its observed `directory`. */
export function readRuntimeControlEvidence(directory: string) {
  return controlEvidence.get(directory)?.snapshot() ?? null
}

/** Starts a new first-event window; returns its id. */
export function openRuntimeEvidenceWindow(directory: string) {
  return controlEvidence.get(directory)?.open() ?? null
}

/** Explicit finite loopback fixture. Importing does not allocate resources. */
export async function createRuntimeMoonrakerFixture() {
  if (
    process.env.SIGNALLING_HTTPS_RTC_RUNTIME !== 'yes' ||
    process.env.WS_NO_BUFFER_UTIL !== '1' ||
    process.env.WS_NO_UTF_8_VALIDATE !== '1'
  )
    throw Error('Explicit runtime fixture required')
  const directory = await mkdtemp(join(tmpdir(), 'open3dfarm-rtc-runtime-'))
  const data = join(directory, 'data')
  const identity = loadOrCreateIdentity(data)
  const controller = new AbortController()
  let running: Promise<void> | undefined,
    failure = false,
    settled = false
  let simRequests = 0,
    queued = 0
  let mockInstance: MoonrakerMockInstance | undefined
  // Farm-page pause row: pause control is configured and a second socket allowed.
  const farmPause = process.env.SIGNALLING_HTTPS_FARM_PAUSE === 'yes'
  const pauseKey = process.env.SIGNALLING_HTTPS_PAUSE_PUBLIC_KEY
  const apiEnvelopeKey = process.env.SIGNALLING_HTTPS_API_ENVELOPE_PUBLIC_KEY
  const apiEnvelopeKid = process.env.SIGNALLING_HTTPS_API_ENVELOPE_KID
  if (farmPause && !pauseKey) throw Error('Farm pause issuer key required')
  if (Boolean(apiEnvelopeKey) !== Boolean(apiEnvelopeKid))
    throw Error('API envelope issuer key and id must be configured together')
  if (apiEnvelopeKey && !farmPause)
    throw Error('API envelope verification requires signed Connector control')
  const apiEnvelopeIssuers =
    apiEnvelopeKey && apiEnvelopeKid
      ? [
          {
            issuer: API_ENVELOPE_ISSUER,
            kid: apiEnvelopeKid,
            publicKeySpki: apiEnvelopeKey,
          },
        ]
      : []
  if (apiEnvelopeKey)
    await writeFile(join(data, 'trusted-keys.epoch'), randomUUID(), {
      mode: 0o600,
      flag: 'wx',
    })
  // The Connector's pause inbox is admitted and waiting for a browser.
  let pauseInboxReady = false
  // How many times that inbox started listening (one per control session).
  let pauseInboxes = 0
  // Telemetry delivery attempts reported by the Connector.
  let telemetryDelivered = 0,
    telemetryRetained = 0
  let closeServer: (() => Promise<void>) | undefined
  let port = 0
  let listening = 0,
    admitted = 0,
    terminalReason: string | null = null
  let broadcast = () => {}
  let disposal: Promise<void> | undefined
  let stopPackaged: (() => Promise<void>) | undefined
  let packagedPid = 0,
    packagedSha256: string | null = null
  let packagedManifestSha256: string | null = null,
    packagedFiles = 0
  // Bounded tail of Connector diagnostic kinds, for failure reports.
  let recent: readonly string[] = []
  const evidence = createControlEvidence()
  controlEvidence.set(directory, evidence)
  function diagnostic(value: unknown) {
    const parsed = z
      .object({
        kind: z.string().max(64),
        reason: z.string().max(80).optional(),
        status: z.string().max(32).optional(),
        count: z.number().optional(),
        // Evidence only; any other shape is ignored there.
        outcome: z.unknown().optional(),
      })
      .parse(value)
    evidence.record(parsed)
    if (parsed.kind === 'delivery') {
      if (parsed.status === 'delivered') telemetryDelivered += parsed.count ?? 0
      else telemetryRetained++
    }
    if (parsed.kind !== 'queued')
      recent = [
        ...recent,
        parsed.reason ? `${parsed.kind}:${parsed.reason}` : parsed.kind,
      ].slice(-24)
    if (parsed.kind === 'queued') queued++
    if (parsed.kind === 'readonly-admitted') admitted++
    if (parsed.kind === 'readonly-listening') listening++
    if (parsed.kind === 'pause-listening') {
      pauseInboxReady = true
      pauseInboxes++
    }
    if (parsed.kind === 'pause-terminal') pauseInboxReady = false
    if (parsed.kind === 'readonly-terminal')
      terminalReason = parsed.reason ?? 'unclassified'
  }
  return {
    identity,
    /** Identity directory, for a configuration-mode run of the same agent. */
    dataDirectory: data,
    async start(input: {
      origin: string
      audience: string
      claim: Extract<PairingPollResponse, { status: 'approved' }>
      assignmentRefs: readonly {
        assignmentId: string
        agentId: string
        printerKey: string
      }[]
      /** Test-only Connector entry replacing the packaged `cli.js`. */
      entry?: string
      /** Locally declared Moonraker model for the journey printer. */
      model?: string
      camera?: Record<string, unknown>
      /**
       * Journey harness only: another vendor's collection and assignment
       * replace the Moonraker ones (the packaged Connector is unchanged).
       */
      runtime?: {
        version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
        collection: Record<string, unknown>
        assignment?: Record<string, unknown>
        assignments?: readonly Record<string, unknown>[]
        /** Pause between telemetry drains of an empty queue (100..5000). */
        telemetryIdleMs?: number
        /** Opt-in camera section of the runtime file (vendor MJPEG sources). */
        camera?: (assignmentId: string) => Record<string, unknown>
      }
    }) {
      if (
        running ||
        disposal ||
        input.assignmentRefs.length < 1 ||
        (input.assignmentRefs.length !== 1 && !input.runtime?.assignments)
      )
        throw Error('Runtime fixture scope')
      const ref = input.assignmentRefs[0]!
      if (
        input.assignmentRefs.some(
          (item) => item.agentId !== input.claim.agent_id,
        )
      )
        throw Error('Runtime fixture agent')
      // Opt-in simulator sources (rtc-farm-acceptance-sim-scenarios.ts).
      const sim = input.runtime?.assignments
        ? undefined
        : await (
            await import('./rtc-farm-acceptance-sim-scenarios.ts')
          ).readSimulatorSources(process.env)
      const moonraker =
        input.runtime?.assignments || sim
          ? undefined
          : await startMoonrakerMock({
              initial: {
                state: 'printing',
                progress: 0.25,
                extruder: 210,
                bed: 60,
              },
              objects: [
                'webhooks',
                'print_stats',
                'virtual_sdcard',
                'extruder',
                'heater_bed',
              ],
              maxWsConnections: farmPause ? 2 : 1,
              maxRpcRequests: 64,
              onClientError: () => {
                failure = true
              },
            })
      if (moonraker) {
        mockInstance = moonraker
        port = moonraker.ports.http
        closeServer = () => moonraker.close()
        broadcast = () => {
          // Bounded synthetic sequence: initial, after first advance, after recovery.
          const next = ({ 0.25: 0.75, 0.75: 0.9 } as Record<number, number>)[
            moonraker.control.model().progress
          ]
          if (next === undefined) throw Error('Fixture transitions exhausted')
          moonraker.control.update({ progress: next })
        }
      }
      // The ready check above is the simulator's first request; the runtime
      // readiness wait expects requests > 0, which the synthetic server would
      // otherwise provide.
      if (sim) {
        simRequests++
        port = Number(new URL(sim.moonraker).port)
      }
      const moon = sim?.moonraker ?? moonraker?.origin ?? ''
      const camera = cameraFixtureFromEnv()
      const configPath = join(directory, 'runtime.json'),
        credentialPath = join(directory, 'credential.json')
      await writeFile(
        configPath,
        JSON.stringify({
          version: input.runtime?.version ?? 1,
          collection: input.runtime?.collection ?? {
            version: 1,
            allowedOrigins: [moon],
            printers: [
              {
                printerKey: ref.printerKey,
                origin: moon,
                ...(input.model ? { model: input.model } : {}),
              },
            ],
            limits: { staleAfterMs: 5000 },
            ...(sim && {
              spoolman: {
                origin: sim.spoolman,
                farmId: input.claim.farm_id,
                serviceId: randomUUID(),
              },
            }),
          },
          assignments: input.runtime?.assignments
            ? [...input.runtime.assignments]
            : [
                input.runtime?.assignment ?? {
                  assignment_id: ref.assignmentId,
                  agent_id: ref.agentId,
                  farm_id: input.claim.farm_id,
                  printer_key: ref.printerKey,
                  moonraker_origin: moon,
                },
              ],
          ...(camera
            ? { camera: cameraRuntimeSection(camera, ref.assignmentId) }
            : {}),
          ...(input.runtime?.camera
            ? { camera: input.runtime.camera(ref.assignmentId) }
            : {}),
          ...(input.camera ? { camera: input.camera } : {}),
          telemetry: {
            endpoint: input.origin + '/api/connector/telemetry',
            audience: input.audience,
            retryMinMs: 1000,
            retryMaxMs: 1000,
            ...(input.runtime?.telemetryIdleMs === undefined
              ? {}
              : { idleMs: input.runtime.telemetryIdleMs }),
          },
          signalling: {
            endpoint:
              input.origin.replace('https:', 'wss:') +
              '/api/signalling/connector',
            origin: input.origin,
            audience: input.audience,
            retryMinMs: 1000,
            retryMaxMs: 1000,
          },
          ...(farmPause
            ? {
                pause: {
                  version: 1,
                  issuers: [
                    {
                      issuer: input.origin,
                      kid: 'pause-fixture',
                      publicKeySpki: pauseKey,
                    },
                    ...apiEnvelopeIssuers,
                  ],
                  signalling: {
                    endpoint:
                      input.origin.replace('https:', 'wss:') +
                      '/api/signalling/pause-connector',
                    origin: input.origin,
                    audience: 'open3dfarmmanager:pause',
                    credentialAudience: input.audience,
                  },
                  control: {
                    assignmentId: ref.assignmentId,
                    // The admin's per-printer console switch (off unless named).
                    ...(process.env.SIGNALLING_HTTPS_CONSOLE === 'yes'
                      ? { consoleAssignmentIds: [ref.assignmentId] }
                      : {}),
                  },
                },
              }
            : {}),
        }),
        { mode: 0o600, flag: 'wx' },
      )
      await writeFile(
        credentialPath,
        JSON.stringify({
          version: 1,
          expected_fingerprint: identity.fingerprint,
          approval: input.claim,
        }),
        { mode: 0o600, flag: 'wx' },
      )
      if (process.env.SIGNALLING_HTTPS_RTC_PACKAGED === 'yes') {
        const entry = new URL(
          '../../packages/connector/dist/cli.js',
          import.meta.url,
        )
        const manifest = await readPackagedConnectorManifest(
          fileURLToPath(new URL('.', entry)),
        )
        const cli = manifest.find((file) => file.name === 'cli.js')
        if (!cli) throw Error('Packaged Connector entry missing')
        packagedFiles = manifest.length
        packagedManifestSha256 = createHash('sha256')
          .update(JSON.stringify(manifest))
          .digest('hex')
        packagedSha256 = cli.sha256
        const child = spawn(
          process.execPath,
          [
            // A journey may replace the CLI with its own test composition.
            input.entry ??
              process.env.SIGNALLING_HTTPS_CONNECTOR_ENTRY ??
              entry.pathname,
            'run',
            '--config',
            configPath,
            '--credential-file',
            credentialPath,
            '--data-dir',
            data,
          ],
          {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              ...process.env,
              NODE_OPTIONS: process.env.OPENFARM_NETWORK_GUARD_PRELOAD ?? '',
            },
          },
        )
        packagedPid = child.pid ?? 0
        let bytes = 0,
          errors = 0,
          buffer = ''
        let stderrTail = ''
        const closed = new Promise<void>((resolve) => {
          child.once('error', () => {
            failure = true
          })
          child.once('close', (code, signal) => {
            if (code !== 0 || signal !== null || buffer.length) failure = true
            // Why the packaged Connector did not stop cleanly.
            if (code !== 0 || signal !== null || buffer.length)
              console.error(
                'Packaged Connector exit',
                JSON.stringify({ code, signal, pending: buffer.length }),
                stderrTail,
              )
            console.error('Packaged Connector stderr bytes', errors, bytes)
            settled = true
            resolve()
          })
        })
        child.stdout.on('data', (chunk: Buffer) => {
          try {
            bytes += chunk.length
            if (
              bytes > 262144 ||
              Buffer.byteLength(buffer) + chunk.length > 16384
            )
              throw Error('Packaged output bound')
            buffer += new TextDecoder('utf-8', { fatal: true }).decode(chunk)
            let end: number
            while ((end = buffer.indexOf('\n')) >= 0) {
              diagnostic(
                parseBoundedJson(buffer.slice(0, end), {
                  maxBytes: 16384,
                  maxDepth: 4,
                  maxValues: 64,
                  maxStringChars: 256,
                }),
              )
              buffer = buffer.slice(end + 1)
            }
          } catch {
            failure = true
            child.kill('SIGTERM')
          }
        })
        child.stderr.on('data', (chunk: Buffer) => {
          errors += chunk.length
          stderrTail = (stderrTail + chunk.toString()).slice(-1500)
          if (errors > 16384) {
            failure = true
            child.kill('SIGTERM')
          }
        })
        stopPackaged = async () => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill('SIGTERM')
          // A busy host needs longer than the strict bound below to wind down;
          // wait for it here so only a Connector that never stops fails.
          await Promise.race([
            closed,
            new Promise<void>((resolve) => setTimeout(resolve, 14_000).unref()),
          ])
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              closed,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(Error('Packaged shutdown timeout')),
                  6000,
                )
              }),
            ])
          } catch (error) {
            failure = true
            child.kill('SIGKILL')
            await closed
            throw error
          } finally {
            clearTimeout(timer)
          }
        }
        running = closed
        return
      }
      const { runConnectorAgent } =
        await import('../../packages/connector/src/runtime/agent.ts')
      running = runConnectorAgent({
        configPath,
        credentialPath,
        dataDirectory: data,
        signal: controller.signal,
        onDiagnostic: diagnostic,
      })
        .catch(() => {
          failure = true
        })
        .finally(() => {
          settled = true
        })
    },
    advance() {
      broadcast()
    },
    observe() {
      return {
        kind: 'runtime-observation' as const,
        requests: (mockInstance?.calls.all.length ?? 0) + simRequests,
        queued,
        failure,
        settled,
        directory,
        port,
        admitted,
        listening,
        terminalReason,
        packagedPid,
        packagedSha256,
        packagedManifestSha256,
        packagedFiles,
        pauses: mockInstance?.calls()['printer.print.pause'] ?? 0,
        pauseInboxReady,
        pauseInboxes,
        telemetryDelivered,
        telemetryRetained,
        recent,
      }
    },
    close() {
      disposal ??= (async () => {
        controlEvidence.delete(directory)
        controller.abort()
        const errors: unknown[] = []
        try {
          await stopPackaged?.()
        } catch (error) {
          errors.push(error)
        }
        try {
          await running
        } catch (error) {
          errors.push(error)
        }
        try {
          await closeServer?.()
        } catch (error) {
          errors.push(error)
        }
        if (errors.length || failure)
          throw Error('Runtime fixture cleanup/failure')
        await rm(directory, { recursive: true })
      })()
      return disposal
    },
  }
}
