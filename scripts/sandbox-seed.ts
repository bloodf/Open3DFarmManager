import {
  createHash,
  randomBytes,
  randomUUID,
  X509Certificate,
} from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import postgres, { type Sql, type TransactionSql } from 'postgres'
import { IntegrationAppsService } from '../apps/farm/server/services/integration-apps.ts'
import { PostgresIntegrationApps } from '../apps/farm/server/storage/integration-apps-postgres.ts'
import { INITIAL_COLLECTION_ATTEMPT } from '../packages/connector/src/control/queue-collection-journal.ts'
import { loadOrCreateIdentity } from '../packages/connector/src/identity/store.ts'
import { syntheticBambuCertificate } from '../infra/sandbox/bambu-synthetic-identity.ts'
import { API_ENVELOPE_ISSUER } from '../packages/farm-protocol/src/api-envelope.ts'
import {
  encodeTrustedKeySetFrame,
  signTrustedKeySet,
} from '../packages/farm-protocol/src/trusted-keys.ts'
import {
  enrollConnector,
  ENROLLMENT,
} from '../tests/helpers/connector-enrollment.ts'

const printerKeys = ['sandbox-klipper', 'sandbox-bambu']

/** A 1x1 PNG kept only as library version metadata. */
const DEMO_THUMBNAIL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQbzjwHwAEwAJv7wjCiAAAAABJRU5ErkJggg=='
const DEMO_LIBRARY_FILE = '; sandbox library thumbnail demo\nG28\n'
const DEMO_LIBRARY_NAME = 'sandbox-thumbnail.gcode'
const DEMO_LIBRARY_V2_FILE = '; sandbox library version pagination demo\nG28\n'
const DEMO_LIBRARY_V2_NAME = 'sandbox-thumbnail-v2.gcode'
/** The sandbox app's opaque reference to demo version 1. Grants nothing. */
const DEMO_CLIENT_REFERENCE = 'sandbox-demo-order-0001'

function demoContent(file: string) {
  return {
    sha256: createHash('sha256').update(file).digest('hex'),
    sizeBytes: Buffer.byteLength(file),
  }
}

/**
 * Records the demo content as already purged from the Connector. False when a
 * live record of the same bytes exists: it is left alone and not referenced.
 */
async function recordPurgedBlob(
  tx: TransactionSql,
  farmId: string,
  agentId: string,
  { sha256, sizeBytes }: ReturnType<typeof demoContent>,
) {
  const now = Date.now()
  await tx`
    INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at, purged_at)
    VALUES (${farmId}::uuid, ${sha256}, ${sizeBytes}, 'connector', ${agentId}::uuid, ${now}, ${now})
    ON CONFLICT (farm_id, sha256, storage_location, location_agent_id) DO NOTHING`
  const purged = await tx`
    SELECT 1 FROM farm.library_blobs
    WHERE farm_id = ${farmId}::uuid AND sha256 = ${sha256} AND storage_location = 'connector'
      AND agent_id = ${agentId}::uuid AND size_bytes = ${sizeBytes} AND purged_at IS NOT NULL`
  return purged.length > 0
}

/**
 * One demo item with two versions, so GET /library/{itemId}/versions pages at
 * limit=1; version 1 keeps a stored thumbnail. Both Connector files are
 * recorded as purged: the versions list, but never print. Reseeding the same
 * farm only adds a missing version 2 to the unambiguous seed-owned item and
 * never updates or deletes anything. The sandbox app's client reference is
 * attached to version 1 when that app has none there; no bytes are restored.
 */
