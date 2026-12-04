// Synthetic PostgreSQL only. Caller owns the database, migrations (through 0131) and teardown.
// Library store + blob store: dedupe, per-farm storage mode, crash safety, quota, roles.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import postgres from 'postgres'
import {
  BlobStoreError,
  createBlobStore,
  parseRange,
} from '../apps/farm/server/utils/library/blob-store.ts'
import {
  PostgresLibrary,
  type AddVersionInput,
} from '../apps/farm/server/utils/library/store.ts'

const portText = process.env.LIBRARY_SYNTHETIC_TEST_PORT
const port = Number(portText)
if (
  process.argv.length !== 2 ||
  process.env.LIBRARY_SYNTHETIC_TEST_DISPOSABLE !== 'yes' ||
  typeof portText !== 'string' ||
  !/^[0-9]{4,5}$/.test(portText) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
)
  throw new Error(
    'Explicit disposable loopback PostgreSQL port required; no arguments accepted',
  )

const sha = (data: string) => createHash('sha256').update(data).digest('hex')
const bytes = (data: string) => Readable.from([Buffer.from(data)])
const text = async (stream: AsyncIterable<Uint8Array>) => {
  const parts: Buffer[] = []
  for await (const part of stream) parts.push(Buffer.from(part))
  return Buffer.concat(parts).toString()
}

const role = 'library_fixture_' + randomUUID().replaceAll('-', '')
const options = {
  host: '127.0.0.1',
  port,
  database: 'fixture',
  password: '',
  ssl: false as const,
  max: 6,
  connect_timeout: 3,
}
const admin = postgres({ ...options, username: 'fixture' })
const runtime = postgres({ ...options, username: role })
const dir = await mkdtemp(join(tmpdir(), 'openfarm-library-test-'))
let roleCreated = false
const checks: string[] = []
const check = (name: string) => checks.push(name)
const files = async () =>
  (await readdir(dir)).filter((name) => name !== '.tmp').sort()

