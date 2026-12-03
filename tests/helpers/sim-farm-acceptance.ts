import { isDockerSim } from '../../packages/sim-tools/src/mocks/env.ts'
import type { mockSimulatorStack } from './sim-acceptance-mocks.ts'
// Two-printer / four-tool / Spoolman simulator acceptance (issue #2) against
// the real Klipper/Moonraker and Spoolman simulators, the built farm server,
// real enrollment and the real Connector CLI. Read-only: no printer command is
// sent. The caller owns the PostgreSQL container, work directory and ports.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Effect } from 'effect'
import type { Sql } from 'postgres'
import { loadOrCreateIdentity } from '../../packages/connector/src/identity/store.ts'
import { discoverMoonraker } from '../../packages/connector/src/moonraker/discovery.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import { probePrinter } from '../../packages/sim-tools/src/probe.ts'
import { seedSpoolman } from '../../packages/sim-tools/src/spoolman.ts'
import { verifyCamera } from '../../packages/sim-tools/src/verify.ts'
import { ENROLLMENT, enrollConnector } from './connector-enrollment.ts'
import {
  startConnector,
  startFarmApp,
  startFaultProxy,
  until,
} from './connector-outage-fixtures.ts'

const exec = promisify(execFile)
const repo = (path: string) =>
  fileURLToPath(new URL('../../' + path, import.meta.url))

export type SimPorts = {
  db: number
  app: number
  proxy: number
  sv06: number
  u1: number
  spoolman: number
  camera: number
  sv06Cam: number
  u1Cam: number
}
export type LiveApp = {
  appOrigin: string
  connectorRunning: () => boolean
}
type LiveHook = (live: LiveApp) => Promise<void>
async function notifyLive(
  hook: LiveHook | undefined,
  live: LiveApp,
): Promise<void> {
  await hook?.(live)
}
export const simPorts = (base: number): SimPorts => ({
  db: base,
  app: base + 1,
  proxy: base + 2,
  sv06: base + 3,
  u1: base + 4,
  spoolman: base + 5,
  camera: base + 6,
  sv06Cam: base + 7,
  u1Cam: base + 8,
})
const PRINTERS = ['sv06', 'u1'] as const
const LIMITS = {
  maxMessageBytes: 256 * 1024,
  connectTimeoutMs: 3000,
  requestTimeoutMs: 3000,
  staleAfterMs: 300000,
  reconnectMinMs: 500,
  reconnectMaxMs: 5000,
}

/** Simulators from infra/sim with published ports remapped by an override. */
export function simulatorStack(input: {
  project: string
  ports: SimPorts
  workDir: string
  ledger: (value: object) => void
}) {
  assert.ok(
    isDockerSim(),
    'This container fixture requires OPENFARM_SIM=docker',
  )
  const { ports } = input
  const override = join(input.workDir, 'ports.override.yml')
  const publish = (pairs: [number, number][]) =>
    `ports: !override [${pairs.map(([h, c]) => `'127.0.0.1:${h}:${c}'`).join(', ')}]`
  writeFileSync(
    override,
    [
      'services:',
      `  sv06: { ${publish([
        [ports.sv06, 7125],
        [ports.sv06Cam, 8080],
      ])} }`,
      `  u1: { ${publish([
        [ports.u1, 7125],
        [ports.u1Cam, 8080],
      ])} }`,
      `  spoolman: { ${publish([[ports.spoolman, 8000]])} }`,
      `  camera: { ${publish([[ports.camera, 8112]])} }`,
      '',
    ].join('\n'),
  )
  const compose = (...args: string[]) =>
    exec(
      'docker',
      [
        ...['compose', '-p', input.project],
        ...['-f', repo('infra/sim/docker-compose.yml'), '-f', override],
        ...[
          '--profile',
          'klipper',
          '--profile',
          'spoolman',
          '--profile',
          'cams',
        ],
        ...args,
      ],
      { timeout: 900000, maxBuffer: 4 * 1024 * 1024 },
    )
  return {
    origin: (port: number) => `http://127.0.0.1:${port}`,
    async up() {
      input.ledger({ resource: 'compose-project', project: input.project })
      await compose('up', '-d', '--build')
    },
    async down() {
      await compose('down', '--volumes', '--remove-orphans', '--rmi', 'local')
      input.ledger({ removed: 'compose-project', project: input.project })
    },
    logs: async () =>
      (await compose('logs', '--no-color', '--tail', '200')).stdout,
  }
}