async function seedLibraryDemo(
  admin: Sql,
  farmId: string,
  agentId: string,
  appId: string,
) {
  const first = demoContent(DEMO_LIBRARY_FILE)
  const second = demoContent(DEMO_LIBRARY_V2_FILE)
  await admin.begin(async (tx) => {
    // The upload path's farm lock: serialises concurrent seeds and uploads.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'library:' + farmId}, 0))`
    // Matched on immutable fields only; titles, tags and notes may be edited.
    const owned = await tx<{ itemId: string; removed: boolean }[]>`
      SELECT v.item_id AS "itemId", v.deleted_at IS NOT NULL OR i.archived AS removed
      FROM farm.library_versions v
      JOIN farm.library_items i ON i.farm_id = v.farm_id AND i.id = v.item_id
      WHERE v.farm_id = ${farmId}::uuid AND i.created_by = 'sandbox' AND v.uploaded_by = 'sandbox'
        AND v.version_number = 1 AND v.original_name = ${DEMO_LIBRARY_NAME}
        AND v.sha256 = ${first.sha256} AND v.size_bytes = ${first.sizeBytes}
        AND v.storage_location = 'connector' AND v.agent_id = ${agentId}::uuid`
    // Ambiguous, deleted or archived demos stay exactly as they are.
    if (owned.length > 1 || owned[0]?.removed) return
    let itemId = owned[0]?.itemId
    const addVersion = (
      versionNumber: number,
      content: ReturnType<typeof demoContent>,
      name: string,
      metadata: Parameters<TransactionSql['json']>[0],
    ) => tx`
      INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, agent_id, original_name, kind, plate_count, metadata, notes, uploaded_by, created_at)
      VALUES (${randomUUID()}::uuid, ${farmId}::uuid, ${itemId!}::uuid, ${versionNumber}, ${content.sha256}, ${content.sizeBytes}, 'connector', ${agentId}::uuid, ${name}, 'gcode', 1,
        ${tx.json(metadata)}, '', 'sandbox', ${Date.now()})`
    if (!itemId) {
      const collision = await tx`
        SELECT 1 FROM farm.library_versions
        WHERE farm_id = ${farmId}::uuid AND original_name = ${DEMO_LIBRARY_NAME}`
      if (collision.length > 0) return
      if (!(await recordPurgedBlob(tx, farmId, agentId, first))) return
      itemId = randomUUID()
      await tx`
        INSERT INTO farm.library_items (id, farm_id, title, tags, created_by, created_at)
        VALUES (${itemId}::uuid, ${farmId}::uuid, 'Sandbox thumbnail', '{}', 'sandbox', ${Date.now()})`
      await addVersion(1, first, DEMO_LIBRARY_NAME, {
        thumbnail: { mimeType: 'image/png', data: DEMO_THUMBNAIL_PNG },
      })
    }
    const occupied = await tx`
      SELECT 1 FROM farm.library_versions
      WHERE item_id = ${itemId}::uuid AND version_number = 2`
    if (
      occupied.length === 0 &&
      (await recordPurgedBlob(tx, farmId, agentId, second))
    )
      await addVersion(2, second, DEMO_LIBRARY_V2_NAME, {})
    // The first reference of this app stays; nothing else is changed.
    await tx`
      INSERT INTO farm.library_version_client_references (farm_id, app_id, version_id, client_reference)
      SELECT v.farm_id, ${appId}::uuid, v.id, ${DEMO_CLIENT_REFERENCE}
      FROM farm.library_versions v
      WHERE v.farm_id = ${farmId}::uuid AND v.item_id = ${itemId}::uuid AND v.version_number = 1
        AND v.uploaded_by = 'sandbox' AND v.sha256 = ${first.sha256} AND v.deleted_at IS NULL
      ON CONFLICT (farm_id, app_id, version_id) DO NOTHING`
  })
}