try {
  assert.equal(
    (
      await admin`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'farm' AND table_name = 'library_versions'`
    )[0]?.n,
    1,
    'Apply migrations through 0129 before running this fixture',
  )
  assert.equal(
    (
      await admin`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'farm' AND table_name = 'library_item_metadata_audit'`
    )[0]?.n,
    1,
    'Apply migration 0129 before running this fixture',
  )
  assert.equal(
    Number(
      (
        await admin`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'farm' AND table_name = 'library_version_delete_audit'`
      )[0]?.n,
    ),
    1,
    'Apply migration 0130 before running this fixture',
  )
  assert.equal(
    Number(
      (
        await admin`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='farm' AND table_name='library_replay_requests'`
      )[0]?.n,
    ),
    1,
    'Apply migration 0131 before running this fixture',
  )
  await admin`CREATE ROLE ${admin(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE farm_library`
  roleCreated = true

  // Seed: one farm with owner/operator/viewer, one foreign farm, one approved Connector.
  const [farm, otherFarm, agent] = [randomUUID(), randomUUID(), randomUUID()]
  const people = {
    owner: 'acc-owner',
    admin: 'acc-admin',
    operator: 'acc-op',
    viewer: 'acc-view',
    stranger: 'acc-out',
  }
  await admin`INSERT INTO farm.farms (id) VALUES (${farm}::uuid), (${otherFarm}::uuid)`
  for (const [kind, account] of Object.entries(people)) {
    await admin`INSERT INTO farm.session_accounts (id) VALUES (${account})`
    await admin`INSERT INTO farm.account_sessions (id, account_id, account_version, created_at, last_seen_at, absolute_expires_at) VALUES (${'s-' + kind}, ${account}, 0, 100, 100, 10000000)`
    if (kind !== 'stranger')
      await admin`INSERT INTO farm.memberships (farm_id, account_id, role) VALUES (${farm}::uuid, ${account}, ${kind})`
  }
  await admin`INSERT INTO farm.connector_enrollments (agent_id, farm_id, public_key_spki, fingerprint) VALUES (${agent}::uuid, ${farm}::uuid, ${'A'.repeat(59)}, ${'SHA256:' + 'A'.repeat(43)})`
  await admin`UPDATE farm.connector_enrollments SET status = 'approved' WHERE agent_id = ${agent}::uuid`
  const auth = (who: keyof typeof people, farmId = farm) => ({
    sessionRecordId: 's-' + who,
    policy: { idleTimeoutMs: 1_000_000 },
    farmId,
  })
  const library = new PostgresLibrary(runtime, () => 500)
  const blobs = await createBlobStore(dir)
  const blobRows = async (hash: string) =>
    Number(
      (
        await admin`SELECT count(*)::int AS n FROM farm.library_blobs WHERE sha256 = ${hash}`
      )[0]?.n,
    )
  const version = (
    hash: string,
    size: number,
    extra: Partial<AddVersionInput> = {},
  ): AddVersionInput => ({
    sha256: hash,
    sizeBytes: size,
    location: 'connector',
    agentId: agent,
    originalName: 'benchy.gcode',
    kind: 'gcode',
    plateCount: 1,
    metadata: { slicer: 'OrcaSlicer', layerHeight: 0.2 },
    ...extra,
  })

  // --- defaults and settings authority
  const defaults = await library.getSettings(auth('viewer'))
  assert.ok(defaults.ok)
  assert.deepEqual(defaults.settings, {
    storageMode: 'connector',
    quotaBytes: 21_474_836_480,
    retentionDays: 30,
    keepVersions: null,
  })
  assert.equal(defaults.canManage, false)
  for (const who of ['viewer', 'operator'] as const)
    assert.deepEqual(
      await library.setSettings({ ...auth(who), storageMode: 'server' }),
      { ok: false, reason: 'denied' },
    )
  assert.deepEqual(await library.getSettings(auth('stranger')), {
    ok: false,
    reason: 'forbidden',
  })
  check('default-connector-mode-and-owner-admin-only-settings')

  // --- Connector mode: metadata only, dedupe by hash
  const connectorHash = sha('connector-file')
  const created = await library.addVersion({
    ...auth('operator'),
    version: version(connectorHash, 14, {
      title: 'Benchy',
      notes: 'original item notes',
      tags: ['test', 'test', ' boat '],
    }),
  })
  assert.ok(created.ok)
  assert.equal(created.version.versionNumber, 1)
  assert.equal(created.version.storageLocation, 'connector')
  assert.equal(created.version.agentId, agent)
  assert.deepEqual(created.item.tags, ['test', 'boat'])
  assert.equal(created.deduplicated, false)
  const again = await library.addVersion({
    ...auth('operator'),
    version: version(connectorHash, 14, {
      itemId: created.item.id,
      notes: 'second upload',
    }),
  })
  assert.ok(again.ok)
  assert.equal(again.version.versionNumber, 2)
  assert.equal(again.deduplicated, true)
  assert.equal(await blobRows(connectorHash), 1)
  assert.deepEqual(await files(), [], 'Connector mode writes no server blob')
  const { agentId: _unused, ...noAgent } = version(sha('x'), 1, { title: 'x' })
  assert.deepEqual(
    await library.addVersion({ ...auth('operator'), version: noAgent }),
    { ok: false, reason: 'invalid-input' },
  )
  const stray = randomUUID()
  assert.deepEqual(
    await library.addVersion({
      ...auth('operator'),
      version: version(sha('y'), 1, { title: 'y', agentId: stray }),
    }),
    { ok: false, reason: 'forbidden' },
    'Connector must be an approved enrollment of the farm',
  )
  check('connector-mode-metadata-only-and-dedupe')

  // --- Requested intent only, against a synthetic approved assignment.
  const replayAssignment = randomUUID()
  await admin`INSERT INTO farm.printer_assignments (id, farm_id, agent_id, printer_key, created_at, created_by) VALUES (${replayAssignment}::uuid, ${farm}::uuid, ${agent}::uuid, 'synthetic-replay', 100, ${people.owner})`
  const intent = {
    versionId: created.version.id,
    sha256: connectorHash,
    printerAssignmentId: replayAssignment,
    plate: 1,
  }
  const replayRows = async () =>
    (
      await admin`SELECT id, farm_id, version_id, item_id, sha256, printer_assignment_id, plate, actor_account_id, requested_at::float8 AS requested_at FROM farm.library_replay_requests WHERE farm_id=${farm}::uuid ORDER BY id`
    ).map((row) => ({ ...row }))
  for (const who of ['owner', 'admin', 'operator'] as const) {
    const before = await replayRows()
    const receipt = await library.requestReplay({ ...auth(who), ...intent })
    assert.ok(receipt.ok)
    assert.deepEqual(receipt, {
      ok: true,
      requestId: receipt.requestId,
      ...intent,
      outcome: 'requested',
    })
    const rows = await replayRows()
    assert.equal(rows.length, before.length + 1)
    assert.deepEqual(
      rows.find((row) => row.id === receipt.requestId),
      {
        id: receipt.requestId,
        farm_id: farm,
        version_id: created.version.id,
        item_id: created.item.id,
        sha256: connectorHash,
        printer_assignment_id: replayAssignment,
        plate: 1,
        actor_account_id: people[who],
        requested_at: 500,
      },
    )
  }
  const requestedBeforeRefusals = await replayRows()
  const replayDown = await readFile(
    new URL(
      '../infra/db/migrations/0131_library_replay_requests.down.sql',
      import.meta.url,
    ),
    'utf8',
  )
  await assert.rejects(
    admin.begin(async (tx) => {
      await tx.unsafe(replayDown)
    }),
    /requested replay evidence must be retained/,
  )
  assert.deepEqual(await replayRows(), requestedBeforeRefusals)

  for (const [who, reason] of [
    ['viewer', 'denied'],
    ['stranger', 'forbidden'],
  ] as const)
    assert.deepEqual(await library.requestReplay({ ...auth(who), ...intent }), {
      ok: false,
      reason,
    })
  for (const refused of [
    { ...intent, versionId: randomUUID() },
    { ...intent, sha256: sha('wrong-replay-hash') },
    { ...intent, plate: 2 },
    { ...intent, printerAssignmentId: randomUUID() },
  ])
    assert.deepEqual(
      await library.requestReplay({ ...auth('owner'), ...refused }),
      { ok: false, reason: 'not-found' },
    )
  assert.deepEqual(
    await library.requestReplay({ ...auth('owner', otherFarm), ...intent }),
    { ok: false, reason: 'forbidden' },
  )
  // A real audit INSERT error and authority loss must roll back rather than return a receipt.
  await admin`CREATE FUNCTION farm.test_library_replay_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic replay audit failure'; END; $$`
  try {
    await admin`CREATE TRIGGER test_library_replay_failure BEFORE INSERT ON farm.library_replay_requests FOR EACH ROW EXECUTE FUNCTION farm.test_library_replay_failure()`
    try {
      assert.deepEqual(
        await library.requestReplay({ ...auth('owner'), ...intent }),
        { ok: false, reason: 'storage-unavailable' },
      )
    } finally {
      await admin`DROP TRIGGER test_library_replay_failure ON farm.library_replay_requests`
    }
  } finally {
    await admin`DROP FUNCTION farm.test_library_replay_failure()`
  }
  for (const second of [10_000_001, 499]) {
    let reads = 0
    const expiring = new PostgresLibrary(runtime, () =>
      reads++ === 0 ? 500 : second,
    )
    assert.deepEqual(
      await expiring.requestReplay({ ...auth('owner'), ...intent }),
      { ok: false, reason: 'unauthorized' },
    )
  }
  assert.deepEqual(await replayRows(), requestedBeforeRefusals)
  await assert.rejects(runtime`SELECT * FROM farm.library_replay_requests`)
  await assert.rejects(
    runtime`UPDATE farm.library_replay_requests SET actor_account_id='forged'`,
  )
  await assert.rejects(runtime`DELETE FROM farm.library_replay_requests`)
  await assert.rejects(runtime`TRUNCATE farm.library_replay_requests`)
  await runtime`SELECT id, farm_id, agent_id, revoked_at FROM farm.printer_assignments LIMIT 1`
  await assert.rejects(
    runtime`SELECT printer_key FROM farm.printer_assignments`,
  )
  await assert.rejects(
    runtime`UPDATE farm.printer_assignments SET revoked_at=500, revoked_by=${people.owner} WHERE id=${replayAssignment}::uuid`,
  )
  await assert.rejects(
    runtime`INSERT INTO farm.printer_assignments (id, farm_id, agent_id, printer_key, created_at, created_by) VALUES (${randomUUID()}::uuid, ${farm}::uuid, ${agent}::uuid, 'forbidden-write', 100, ${people.owner})`,
  )
  await admin`UPDATE farm.printer_assignments SET revoked_at=500, revoked_by=${people.owner} WHERE id=${replayAssignment}::uuid`
  assert.deepEqual(
    await library.requestReplay({ ...auth('owner'), ...intent }),
    { ok: false, reason: 'not-found' },
  )
  assert.deepEqual(await replayRows(), requestedBeforeRefusals)
  check('requested-replay-intent-stored-values-least-privilege-and-rollback')

  // --- Real PostgreSQL metadata locking, receipts, and immutable file history.
  const metadataInitial = await library.getItemMetadata({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  assert.ok(metadataInitial.ok)
  assert.equal(metadataInitial.item.notes, 'original item notes')
  assert.equal(metadataInitial.item.metadataRevision, 0)
  const immutableRows = async () => ({
    versions: (
      await admin`SELECT to_jsonb(v) AS row FROM farm.library_versions v WHERE farm_id = ${farm}::uuid ORDER BY id`
    ).map((entry) => entry.row),
    blobs: (
      await admin`SELECT to_jsonb(b) AS row FROM farm.library_blobs b WHERE farm_id = ${farm}::uuid ORDER BY sha256`
    ).map((entry) => entry.row),
  })
  const auditRows = async () =>
    (
      await admin`SELECT actor_account_id, prior_revision::float8 AS prior, new_revision::float8 AS next, applied_fields FROM farm.library_item_metadata_audit WHERE farm_id = ${farm}::uuid AND item_id = ${created.item.id}::uuid ORDER BY id`
    ).map((entry) => ({ ...entry }))
  const beforeMetadata = await immutableRows()
  const ownerMetadata = await library.updateItemMetadata({
    ...auth('owner'),
    itemId: created.item.id,
    metadata: {
      expectedMetadataRevision: 0,
      title: '  Edited Benchy  ',
      tags: [' edited ', 'edited', 'BOAT'],
      notes: 'edited item notes',
    },
  })
  assert.ok(ownerMetadata.ok)
  assert.equal(ownerMetadata.item.title, 'Edited Benchy')
  assert.deepEqual(ownerMetadata.item.tags, ['edited', 'BOAT'])
  assert.equal(ownerMetadata.item.notes, 'edited item notes')
  assert.equal(ownerMetadata.item.metadataRevision, 1)
  assert.equal(ownerMetadata.item.createdAt, metadataInitial.item.createdAt)
  assert.deepEqual(await immutableRows(), beforeMetadata)
  assert.deepEqual(await files(), [], 'Metadata edits do not store file bytes')
  assert.deepEqual(await auditRows(), [
    {
      actor_account_id: people.owner,
      prior: 0,
      next: 1,
      applied_fields: ['title', 'tags', 'notes'],
    },
  ])
  for (const who of ['operator', 'viewer'] as const) {
    assert.deepEqual(
      await library.updateItemMetadata({
        ...auth(who),
        itemId: created.item.id,
        metadata: { expectedMetadataRevision: 1, notes: 'forbidden' },
      }),
      { ok: false, reason: 'denied' },
    )
  }
  assert.deepEqual(
    await library.updateItemMetadata({
      ...auth('owner', otherFarm),
      itemId: created.item.id,
      metadata: { expectedMetadataRevision: 1, notes: 'wrong farm' },
    }),
    { ok: false, reason: 'forbidden' },
  )
  assert.deepEqual(
    await library.updateItemMetadata({
      ...auth('owner'),
      itemId: created.item.id,
      metadata: { expectedMetadataRevision: 0, notes: 'stale' },
    }),
    { ok: false, reason: 'stale-revision' },
  )
  assert.equal(
    (await auditRows()).length,
    1,
    'Refused writes create no receipt',
  )
  const identicalMetadata = await library.updateItemMetadata({
    ...auth('admin'),
    itemId: created.item.id,
    metadata: { expectedMetadataRevision: 1, notes: 'edited item notes' },
  })
  assert.ok(identicalMetadata.ok)
  assert.equal(identicalMetadata.item.metadataRevision, 2)
  assert.deepEqual((await auditRows())[1], {
    actor_account_id: people.admin,
    prior: 1,
    next: 2,
    applied_fields: ['notes'],
  })
  const competingMetadata = await Promise.all([
    library.updateItemMetadata({
      ...auth('owner'),
      itemId: created.item.id,
      metadata: { expectedMetadataRevision: 2, notes: 'owner contender' },
    }),
    library.updateItemMetadata({
      ...auth('admin'),
      itemId: created.item.id,
      metadata: { expectedMetadataRevision: 2, notes: 'admin contender' },
    }),
  ])
  assert.equal(competingMetadata.filter((result) => result.ok).length, 1)
  assert.deepEqual(
    competingMetadata.filter((result) => !result.ok),
    [{ ok: false, reason: 'stale-revision' }],
  )
  assert.equal(
    (await auditRows()).length,
    3,
    'Only the winning update is audited',
  )
  const metadataAfterRace = await library.getItemMetadata({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  assert.ok(metadataAfterRace.ok)
  assert.equal(metadataAfterRace.item.metadataRevision, 3)
  assert.ok(
    ['owner contender', 'admin contender'].includes(
      metadataAfterRace.item.notes,
    ),
  )
  let metadataClockReads = 0
  const expiringLibrary = new PostgresLibrary(runtime, () =>
    metadataClockReads++ === 0 ? 500 : 10_000_001,
  )
  const beforeExpiredAudit = await auditRows()
  assert.deepEqual(
    await expiringLibrary.updateItemMetadata({
      ...auth('owner'),
      itemId: created.item.id,
      metadata: { expectedMetadataRevision: 3, notes: 'must roll back' },
    }),
    { ok: false, reason: 'unauthorized' },
  )
  assert.deepEqual(
    await library.getItemMetadata({
      ...auth('viewer'),
      itemId: created.item.id,
    }),
    metadataAfterRace,
  )
  assert.deepEqual(await auditRows(), beforeExpiredAudit)
  const tagSearch = await library.searchItems({
    ...auth('viewer'),
    search: { tag: 'EDITED' },
  })
  assert.ok(tagSearch.ok)
  assert.deepEqual(
    tagSearch.items.map((item) => item.id),
    [created.item.id],
  )
  assert.deepEqual(await immutableRows(), beforeMetadata)
  await assert.rejects(runtime`SELECT * FROM farm.library_item_metadata_audit`)
  await assert.rejects(
    runtime`UPDATE farm.library_item_metadata_audit SET actor_account_id = 'forged'`,
  )
  await assert.rejects(runtime`DELETE FROM farm.library_item_metadata_audit`)
  await assert.rejects(runtime`TRUNCATE farm.library_item_metadata_audit`)
  check('metadata-real-row-lock-revision-race-audit-and-authority-rollback')

  // --- Input and authority edges
  assert.deepEqual(
    await library.addVersion({
      ...auth('viewer'),
      version: version(sha('v'), 1, { title: 'v' }),
    }),
    { ok: false, reason: 'denied' },
  )
  assert.deepEqual(
    await library.addVersion({
      ...auth('operator'),
      version: version(sha('m'), 1, {
        title: 'm',
        metadata: { layerHeight: -1 },
      }),
    }),
    { ok: false, reason: 'invalid-input' },
  )
  assert.deepEqual(
    await library.addVersion({
      ...auth('operator'),
      version: version(connectorHash, 15, { itemId: created.item.id }),
    }),
    { ok: false, reason: 'invalid-input' },
    'Same hash with a different size is refused',
  )
  assert.deepEqual(
    await library.listVersions({
      ...auth('stranger'),
      itemId: created.item.id,
    }),
    { ok: false, reason: 'forbidden' },
  )
  const otherItems = await library.listItems({
    ...auth('owner'),
    farmId: otherFarm,
  })
  assert.deepEqual(otherItems, { ok: false, reason: 'forbidden' })
  check('roles-validation-and-farm-scoping')

  // --- Switch to server mode: future uploads only, history kept and reported
  const switched = await library.setSettings({
    ...auth('owner'),
    storageMode: 'server',
  })
  assert.ok(switched.ok)
  assert.equal(switched.settings.storageMode, 'server')
  assert.deepEqual(
    await library.addVersion({
      ...auth('operator'),
      version: version(sha('c2'), 2, { title: 'late' }),
    }),
    { ok: false, reason: 'mode-mismatch' },
    'A Connector-mode upload after the switch is refused',
  )

  const first = await blobs.put(bytes('server-file'))
  assert.equal(first.created, true)
  // Server mode carries no agent key at all.
  const server = (
    hash: string,
    size: number,
    extra: Partial<AddVersionInput> = {},
  ): AddVersionInput => {
    const { agentId: _agentId, ...rest } = version(hash, size, {
      location: 'server',
      ...extra,
    })
    return rest
  }
  const stored = await library.addVersion({
    ...auth('operator'),
    version: server(first.sha256, first.size, {
      itemId: created.item.id,
      kind: '3mf',
      originalName: 'benchy.3mf',
      plateCount: 2,
    }),
  })
  assert.ok(stored.ok)
  assert.equal(stored.version.storageLocation, 'server')
  assert.equal(stored.version.agentId, null)
  const serverMetadataBefore = await library.getItemMetadata({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  assert.ok(serverMetadataBefore.ok)
  assert.equal(serverMetadataBefore.item.notes, metadataAfterRace.item.notes)
  assert.equal(serverMetadataBefore.item.metadataRevision, 3)
  const beforeServerMetadata = await immutableRows()
  const filesBeforeServerMetadata = await files()
  const serverMetadata = await library.updateItemMetadata({
    ...auth('owner'),
    itemId: created.item.id,
    metadata: { expectedMetadataRevision: 3, notes: 'server-mode item notes' },
  })
  assert.ok(serverMetadata.ok)
  assert.equal(serverMetadata.item.metadataRevision, 4)
  assert.deepEqual(await immutableRows(), beforeServerMetadata)
  assert.deepEqual(await files(), filesBeforeServerMetadata)
  assert.equal((await auditRows()).length, 4)
  check('server-mode-metadata-preserves-version-snapshots-and-bytes')
  // Same bytes twice: one file on disk, one blob row.
  const second = await blobs.put(bytes('server-file'))
  assert.equal(second.created, false)
  const dup = await library.addVersion({
    ...auth('operator'),
    version: server(second.sha256, second.size, { itemId: created.item.id }),
  })
  assert.ok(dup.ok)
  assert.equal(dup.deduplicated, true)
  assert.equal(
    dup.orphanedServerCopy,
    false,
    'the file is the stored blob; never delete it',
  )
  assert.deepEqual(await files(), [first.sha256])
  assert.equal(await blobRows(first.sha256), 1)
  // Bytes already held by the Connector: the version keeps pointing there.
  const crossBytes = await blobs.put(bytes('connector-file'))
  const cross = await library.addVersion({
    ...auth('operator'),
    version: server(crossBytes.sha256, crossBytes.size, {
      itemId: created.item.id,
    }),
  })
  assert.ok(cross.ok)
  assert.equal(cross.version.storageLocation, 'connector')
  assert.equal(cross.orphanedServerCopy, true)
  const history = await library.listVersions({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  assert.ok(history.ok)
  assert.deepEqual(
    history.versions
      .map((entry) => [entry.versionNumber, entry.storageLocation])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [1, 'connector'],
      [2, 'connector'],
      [3, 'server'],
      [4, 'server'],
      [5, 'connector'],
    ],
  )
  check('server-mode-dedupe-and-historical-locations-preserved')

  // --- Crash between write and rename leaves no visible version
  const crashHash = sha('crash-file')
  await assert.rejects(
    blobs.put(bytes('crash-file'), {
      beforeRename: () => {
        throw new Error('simulated crash')
      },
    }),
    /simulated crash/,
  )
  assert.equal(await blobs.has(crashHash), false)
  assert.ok(!(await files()).includes(crashHash))
  assert.equal(await blobRows(crashHash), 0)
  // A process that dies before the rename leaves only an invisible temp file.
  await writeFile(join(dir, '.tmp', 'leftover'), 'partial')
  assert.deepEqual(await files(), [first.sha256, crossBytes.sha256].sort())
  assert.equal(await blobs.sweepTemp(0, Date.now() + 1000), 1)
  // A crash after the rename but before the database commit: file exists, no version.
  const orphan = await blobs.put(bytes('orphan-file'))
  const listed = await library.listVersions({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  assert.ok(listed.ok)
  assert.ok(!listed.versions.some((entry) => entry.sha256 === orphan.sha256))
  assert.equal(await blobRows(orphan.sha256), 0)
  // Retrying the same upload then simply adds the version.
  const retry = await library.addVersion({
    ...auth('operator'),
    version: server(orphan.sha256, orphan.size, { itemId: created.item.id }),
  })
  assert.ok(retry.ok)
  check('crash-between-write-and-rename-leaves-no-version')

  // --- Blob store: ranges, size limit, path safety
  const range = await blobs.read(
    first.sha256,
    parseRange('bytes=2-4', first.size),
  )
  assert.equal(await text(range.stream), 'rve')
  assert.deepEqual(range.range, { start: 2, end: 4 })
  assert.equal(
    await text(
      (await blobs.read(first.sha256, parseRange('bytes=-4', first.size)))
        .stream,
    ),
    'file',
  )
  assert.equal(
    await text(
      (await blobs.read(first.sha256, parseRange('bytes=7-', first.size)))
        .stream,
    ),
    'file',
  )
  assert.equal(
    await text((await blobs.read(first.sha256)).stream),
    'server-file',
  )
  for (const bad of [
    'bytes=99-100',
    'bytes=-0',
    'items=1-2',
    'bytes=5-2',
    'bytes=-',
  ])
    assert.throws(() => parseRange(bad, first.size), BlobStoreError)
  await assert.rejects(blobs.put(bytes('0123456789'), { maxBytes: 4 }), {
    code: 'too-large',
  })
  assert.deepEqual((await readdir(join(dir, '.tmp'))).length, 0)
  for (const hostile of [
    '../etc/passwd',
    '..',
    first.sha256.toUpperCase(),
    first.sha256 + '/..',
    '',
  ])
    await assert.rejects(blobs.read(hostile), { code: 'invalid-hash' })
  await assert.rejects(blobs.read(sha('missing')), { code: 'not-found' })
  // A symlink planted at a hash name is never followed.
  const outside = join(
    await mkdtemp(join(tmpdir(), 'openfarm-library-outside-')),
    'secret',
  )
  await writeFile(outside, 'secret')
  const linkHash = sha('link')
  await symlink(outside, join(dir, linkHash))
  await assert.rejects(blobs.read(linkHash), { code: 'not-found' })
  assert.equal(await blobs.has(linkHash), false)
  await rm(join(outside, '..'), { recursive: true, force: true })
  await assert.rejects(createBlobStore('relative/dir'), {
    code: 'outside-root',
  })
  await assert.rejects(createBlobStore(undefined), { code: 'outside-root' })
  check('blob-store-range-limits-and-path-safety')

  // --- Quota (server blobs only) and soft delete
  const quota = await library.setSettings({ ...auth('owner'), quotaBytes: 20 })
  assert.ok(quota.ok)
  const used = Number(
    (
      await admin`SELECT COALESCE(sum(size_bytes),0)::int AS n FROM farm.library_blobs WHERE farm_id=${farm}::uuid AND storage_location='server'`
    )[0]?.n,
  )
  const big = await blobs.put(bytes('x'.repeat(30 - used)))
  const refused = await library.addVersion({
    ...auth('operator'),
    version: server(big.sha256, big.size, { title: 'big' }),
  })
  assert.ok(!refused.ok && refused.reason === 'quota-exceeded')
  assert.match(refused.message ?? '', /Cota da biblioteca excedida/)
  assert.equal(await blobRows(big.sha256), 0)
  assert.equal(
    Number(
      (
        await admin`SELECT count(*)::int AS n FROM farm.library_items WHERE title = 'big'`
      )[0]?.n,
    ),
    0,
    'A refused upload leaves no item behind',
  )
  const deleteAudits = async () => [
    ...(await admin`SELECT farm_id, version_id, item_id, actor_account_id, deleted_at::float8 AS deleted_at FROM farm.library_version_delete_audit WHERE farm_id=${farm}::uuid ORDER BY id`),
  ]
  const beforeDeleteAudits = await deleteAudits()
  assert.deepEqual(
    await library.softDeleteVersion({
      ...auth('operator'),
      versionId: retry.version.id,
    }),
    { ok: false, reason: 'denied' },
  )
  assert.deepEqual(await deleteAudits(), beforeDeleteAudits)
  const deleted = await library.softDeleteVersion({
    ...auth('owner'),
    versionId: retry.version.id,
  })
  assert.ok(deleted.ok)
  assert.deepEqual(await deleteAudits(), [
    ...beforeDeleteAudits,
    {
      farm_id: farm,
      version_id: retry.version.id,
      item_id: retry.item.id,
      actor_account_id: people.owner,
      deleted_at: 500,
    },
  ])
  const afterDeleteAudits = await deleteAudits()
  assert.deepEqual(
    await library.softDeleteVersion({
      ...auth('owner'),
      versionId: retry.version.id,
    }),
    { ok: false, reason: 'not-found' },
  )
  assert.deepEqual(
    await library.softDeleteVersion({
      ...auth('viewer'),
      versionId: first.sha256,
    }),
    { ok: false, reason: 'invalid-input' },
  )
  const visible = await library.listVersions({
    ...auth('viewer'),
    itemId: created.item.id,
  })
  const withDeleted = await library.listVersions({
    ...auth('viewer'),
    itemId: created.item.id,
    includeDeleted: true,
  })
  assert.ok(visible.ok && withDeleted.ok)
  assert.equal(withDeleted.versions.length, visible.versions.length + 1)
  assert.equal(
    withDeleted.versions.find((entry) => entry.id === retry.version.id)
      ?.deletedAt,
    500,
  )
  assert.deepEqual(await deleteAudits(), afterDeleteAudits)
  // Held live-DB proof: callback rejection must undo both UPDATE and receipt.
  const liveVersionId = created.version.id
  for (const second of [10_000_001, 499]) {
    let reads = 0
    const losingAuthority = new PostgresLibrary(runtime, () =>
      reads++ === 0 ? 500 : second,
    )
    assert.deepEqual(
      await losingAuthority.softDeleteVersion({
        ...auth('owner'),
        versionId: liveVersionId,
      }),
      { ok: false, reason: 'unauthorized' },
    )
    assert.equal(
      (
        await admin`SELECT deleted_at FROM farm.library_versions WHERE id=${liveVersionId}::uuid`
      )[0]?.deleted_at,
      null,
    )
    assert.deepEqual(await deleteAudits(), afterDeleteAudits)
  }
  // Force the actual INSERT to fail after the UPDATE in this disposable fixture.
  await admin`CREATE FUNCTION farm.test_library_delete_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END; $$`
  try {
    await admin`CREATE TRIGGER test_library_delete_audit_failure BEFORE INSERT ON farm.library_version_delete_audit FOR EACH ROW EXECUTE FUNCTION farm.test_library_delete_audit_failure()`
    try {
      assert.deepEqual(
        await library.softDeleteVersion({
          ...auth('owner'),
          versionId: liveVersionId,
        }),
        { ok: false, reason: 'storage-unavailable' },
      )
      assert.equal(
        (
          await admin`SELECT deleted_at FROM farm.library_versions WHERE id=${liveVersionId}::uuid`
        )[0]?.deleted_at,
        null,
      )
      assert.deepEqual(await deleteAudits(), afterDeleteAudits)
    } finally {
      await admin`DROP TRIGGER test_library_delete_audit_failure ON farm.library_version_delete_audit`
    }
  } finally {
    await admin`DROP FUNCTION farm.test_library_delete_audit_failure()`
  }
  await assert.rejects(runtime`SELECT * FROM farm.library_version_delete_audit`)
  await assert.rejects(
    runtime`UPDATE farm.library_version_delete_audit SET actor_account_id='forged'`,
  )
  await assert.rejects(runtime`DELETE FROM farm.library_version_delete_audit`)
  await assert.rejects(runtime`TRUNCATE farm.library_version_delete_audit`)
  check('quota-and-soft-delete-atomic-audit-and-authority-rollback')

  // --- Search: filters combine, keyset paging survives inserts
  assert.ok(
    (
      await library.setSettings({
        ...auth('owner'),
        storageMode: 'connector',
        quotaBytes: 21_474_836_480,
      })
    ).ok,
  )
  const specs = [
    ['find-a', 'Voron 2.4', 0.4, 'PETG', 'OrcaSlicer'],
    ['find-b', 'Voron 2.4', 0.6, 'PLA', 'PrusaSlicer'],
    ['find-c', 'Ender 3', 0.4, 'PETG', 'PrusaSlicer'],
  ] as const
  const found: string[] = []
  for (const [title, model, nozzle, material, slicer] of specs) {
    const added = await library.addVersion({
      ...auth('operator'),
      version: version(sha(title), 7, {
        title,
        tags: [title === 'find-b' ? 'other' : 'shared'],
        originalName: title + '.gcode',
        metadata: {
          printerModel: model,
          slicer,
          tools: [{ nozzleDiameter: nozzle, filamentType: material }],
        },
      }),
    })
    assert.ok(added.ok)
    found.push(added.item.id)
  }
  const titles = async (search: Record<string, unknown>) => {
    const r = await library.searchItems({
      ...auth('viewer'),
      search: { ...search, title: 'find-' + ((search.title as string) ?? '') },
    })
    assert.ok(r.ok)
    return r.items.map((i) => i.title).sort()
  }
  assert.deepEqual(await titles({}), ['find-a', 'find-b', 'find-c'])
  assert.deepEqual(await titles({ printerModel: 'voron' }), [
    'find-a',
    'find-b',
  ])
  assert.deepEqual(await titles({ nozzle: 0.4 }), ['find-a', 'find-c'])
  assert.deepEqual(await titles({ material: 'petg' }), ['find-a', 'find-c'])
  assert.deepEqual(await titles({ slicer: 'prusa' }), ['find-b', 'find-c'])
  assert.deepEqual(await titles({ tag: 'SHARED' }), ['find-a', 'find-c'])
  assert.deepEqual(
    await titles({ printerModel: 'voron', material: 'petg', nozzle: 0.4 }),
    ['find-a'],
  )
  const pageOne = await library.searchItems({
    ...auth('viewer'),
    search: { title: 'find-' },
    limit: 2,
  })
  assert.ok(pageOne.ok && pageOne.next !== null)
  const editedPageItem = pageOne.items[0]
  assert.ok(editedPageItem)
  const editedPageMetadata = await library.updateItemMetadata({
    ...auth('owner'),
    itemId: editedPageItem.id,
    metadata: { expectedMetadataRevision: 0, tags: ['page-edit'] },
  })
  assert.ok(editedPageMetadata.ok)
  assert.equal(editedPageMetadata.item.createdAt, editedPageItem.createdAt)
  const editedPageSearch = await library.searchItems({
    ...auth('viewer'),
    search: { tag: 'PAGE-EDIT' },
  })
  assert.ok(editedPageSearch.ok)
  assert.deepEqual(
    editedPageSearch.items.map((item) => item.id),
    [editedPageItem.id],
  )
  assert.ok(
    (
      await library.addVersion({
        ...auth('operator'),
        version: version(sha('find-late'), 7, {
          title: 'find-late',
          originalName: 'late.gcode',
        }),
      })
    ).ok,
  )
  const pageTwo = await library.searchItems({
    ...auth('viewer'),
    search: { title: 'find-' },
    limit: 2,
    after: pageOne.next,
  })
  assert.ok(pageTwo.ok)
  const seen = [...pageOne.items, ...pageTwo.items].map((i) => i.id)
  assert.equal(new Set(seen).size, seen.length, 'No item is repeated')
  for (const id of found) assert.ok(seen.includes(id), 'No item is skipped')
  assert.deepEqual(
    await library.searchItems({ ...auth('stranger'), search: {} }),
    { ok: false, reason: 'forbidden' },
  )
  const foundVersions = await library.listVersions({
    ...auth('viewer'),
    itemId: found[0]!,
  })
  assert.ok(foundVersions.ok && foundVersions.versions[0])
  const detail = await library.getVersion({
    ...auth('viewer'),
    versionId: foundVersions.versions[0].id,
  })
  assert.ok(detail.ok)
  assert.equal(detail.version.id, foundVersions.versions[0].id)
  assert.equal(detail.item.id, found[0])
  assert.deepEqual(
    await library.getVersion({
      ...auth('stranger'),
      versionId: foundVersions.versions[0].id,
    }),
    { ok: false, reason: 'forbidden' },
  )
  check('search-filters-and-stable-paging')

  // --- Tag suggestions: farm scope, visible items, literal prefix, bounded order
  const suggestionSpecs: [string, string[]][] = [
    ['suggest-a', ['PLA', 'pla', 'PLASTIC']],
    ['suggest-b', ['PLA']],
    ['suggest-c', ['%wild', '_under', 'a%b']],
    ['suggest-gone', ['sumido']],
    [
      'suggest-bulk',
      Array.from(
        { length: 25 },
        (_, i) => `bulk-${String(i).padStart(2, '0')}`,
      ),
    ],
  ]
  const suggestionItems = new Map<string, { versionId: string }>()
  for (const [title, tags] of suggestionSpecs) {
    const added = await library.addVersion({
      ...auth('operator'),
      version: version(sha(title), 7, {
        title,
        tags,
        originalName: title + '.gcode',
      }),
    })
    assert.ok(added.ok)
    suggestionItems.set(title, { versionId: added.version.id })
  }
  // A visible item in another farm. The same query shape finds it there, so
  // the farm scope is what keeps it out of this farm's answer.
  const otherItemId = randomUUID()
  const otherHash = sha('other-farm-item')
  await admin`INSERT INTO farm.library_items (id, farm_id, title, tags, created_by, created_at)
    VALUES (${otherItemId}::uuid, ${otherFarm}::uuid, 'Other farm item', ARRAY['segredo'], ${people.owner}, 1)`
  await admin`INSERT INTO farm.library_blobs (farm_id, sha256, size_bytes, storage_location, agent_id, created_at)
    VALUES (${otherFarm}::uuid, ${otherHash}, 3, 'server', NULL, 1)`
  await admin`INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, agent_id, original_name, kind, plate_count, metadata, notes, uploaded_by, created_at)
    VALUES (${randomUUID()}::uuid, ${otherFarm}::uuid, ${otherItemId}::uuid, 1, ${otherHash}, 3, 'server', NULL, 'outro.gcode', 'gcode', 1, '{}'::jsonb, '', ${people.owner}, 1)`
  const otherFarmTags = await admin`
    SELECT tag FROM (
      SELECT DISTINCT g AS tag
      FROM farm.library_items i
      JOIN LATERAL (SELECT 1 FROM farm.library_versions v
        JOIN farm.library_blobs b ON b.farm_id=v.farm_id AND b.sha256=v.sha256 AND b.storage_location=v.storage_location AND b.location_agent_id=v.location_agent_id
        WHERE v.farm_id=i.farm_id AND v.item_id=i.id AND v.deleted_at IS NULL
        ORDER BY v.version_number DESC LIMIT 1) lv ON true
      CROSS JOIN LATERAL unnest(i.tags) g
      WHERE i.farm_id=${otherFarm}::uuid AND position(lower(${'segredo'}) in lower(g)) = 1
    ) s
    ORDER BY lower(s.tag) COLLATE "C", s.tag COLLATE "C"
    LIMIT ${50}`
  assert.deepEqual(
    otherFarmTags.map((row) => row.tag),
    ['segredo'],
    'the other farm item is visible in its own farm',
  )
  const filesBeforeSuggestions = await files()
  const auditCount = async () =>
    Number(
      (
        await admin`SELECT count(*)::int AS n FROM farm.library_item_metadata_audit WHERE farm_id = ${farm}::uuid`
      )[0]?.n,
    )
  const auditsBeforeSuggestions = await auditCount()
  const suggestions = await library.getTagSuggestions(auth('viewer'))
  assert.ok(suggestions.ok)
  assert.equal(suggestions.tags.length, 20, 'the default count is bounded')
  assert.equal(suggestions.tags[0], '%wild')
  assert.ok(
    !suggestions.tags.includes('segredo'),
    "another farm's tag never leaks",
  )
  // The prefix is literal text from the beginning, and the stored casing stays.
  for (const [prefix, expected] of [
    ['pl', ['PLA', 'pla', 'PLASTIC']],
    ['PLA', ['PLA', 'pla', 'PLASTIC']],
    ['%', ['%wild']],
    ['_', ['_under']],
    ['a%', ['a%b']],
    ['z', []],
  ] as const) {
    const prefixed = await library.getTagSuggestions({
      ...auth('viewer'),
      prefix,
    })
    assert.ok(prefixed.ok)
    assert.deepEqual(prefixed.tags, expected, `prefix ${prefix}`)
  }
  const repeated = await library.getTagSuggestions({
    ...auth('viewer'),
    prefix: 'PLA',
  })
  assert.ok(repeated.ok)
  assert.equal(
    repeated.tags.filter((tag) => tag === 'PLA').length,
    1,
    'the repeated tag is offered once',
  )
  // The bound is applied in SQL.
  const single = await library.getTagSuggestions({
    ...auth('viewer'),
    limit: 1,
  })
  assert.ok(single.ok)
  assert.equal(single.tags.length, 1)
  const wider = await library.getTagSuggestions({
    ...auth('viewer'),
    limit: 50,
  })
  assert.ok(wider.ok)
  assert.ok(wider.tags.length > 20)
  assert.ok(wider.tags.includes('sumido'))
  for (const limit of [0, 51, 1.5])
    assert.deepEqual(
      await library.getTagSuggestions({ ...auth('viewer'), limit }),
      { ok: false, reason: 'invalid-input' },
    )
  assert.deepEqual(
    await library.getTagSuggestions({
      ...auth('viewer'),
      prefix: 'x'.repeat(65),
    }),
    { ok: false, reason: 'invalid-input' },
  )
  // An item whose versions are all deleted suggests nothing.
  const gone = suggestionItems.get('suggest-gone')!
  const deletedGone = await library.softDeleteVersion({
    ...auth('owner'),
    versionId: gone.versionId,
  })
  assert.ok(deletedGone.ok)
  const afterDelete = await library.getTagSuggestions({
    ...auth('viewer'),
    limit: 50,
  })
  assert.ok(afterDelete.ok)
  assert.ok(
    !afterDelete.tags.includes('sumido'),
    'a deleted-only item suggests nothing',
  )
  assert.deepEqual(await library.getTagSuggestions(auth('stranger')), {
    ok: false,
    reason: 'forbidden',
  })
  assert.deepEqual(await library.getTagSuggestions(auth('owner', otherFarm)), {
    ok: false,
    reason: 'forbidden',
  })
  assert.deepEqual(
    await files(),
    filesBeforeSuggestions,
    'the read stores no file bytes',
  )
  assert.equal(
    await auditCount(),
    auditsBeforeSuggestions,
    'the read writes no receipt',
  )
  check('tag-suggestions-farm-scope-prefix-and-bounds')

  // --- Least privilege and immutability in the database
  await assert.rejects(runtime`DELETE FROM farm.library_versions`)
  await assert.rejects(
    runtime`UPDATE farm.library_versions SET sha256 = ${sha('z')}`,
  )
  await assert.rejects(runtime`UPDATE farm.library_blobs SET size_bytes = 1`)
  await assert.rejects(admin`UPDATE farm.library_versions SET size_bytes = 1`)
  await assert.rejects(admin`TRUNCATE farm.library_blobs`)
  await assert.rejects(
    runtime`INSERT INTO farm.farms (id) VALUES (${randomUUID()}::uuid)`,
  )
  await assert.rejects(
    admin`INSERT INTO farm.library_versions (id, farm_id, item_id, version_number, sha256, size_bytes, storage_location, original_name, kind, uploaded_by, created_at)
      VALUES (${randomUUID()}::uuid, ${farm}::uuid, ${created.item.id}::uuid, 99, ${sha('nope')}, 1, 'server', 'a.gcode', 'gcode', 'x', 1)`,
    /foreign key/,
  )
  check('least-privilege-and-immutable-rows')
} finally {
  try {
    await runtime.end({ timeout: 3 })
  } finally {
    try {
      if (roleCreated) await admin`DROP ROLE ${admin(role)}`
    } finally {
      try {
        await admin.end({ timeout: 3 })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}
console.log(JSON.stringify({ result: 'passed', checks }))