// Failure-only evidence for the per-printer count assertion. Only allowlisted
// labels, numbers and booleans are written; never payloads or identifiers.
const DIAGNOSTIC_ROW_LIMIT = 32
const EVENT_TYPES = [
  'printer-state',
  'printer-transition',
  'heartbeat',
  'discovery',
  'inventory-snapshot',
] as const
const PRINTER_STATES = [
  'idle',
  'printing',
  'paused',
  'error',
  'offline',
  'unknown',
] as const
const allowed = <T extends string>(values: readonly T[], value: unknown) =>
  values.find((entry) => entry === value) ?? null

async function writePrinterCountDiagnostic(
  admin: Sql,
  scope: { farmId: string; agentId: string },
  workDir: string,
): Promise<void> {
  const rows =
    await admin`WITH events AS (
      SELECT event_id, payload,
        COALESCE((payload#>>'{state,observedAt}')::numeric, (payload#>>'{transition,observedAt}')::numeric, (payload#>>'{inventory,observedAt}')::numeric, (payload->>'queuedAt')::numeric) AS event_time
      FROM farm.telemetry_events WHERE agent_id=${scope.agentId}::uuid AND farm_id=${scope.farmId}::uuid
    ), states AS (
      SELECT event_id, payload->'state' AS current_state,
        lag(payload->'state') OVER (PARTITION BY payload#>>'{state,printerKey}' ORDER BY event_time NULLS LAST, event_id) AS previous_state
      FROM events WHERE payload->>'kind' = 'printer-state'
    )
    SELECT count(*) OVER ()::int AS total, e.payload->>'kind' AS kind,
      CASE WHEN COALESCE(e.payload#>>'{state,printerKey}', e.payload#>>'{transition,printerKey}') IN ('sv06', 'u1') THEN COALESCE(e.payload#>>'{state,printerKey}', e.payload#>>'{transition,printerKey}') END AS printer,
      e.payload#>>'{state,state}' AS state, e.payload#>>'{transition,from}' AS from_state, e.payload#>>'{transition,to}' AS to_state,
      COALESCE(e.payload#>'{state,observedAt}', e.payload#>'{transition,observedAt}') AS observed_at,
      (e.payload#>'{state,controls}') IS NOT NULL AS controls_present,
      CASE WHEN jsonb_typeof(e.payload#>'{state,controls}') = 'array' THEN jsonb_array_length(e.payload#>'{state,controls}') END AS controls_count,
      CASE WHEN s.previous_state IS NULL THEN NULL ELSE jsonb_build_object(
        'state', s.current_state->'state' IS DISTINCT FROM s.previous_state->'state',
        'progress', s.current_state->'progress' IS DISTINCT FROM s.previous_state->'progress',
        'fans', s.current_state->'fans' IS DISTINCT FROM s.previous_state->'fans',
        'light', s.current_state->'light' IS DISTINCT FROM s.previous_state->'light',
        'layers', jsonb_build_array(s.current_state->'currentLayer', s.current_state->'totalLayer') IS DISTINCT FROM jsonb_build_array(s.previous_state->'currentLayer', s.previous_state->'totalLayer'),
        'duration', s.current_state->'printDuration' IS DISTINCT FROM s.previous_state->'printDuration',
        'temperatures', jsonb_build_array(s.current_state->'toolTemperatureCelsius', s.current_state->'bedTemperatureCelsius', s.current_state->'toolTargetsCelsius', s.current_state->'chamberTemperatureCelsius', s.current_state->'chamberTargetCelsius') IS DISTINCT FROM jsonb_build_array(s.previous_state->'toolTemperatureCelsius', s.previous_state->'bedTemperatureCelsius', s.previous_state->'toolTargetsCelsius', s.previous_state->'chamberTemperatureCelsius', s.previous_state->'chamberTargetCelsius'),
        'materials', s.current_state->'materials' IS DISTINCT FROM s.previous_state->'materials',
        'lastJob', s.current_state->'lastJob' IS DISTINCT FROM s.previous_state->'lastJob',
        'machine', s.current_state->'machine' IS DISTINCT FROM s.previous_state->'machine',
        'controls', s.current_state->'controls' IS DISTINCT FROM s.previous_state->'controls'
      ) END AS changed_fields
    FROM events e LEFT JOIN states s ON s.event_id = e.event_id
    ORDER BY e.event_time NULLS LAST, e.event_id LIMIT ${DIAGNOSTIC_ROW_LIMIT}`
  const total = Number(rows[0]?.total ?? 0)
  writeFileSync(
    join(workDir, 'printer-count-diagnostic.json'),
    JSON.stringify({
      total,
      returned: rows.length,
      limit: DIAGNOSTIC_ROW_LIMIT,
      truncated: total > rows.length,
      rows: rows.map((row) => ({
        eventType: allowed(EVENT_TYPES, row.kind),
        printerKey: allowed(PRINTERS, row.printer),
        state: allowed(PRINTER_STATES, row.state),
        from: allowed(PRINTER_STATES, row.from_state),
        to: allowed(PRINTER_STATES, row.to_state),
        observedAt:
          typeof row.observed_at === 'number' ? row.observed_at : null,
        controls: {
          present: row.controls_present === true,
          count:
            typeof row.controls_count === 'number' ? row.controls_count : null,
        },
        changedFields: row.changed_fields,
      })),
    }),
    { mode: 0o600, flag: 'wx' },
  )
}