export async function seedSandbox(
  admin: Sql,
  databaseUrl: URL,
  state: string,
  options: { origin?: string; moonraker?: string; local?: boolean } = {},
) {
  // The seed directory contains credentials and may be supplied by an
  // operator, so enforce its privacy even when it already exists.
  await mkdir(state, { recursive: true, mode: 0o700 })
  await chmod(state, 0o700)
  const connectorData = join(state, 'connector-data')
  await mkdir(connectorData, { recursive: true, mode: 0o700 })
  await chmod(connectorData, 0o700)
  const origin = options.origin ?? 'https://app:3000'
  const moonraker = options.moonraker ?? 'http://klipper:7125'
  const sandboxPath = (name: string) =>
    options.local ? join(state, name) : `/sandbox/${name}`
  const write = (name: string, value: object | string) =>
    writeFile(
      join(state, name),
      typeof value === 'string' ? value : JSON.stringify(value),
      { mode: 0o600 },
    )
  const groups = {
    sandbox_pair: 'farm_pairing_runtime',
    sandbox_owner: 'farm_printer_ownership',
    sandbox_telemetry: 'farm_connector_telemetry_writer',
    sandbox_integrations: 'farm_integration_apps',
    sandbox_auth: 'farm_password_auth',
    sandbox_signal: 'farm_signalling_reader',
    sandbox_signal_proof: 'farm_connector_credential_acceptor',
    sandbox_library: 'farm_library',
    sandbox_jobs: undefined,
    sandbox_verify: undefined,
  }
  const envelopeKeys = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const envelopeSigningKey = Buffer.from(
    await crypto.subtle.exportKey('pkcs8', envelopeKeys.privateKey),
  ).toString('base64url')
  const envelopeKid = randomBytes(16).toString('hex')
  await write('integration-envelope.json', {
    kid: envelopeKid,
    privateKey: envelopeSigningKey,
    publicKeySpki: Buffer.from(
      await crypto.subtle.exportKey('spki', envelopeKeys.publicKey),
    ).toString('base64url'),
  })
  const urls = new Map<string, URL>()
  for (const [user, group] of Object.entries(groups)) {
    const url = new URL(databaseUrl)
    url.username = user
    url.password = randomBytes(24).toString('hex')
    await admin`CREATE ROLE ${admin(user)} LOGIN`
    await admin.unsafe(`ALTER ROLE "${user}" PASSWORD '${url.password}'`)
    if (group) await admin`GRANT ${admin(group)} TO ${admin(user)}`
    urls.set(user, url)
  }
  await admin`GRANT farm_integration_jobs, farm_integration_approvals, farm_integration_delivery TO sandbox_jobs`
  await admin`GRANT SELECT ON public.open3dfarm_migrations TO sandbox_verify`
  const pool = (role: string) =>
    postgres(urls.get(role)!.href, { max: 1, ssl: false })
  const pairSql = pool('sandbox_pair')
  const ownerSql = pool('sandbox_owner')
  const integrationSql = pool('sandbox_integrations')
  try {
    const identity = loadOrCreateIdentity(connectorData)
    const enrolled = await enrollConnector({
      admin,
      pairSql,
      ownerSql,
      identity,
      origin,
      workDir: state,
      printerKeys,
      sandbox: true,
    })
    const [owner] = await admin<{ account_id: string }[]>`
      SELECT account_id FROM farm.memberships WHERE farm_id = ${enrolled.farmId}::uuid AND role = 'owner'
    `
    const api = new IntegrationAppsService(
      new PostgresIntegrationApps(integrationSql),
    )
    const app = await api.createApp(owner!.account_id, {
      farmId: enrolled.farmId,
      name: 'Sandbox',
      sandbox: true,
    })
    if (typeof app !== 'object') throw new Error(app)
    const grant = await api.createGrant(owner!.account_id, {
      appId: app.id,
      farmId: enrolled.farmId,
      scopes: [
        'printers:read',
        'inventory:read',
        'files:read',
        'jobs:read',
        'jobs:start',
        'library:read',
        'library:write',
        'control:basic',
        'control:extended',
      ],
    })
    if (typeof grant !== 'object') throw new Error(grant)
    const issued = await api.issueCredential(owner!.account_id, app.id)
    if (typeof issued !== 'object') throw new Error(issued)
    await seedLibraryDemo(admin, enrolled.farmId, enrolled.agentId, app.id)

    const assignment = (index: number) => ({
      assignment_id: enrolled.assignments[index]!.assignmentId,
      farm_id: enrolled.farmId,
      agent_id: enrolled.agentId,
      printer_key: printerKeys[index],
    })
    const publicKeySpki = Buffer.from(
      await crypto.subtle.exportKey('spki', envelopeKeys.publicKey),
    ).toString('base64url')
    const signer = await crypto.subtle.importKey(
      'pkcs8',
      Buffer.from(envelopeSigningKey, 'base64url'),
      'Ed25519',
      false,
      ['sign'],
    )
    const keySet = await signTrustedKeySet(
      {
        v: 1,
        purpose: 'trusted-key-set',
        farm_id: enrolled.farmId,
        version: 1,
        issued_at: Date.now(),
        issuer: API_ENVELOPE_ISSUER,
        kid: envelopeKid,
        issuer_keys: [
          {
            issuer: API_ENVELOPE_ISSUER,
            kid: envelopeKid,
            public_key_spki: publicKeySpki,
          },
        ],
        browser_keys: [],
      },
      signer,
    )
    await write(
      'connector-data/trusted-keys.json',
      encodeTrustedKeySetFrame({
        v: 1,
        t: 'trusted-keys.set',
        key_set: keySet,
      }),
    )
    // The sandbox provisions an empty simulated Klipper bed. Keep any
    // existing journal so reseeding cannot clear a later simulated run.
    try {
      await writeFile(
        join(connectorData, 'queue-collection.json'),
        JSON.stringify({
          version: 1,
          printers: {
            [printerKeys[0]!]: {
              attempts: [
                { id: INITIAL_COLLECTION_ATTEMPT, status: 'collected' },
              ],
            },
          },
        }),
        { mode: 0o600, flag: 'wx' },
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    await write('runtime.json', {
      version: 3,
      collection: {
        version: 3,
        allowedOrigins: [moonraker],
        printers: [{ printerKey: printerKeys[0], origin: moonraker }],
        limits: { staleAfterMs: 300000, connectTimeoutMs: 3000 },
        bambu: {
          printers: [
            {
              printerKey: printerKeys[1],
              host: '127.0.0.1',
              port: 9999,
              serial: 'SYNTHETIC',
              control: true,
              model: 'synthetic',
              ftpsPort: 9998,
              allowedEndpoints: [{ host: '127.0.0.1', port: 9999 }],
              credentialFile: sandboxPath('bambu-credential.json'),
              pinSha256: new X509Certificate(
                syntheticBambuCertificate,
              ).fingerprint256
                .replaceAll(':', '')
                .toLowerCase(),
            },
          ],
        },
      },
      assignments: [
        { ...assignment(0), moonraker_origin: moonraker },
        assignment(1),
      ],
      signalling: {
        endpoint:
          origin.replace(/^https:/, 'wss:') + '/api/signalling/connector',
        origin,
        audience: ENROLLMENT.audience,
      },
      pause: {
        version: 1,
        issuers: [
          { issuer: API_ENVELOPE_ISSUER, kid: envelopeKid, publicKeySpki },
        ],
        control: {
          assignmentIds: enrolled.assignments.map((item) => item.assignmentId),
        },
        signalling: {
          endpoint:
            origin.replace(/^https:/, 'wss:') +
            '/api/signalling/pause-connector',
          origin,
          audience: 'open3dfarmmanager:pause',
          credentialAudience: ENROLLMENT.audience,
        },
      },
      telemetry: {
        endpoint: origin + '/api/connector/telemetry',
        audience: ENROLLMENT.audience,
      },
    })
    await write('bambu-credential.json', {
      accessCode: randomBytes(16).toString('hex'),
    })
    await write('credential.json', {
      version: 1,
      expected_fingerprint: identity.fingerprint,
      approval: enrolled.approval,
    })

    const internalUrl = (role: string) => {
      const url = new URL(urls.get(role)!.href)
      if (!options.local) {
        url.hostname = 'postgres'
        url.port = '5432'
      }
      return url.href
    }
    await write(
      'app.env',
      [
        'NODE_ENV=production',
        'NITRO_HOST=0.0.0.0',
        'NITRO_PORT=3000',
        'NUXT_DATABASE_ENABLED=true',
        'NUXT_DATABASE_MIGRATIONS=verify',
        'NUXT_DATABASE_MIGRATIONS_DIR=' +
          (options.local
            ? join(process.cwd(), 'infra/db/migrations')
            : '/workspace/infra/db/migrations'),
        'NUXT_DATABASE_DATABASE_URL=' + internalUrl('sandbox_verify'),
        'NUXT_AUTH_ENABLED=true',
        'NUXT_AUTH_ORIGIN=' + origin,
        'NUXT_AUTH_SESSION_SECRET=' + randomBytes(32).toString('hex'),
        'NUXT_AUTH_DATABASE_URL=' + internalUrl('sandbox_auth'),
        'NUXT_CONNECTOR_SIGNALLING_ENABLED=true',
        'NUXT_CONNECTOR_SIGNALLING_ORIGIN=' + origin,
        'NUXT_CONNECTOR_SIGNALLING_ISSUER=' + ENROLLMENT.issuer,
        'NUXT_CONNECTOR_SIGNALLING_AUDIENCE=' + ENROLLMENT.audience,
        'NUXT_CONNECTOR_SIGNALLING_READER_DATABASE_URL=' +
          internalUrl('sandbox_signal'),
        'NUXT_CONNECTOR_SIGNALLING_PROOF_DATABASE_URL=' +
          internalUrl('sandbox_signal_proof'),
        'NUXT_CONNECTOR_SIGNALLING_PUBLIC_KEY_REGISTRY_PATH=' +
          sandboxPath('keys.json'),
        'NUXT_CONNECTOR_SIGNALLING_TOKEN_TTL_SECONDS=' + ENROLLMENT.ttlSeconds,
        'NUXT_CONNECTOR_SIGNALLING_PROOF_TTL_MS=8000',
        'NUXT_CONNECTOR_TELEMETRY_ENABLED=true',
        'NUXT_CONNECTOR_TELEMETRY_DATABASE_URL=' +
          internalUrl('sandbox_telemetry'),
        'NUXT_CONNECTOR_TELEMETRY_ORIGIN=' + origin,
        'NUXT_CONNECTOR_TELEMETRY_ISSUER=' + ENROLLMENT.issuer,
        'NUXT_CONNECTOR_TELEMETRY_AUDIENCE=' + ENROLLMENT.audience,
        'NUXT_CONNECTOR_TELEMETRY_PUBLIC_KEY_REGISTRY_PATH=' +
          sandboxPath('keys.json'),
        'NUXT_CONNECTOR_TELEMETRY_TOKEN_TTL_SECONDS=' + ENROLLMENT.ttlSeconds,
        'NUXT_CONNECTOR_TELEMETRY_PROOF_TTL_MS=30000',
        'NUXT_CONNECTOR_TELEMETRY_BODY_TIMEOUT_MS=5000',
        'NUXT_INTEGRATION_AUTH_ENABLED=true',
        'NUXT_INTEGRATION_AUTH_DATABASE_URL=' +
          internalUrl('sandbox_integrations'),
        'NUXT_INTEGRATION_AUTH_SIGNING_KEY=' +
          randomBytes(32).toString('base64url'),
        'NUXT_LIBRARY_ENABLED=true',
        'NUXT_LIBRARY_DATABASE_URL=' + internalUrl('sandbox_library'),
        'NUXT_INTEGRATION_JOBS_DATABASE_URL=' + internalUrl('sandbox_jobs'),
        'NUXT_INTEGRATION_JOBS_ENABLED=true',
        'NUXT_INTEGRATION_JOBS_ENVELOPE_SIGNING_KEY=' + envelopeSigningKey,
        'NUXT_INTEGRATION_JOBS_ENVELOPE_KID=' + envelopeKid,
      ].join('\n') + '\n',
    )
    await write('client.json', {
      clientId: issued.credential.clientId,
      clientSecret: issued.secret,
      printerId: assignment(0).assignment_id,
      farmId: enrolled.farmId,
    })
  } finally {
    await Promise.all([pairSql.end(), ownerSql.end(), integrationSql.end()])
  }
}