export async function runSimFarmAcceptance(input: {
  admin: Sql
  fixtureDatabaseUrl: string
  ports: SimPorts
  origins?: ReturnType<typeof mockSimulatorStack>['origins']
  workDir: string
  ledger: (value: object) => void
  /** Runs while the built app and the Connector are both up (desktop:check). */
  whileRunning?: LiveHook
}) {
  const { admin, ports, workDir, ledger } = input
  const origin = (port: number) => `http://127.0.0.1:${port}`
  const simOrigin = (name: keyof NonNullable<typeof input.origins>) =>
    input.origins?.[name] ?? origin(ports[name])
  const timings: Record<string, number> = {}
  const t0 = performance.now()
  const mark = (name: string) =>
    (timings[name] = Math.round(performance.now() - t0))

  // 1. Both printers connected and ready within the unchanged 90 s budget.
  for (const printer of PRINTERS)
    await until(
      () =>
        Effect.runPromise(probePrinter(simOrigin(printer))).then(
          () => true,
          () => false,
        ),
      90000,
      `${printer} ready`,
    )
  mark('printersReady')

  // 2. Spoolman seed is repeatable (2 vendors, 4 filaments, 6 spools).
  const spoolmanOrigin = simOrigin('spoolman')
  const seeded = await seedSpoolman(spoolmanOrigin)
  assert.deepEqual(await seedSpoolman(spoolmanOrigin), seeded)

  // 3. Connector discovery (PR #106) against the genuine Moonraker instances.
  const discovered: Record<string, object> = {}
  for (const printer of PRINTERS) {
    const result = await discoverMoonraker({
      origin: simOrigin(printer),
      limits: LIMITS,
      signal: AbortSignal.timeout(20000),
      client: {
        name: 'o3dfm-sim-acceptance',
        version: '0.0.1',
        url: 'https://example.invalid',
      },
    })
    assert.equal(result.server.ready, true, `${printer} discovered ready`)
    assert.deepEqual(
      result.webcams.map((webcam) => webcam.name),
      [`${printer}-test-pattern`],
      `${printer} webcam discovered`,
    )
    discovered[printer] = {
      tools: result.tools.tools.map((tool) => tool.object),
      activeTool: result.tools.activeObject,
      webcams: result.webcams.map((webcam) => webcam.name),
    }
  }
  assert.deepEqual(
    (discovered.u1 as { tools: string[] }).tools,
    ['extruder', 'extruder1', 'extruder2', 'extruder3'],
    'u1 exposes four tools',
  )
  assert.deepEqual((discovered.sv06 as { tools: string[] }).tools, ['extruder'])
  // One JPEG frame from each printer webcam and from the camera service.
  const snapshotBytes = {
    sv06: await verifyCamera(simOrigin('sv06Cam')),
    u1: await verifyCamera(simOrigin('u1Cam')),
    camera: await verifyCamera(simOrigin('camera')),
  }
  mark('discovered')

  // 4. Connector Spoolman provider observes the seeded inventory.
  const farmIdForProvider = randomUUID()
  const providerAbort = new AbortController()
  let observed: number | null = null
  const provider = createSpoolmanProvider({
    config: {
      origin: spoolmanOrigin,
      farmId: farmIdForProvider,
      serviceId: randomUUID(),
      limit: 200,
    },
    signal: providerAbort.signal,
    onSnapshot(snapshot) {
      if (snapshot.kind === 'observed' && snapshot.inventory)
        observed = snapshot.inventory.items.length
    },
  })
  try {
    await until(() => observed !== null, 30000, 'spoolman inventory observed')
  } finally {
    providerAbort.abort()
    await provider.done.catch(() => undefined)
  }
  assert.ok(observed === seeded.spools, 'inventory holds the seeded spools')
  mark('inventoryObserved')

  // 5. Real enrollment, built server and Connector CLI for both printers.
  const prefix = 'simaccept_' + randomUUID().replaceAll('-', '')
  const roles = [
    { name: prefix, group: 'farm_connector_telemetry_writer' },
    { name: prefix + '_pair', group: 'farm_pairing_runtime' },
    { name: prefix + '_owner', group: 'farm_printer_ownership' },
  ]
  const rolePassword = randomUUID().replaceAll('-', '')
  const created: string[] = []
  const pools: Sql[] = []
  const closers: Array<() => Promise<void>> = []
  try {
    for (const role of roles) {
      await admin`CREATE ROLE ${admin(role.name)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE ${admin(role.group)}`
      await admin.unsafe(`ALTER ROLE "${role.name}" PASSWORD '${rolePassword}'`)
      created.push(role.name)
      ledger({ resource: 'database-role', name: role.name })
    }
    const postgresModule = (await import('postgres')).default
    const connect = (username: string) => {
      const sql = postgresModule({
        host: '127.0.0.1',
        port: ports.db,
        database: 'fixture',
        username,
        password: rolePassword,
        ssl: false,
        max: 2,
        connect_timeout: 3,
      })
      pools.push(sql)
      return sql
    }
    const cert = join(workDir, 'tls-cert.pem'),
      tlsKey = join(workDir, 'tls-key.pem')
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec', '-pkeyopt'],
        ...['ec_paramgen_curve:P-256', '-nodes', '-keyout', tlsKey],
        ...['-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'],
        ...['-addext', 'subjectAltName=IP:127.0.0.1'],
      ],
      { stdio: 'ignore', timeout: 10000 },
    )
    const dataDir = join(workDir, 'connector-data')
    const identity = loadOrCreateIdentity(dataDir)
    // Pass-through TLS front only; no fault is injected in this acceptance.
    const proxy = await startFaultProxy({
      port: ports.proxy,
      appPort: ports.app,
      cert: readFileSync(cert),
      key: readFileSync(tlsKey),
    })
    closers.push(() => proxy.close())
    ledger({ resource: 'loopback-proxy', port: ports.proxy })
    const enrolled = await enrollConnector({
      admin,
      pairSql: connect(prefix + '_pair'),
      ownerSql: connect(prefix + '_owner'),
      identity,
      origin: proxy.origin,
      workDir,
      printerKeys: PRINTERS,
    })
    const printerOrigins = PRINTERS.map((printer) => simOrigin(printer))
    const configPath = join(workDir, 'runtime.json'),
      credentialPath = join(workDir, 'credential.json')
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        collection: {
          version: 1,
          allowedOrigins: printerOrigins,
          printers: PRINTERS.map((printerKey, index) => ({
            printerKey,
            origin: printerOrigins[index],
          })),
          limits: { staleAfterMs: 300000, connectTimeoutMs: 3000 },
          spoolman: {
            origin: spoolmanOrigin,
            farmId: enrolled.farmId,
            serviceId: randomUUID(),
          },
        },
        assignments: enrolled.assignments.map((assignment, index) => ({
          assignment_id: assignment.assignmentId,
          farm_id: enrolled.farmId,
          agent_id: enrolled.agentId,
          printer_key: assignment.printerKey,
          moonraker_origin: printerOrigins[index],
        })),
        telemetry: {
          endpoint: proxy.origin + '/api/connector/telemetry',
          audience: ENROLLMENT.audience,
          idleMs: 200,
          timeoutMs: 3000,
          retryMinMs: 500,
          retryMaxMs: 2000,
        },
      }),
      { mode: 0o600, flag: 'wx' },
    )
    writeFileSync(
      credentialPath,
      JSON.stringify({
        version: 1,
        expected_fingerprint: identity.fingerprint,
        approval: enrolled.approval,
      }),
      { mode: 0o600, flag: 'wx' },
    )
    const databaseUrl = (user: string) =>
      `postgres://${encodeURIComponent(user)}:${rolePassword}@127.0.0.1:${ports.db}/fixture`
    const app = startFarmApp({
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        NODE_ENV: 'production',
        NITRO_HOST: '127.0.0.1',
        NITRO_PORT: String(ports.app),
        NUXT_DATABASE_ENABLED: 'true',
        NUXT_DATABASE_DATABASE_URL: input.fixtureDatabaseUrl,
        NUXT_DATABASE_MIGRATIONS: 'verify',
        NUXT_DATABASE_MIGRATIONS_DIR: repo('infra/db/migrations/'),
        NUXT_CONNECTOR_TELEMETRY_ENABLED: 'true',
        NUXT_CONNECTOR_TELEMETRY_DATABASE_URL: databaseUrl(prefix),
        NUXT_CONNECTOR_TELEMETRY_ORIGIN: proxy.origin,
        NUXT_CONNECTOR_TELEMETRY_ISSUER: ENROLLMENT.issuer,
        NUXT_CONNECTOR_TELEMETRY_AUDIENCE: ENROLLMENT.audience,
        NUXT_CONNECTOR_TELEMETRY_PUBLIC_KEY_REGISTRY_PATH: enrolled.keyFile,
        NUXT_CONNECTOR_TELEMETRY_TOKEN_TTL_SECONDS: String(
          ENROLLMENT.ttlSeconds,
        ),
        NUXT_CONNECTOR_TELEMETRY_PROOF_TTL_MS: '30000',
        NUXT_CONNECTOR_TELEMETRY_BODY_TIMEOUT_MS: '5000',
      },
      logPath: join(workDir, 'app.log'),
      onPid: (pid) => ledger({ resource: 'app-process', pid }),
    })
    closers.push(() => app.stop())
    await until(
      async () => {
        if (!app.running) throw new Error('Farm app exited at startup')
        return fetch(`http://127.0.0.1:${ports.app}/readyz`, {
          signal: AbortSignal.timeout(1000),
        }).then(
          (response) => response.status === 200,
          () => false,
        )
      },
      30000,
      'farm app ready',
    )
    mark('appReady')
    const connector = startConnector({
      args: [
        ...['--config', configPath, '--credential-file', credentialPath],
        ...['--data-dir', dataDir],
      ],
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        NODE_EXTRA_CA_CERTS: cert,
      },
      logPath: join(workDir, 'connector.log'),
      onPid: (pid) => ledger({ resource: 'connector-process', pid }),
    })
    closers.push(() => connector.stop())
    // 6. Telemetry from both genuine printers is ingested into PostgreSQL.
    const perPrinter = async () =>
      (await admin`SELECT COALESCE(payload#>>'{state,printerKey}', payload#>>'{transition,printerKey}') AS printer, count(*)::int AS n FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid AND farm_id=${enrolled.farmId}::uuid GROUP BY 1`) as unknown as {
        printer: string | null
        n: number
      }[]
    await until(
      async () => {
        if (!connector.running) throw new Error('Connector exited')
        const rows = await perPrinter()
        return PRINTERS.every((printer) =>
          rows.some((row) => row.printer === printer && row.n >= 1),
        )
      },
      60000,
      'telemetry rows for both printers',
    )
    mark('telemetryIngested')
    await notifyLive(input.whileRunning, {
      appOrigin: origin(ports.app),
      connectorRunning: (): boolean => connector.running,
    })
    // Exactly-once: let the drain settle, stop the Connector, then compare what
    // the collector queued, what the agent delivered and what was stored.
    const delivered = () =>
      connector.diagnostics
        .filter((d) => d.kind === 'delivery' && d.status === 'delivered')
        .reduce((sum, d) => sum + Number(d.count), 0)
    const stored = async () =>
      (
        await admin`SELECT count(*)::int AS n FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid`
      )[0]!.n as number
    await until(
      async () =>
        delivered() >= PRINTERS.length + 1 &&
        delivered() >=
          connector.count('queued') +
            Number(
              (
                await admin`SELECT count(*)::int AS n FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid AND farm_id=${enrolled.farmId}::uuid AND payload ? 'inventory'`
              )[0]!.n,
            ) &&
        (await stored()) === delivered(),
      30000,
      'telemetry drain settled',
    )
    await connector.stop()
    const stopped = await connector.exited
    assert.deepEqual(stopped, { code: 0, signal: null }, 'Connector clean exit')
    const summary = connector.diagnostics.find((d) => d.kind === 'summary')
    const agentSummary = connector.diagnostics.find(
      (d) => d.kind === 'agent-summary',
    )
    assert.ok(summary && agentSummary, 'Connector summaries present')
    assert.equal(summary.expired, 0)
    assert.equal(summary.capacity, 0)
    const [totals] =
      (await admin`SELECT count(*)::int AS n, count(DISTINCT event_id)::int AS d FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid AND farm_id=${enrolled.farmId}::uuid`) as unknown as {
        n: number
        d: number
      }[]
    assert.equal(totals!.n, totals!.d, 'each event stored exactly once')
    const [inventory] =
      await admin`SELECT count(*)::int AS n FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid AND farm_id=${enrolled.farmId}::uuid AND payload ? 'inventory'`
    // The Spoolman provider refreshes on its own timer, so a slow run stores
    // more than one snapshot; the exact accounting below covers every one.
    assert.ok(inventory!.n >= 1, 'seeded inventory snapshot stored')
    // The collector summary counts printer records; delivery also carries Spoolman.
    const queued = Number(summary.queued) + inventory!.n
    assert.equal(totals!.n, queued, 'every queued record stored')
    assert.equal(agentSummary.delivered, queued, 'every record acked')
    const rows = (await perPrinter()).filter((row) => row.printer !== null)
    // Idle simulators: exactly one baseline state record per printer.
    try {
      assert.deepEqual(
        Object.fromEntries(rows.map((row) => [row.printer, row.n])),
        { sv06: 1, u1: 1 },
      )
    } catch (error) {
      // A diagnostic failure must never replace the assertion error.
      await writePrinterCountDiagnostic(admin, enrolled, workDir).catch(
        () => undefined,
      )
      throw error
    }
    const states =
      (await admin`SELECT DISTINCT payload#>>'{state,state}' AS state FROM farm.telemetry_events WHERE agent_id=${enrolled.agentId}::uuid AND payload ? 'state'`) as unknown as {
        state: string
      }[]
    // Reasons only (fixed labels); a count alone would hide what was unavailable.
    const unavailable = connector.diagnostics
      .filter((diagnostic) => diagnostic.kind === 'unavailable')
      .map((diagnostic) => String(diagnostic.reason))
    mark('connectorStopped')
    return {
      timings,
      seeded,
      discovered,
      snapshotBytes,
      exactlyOnce: {
        queued,
        delivered: agentSummary.delivered,
        stored: totals!.n,
        distinct: totals!.d,
      },
      inventorySpools: observed,
      telemetryRows: Object.fromEntries(
        rows.map((row) => [row.printer, row.n]),
      ),
      printerStates: states.map((row) => row.state).sort(),
      connectorUnavailable: unavailable,
      connectorExit: stopped,
    }
  } finally {
    for (const close of closers.reverse()) await close().catch(() => undefined)
    for (const sql of pools)
      await sql.end({ timeout: 3 }).catch(() => undefined)
    for (const role of created.reverse()) {
      await admin`DROP ROLE ${admin(role)}`
      ledger({ removed: 'database-role', name: role })
    }
  }
}

export {
  NETWORK_FAULT_BOUND_MS,
  assertFarmReadOnly,
  assertFarmStatusFlowing,
} from './sim-netfault-observation.ts'
