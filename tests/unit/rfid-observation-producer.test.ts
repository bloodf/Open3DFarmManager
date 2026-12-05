// SPDX-License-Identifier: AGPL-3.0-or-later
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as realDelay } from 'node:timers'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
    ping() {}
  },
}))
import { TelemetryQueue } from '../../packages/connector/src/cloud/queue.ts'
import { parseBambuBinding } from '../../packages/connector/src/bambu/configuration.ts'
import {
  createBambuRuntimeSubscription,
  type BambuRuntimeEvent,
} from '../../packages/connector/src/bambu/runtime.ts'
import { collectIntoQueue } from '../../packages/connector/src/runtime/collect.ts'
import {
  createFarmSnapshotSource,
  type RawPrinterObservation,
} from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import {
  createRfidObservationProducer,
  createRfidOfferProvider,
  type RfidReportObservation,
} from '../../packages/connector/src/runtime/rfid-offer-provider.ts'
import { createSpoolmanProvider } from '../../packages/connector/src/runtime/spoolman-provider.ts'
import type { CompleteFarmSnapshot } from '../../packages/connector/src/webrtc/farm-status-sender.ts'

type Socket = NonNullable<
  NonNullable<
    Parameters<typeof createSpoolmanProvider>[0]['transport']
  >['socket']
>
const { default: WebSocket } = await vi.importMock<{
  default: new (url: string) => ReturnType<Socket>
}>('ws')

const FARM = '11111111-1111-4111-8111-111111111111'
const SERVICE = '22222222-2222-4222-8222-222222222222'
const ASSIGNMENT = '33333333-3333-4333-8333-333333333333'
const ref = {
  assignmentId: ASSIGNMENT,
  agentId: FARM,
  printerKey: 'printer',
}
const LITERAL = '04AA9988776655'
const TRAY_UUID = 'AABBCCDDEEFF0011'
const rows = () =>
  Array.from({ length: 9 }, (_, i) => ({
    id: i + 1,
    archived: false,
    remaining_weight: 250,
    location: null,
    extra: {
      // The ninth spool carries both manufacturer identity fields.
      tag: JSON.stringify(
        i === 8 ? [LITERAL, TRAY_UUID] : `0411223344550${i + 1}`,
      ),
    },
    filament: {
      id: 1,
      name: `Azul ${i + 1}`,
      material: 'PLA',
      color_hex: '336699',
      extra: {},
    },
  }))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  if (vi.isFakeTimers()) expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

const report = (
  change: Partial<RfidReportObservation> = {},
): RfidReportObservation => ({
  printerKey: ref.printerKey,
  epoch: 1,
  observedAt: Date.now(),
  observedAtMonoMs: Date.now(),
  printerValidUntilMonoMs: Date.now() + 5000,
  materials: [
    {
      slot: 'ams:0:1',
      rfidEvidence: {
        kind: 'observed',
        identities: [{ field: 'tag_uid', literal: LITERAL }],
      },
    },
  ],
  moonrakerManaged: false,
  explicitSpoolId: null,
  ...change,
})

/** Bounded wait on real event-loop turns, for code fake timers cannot flush. */
async function until(ready: () => boolean) {
  for (let i = 0; i < 400 && !ready(); i++)
    await new Promise((resolve) => realDelay(resolve, 5))
}

/** The real Spoolman provider behind a trusted fake transport. */
async function spoolmanSource(
  inventory = rows(),
  now: () => number = () => Date.now(),
) {
  const abort = new AbortController()
  const socket = new WebSocket('ws://unused')
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(JSON.stringify(inventory), {
        headers: { 'content-type': 'application/json' },
      }),
  )
  const actual = createSpoolmanProvider({
    config: {
      origin: 'http://spoolman.local:8000',
      farmId: FARM,
      serviceId: SERVICE,
      limit: 200,
    },
    signal: abort.signal,
    transport: { fetch: fetcher, socket: () => socket, now },
  })
  cleanups.push(async () => {
    abort.abort()
    await actual.done
  })
  socket.emit('open')
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  else await until(() => actual.snapshot().kind === 'observed')
  return { actual, socket, fetcher }
}

async function composition(inventory = rows()) {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  const { actual, socket, fetcher } = await spoolmanSource(inventory)
  const cancel = new AbortController()
  const provider = createRfidOfferProvider({
    farmId: FARM,
    serviceId: SERVICE,
    source: actual,
    assignmentRefs: [ref],
    signal: cancel.signal,
    nowMono: () => Date.now(),
  })
  cleanups.push(() => provider.close())
  return {
    actual,
    socket,
    fetcher,
    cancel,
    provider,
    producer: createRfidObservationProducer({
      refs: [ref],
      callbacks: provider.callbacks(),
    }),
  }
}

it('observes one fresh literal report once and keeps one proposal for it', async () => {
  const f = await composition()
  f.producer.report(report())
  const first = f.provider.snapshot()
  expect(first).toHaveLength(1)
  expect(first[0]!.result).toMatchObject({
    scope: { farmId: FARM, ...ref },
    serviceId: SERVICE,
    slot: 'ams:0:1',
    spoolId: 9,
    evidence: [{ field: 'tag_uid', literal: LITERAL, canonical: [LITERAL] }],
  })
  expect(first[0]!.row.spoolId).toBe(9)
  // The same current evidence is one observation, not a second proposal.
  f.producer.report(report())
  expect(f.provider.snapshot()).toHaveLength(1)
  expect(f.provider.snapshot()[0]!.offerId).toBe(first[0]!.offerId)
  // A changed literal is a different observation with its own identity.
  f.producer.report(
    report({
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: {
            kind: 'observed',
            identities: [{ field: 'tag_uid', literal: '04112233445501' }],
          },
        },
      ],
    }),
  )
  const changed = f.provider.snapshot()
  expect(changed).toHaveLength(1)
  expect(changed[0]!.offerId).not.toBe(first[0]!.offerId)
  expect(changed[0]!.result.spoolId).toBe(1)
  expect(f.fetcher).toHaveBeenCalledTimes(1)
})

it('binds the local view to the provider generation and closes with it', async () => {
  const f = await composition()
  const view = f.provider.view()
  f.producer.report(report())
  const proposal = f.provider.snapshot()[0]!
  expect(view.generation).toBe(proposal.result.viewGeneration)
  expect(view.isCurrent()).toBe(true)
  f.provider.close()
  expect(view.isCurrent()).toBe(false)
  expect(view.snapshot()).toEqual([])
})

it('drops a foreign printer and resets a retired printer epoch', async () => {
  const f = await composition()
  f.producer.report(report({ printerKey: 'other' }))
  expect(f.provider.snapshot()).toEqual([])
  f.producer.report(report())
  expect(f.provider.snapshot()).toHaveLength(1)
  // The printer epoch ended: its evidence is retired, and a report that still
  // claims the retired epoch is refused.
  f.producer.unavailable(ref.printerKey, 1)
  expect(f.provider.snapshot()).toEqual([])
  f.producer.report(report())
  expect(f.provider.snapshot()).toEqual([])
  // A foreign printer never retires an admitted one.
  f.producer.report(report({ epoch: 2 }))
  expect(f.provider.snapshot()).toHaveLength(1)
  f.producer.unavailable('other', 9)
  expect(f.provider.snapshot()).toHaveLength(1)
  f.producer.unavailable(ref.printerKey, 2)
  expect(f.provider.snapshot()).toEqual([])
})

it('refuses a report whose own evidence is unusable or Moonraker-managed', async () => {
  const f = await composition()
  f.producer.report(
    report({
      materials: [
        {
          slot: 'ams:0:1',
          rfidEvidence: { kind: 'unavailable', reason: 'oversized' },
        },
      ],
    }),
  )
  expect(f.provider.snapshot()).toEqual([])
  f.producer.report(report({ moonrakerManaged: true }))
  expect(f.provider.snapshot()).toEqual([])
  f.producer.report(report())
  expect(f.provider.snapshot()).toHaveLength(1)
})

type RuntimePeer = Parameters<
  NonNullable<Parameters<typeof createBambuRuntimeSubscription>[0]['transport']>
>[0]

const amsReport = {
  gcode_state: 'RUNNING',
  mc_percent: 42,
  ams: {
    ams: [
      {
        id: 0,
        tray: [
          {
            id: 1,
            tray_type: 'PLA',
            tray_color: 'FF0000FF',
            tray_uuid: 'AABBCCDDEEFF0011',
            tag_uid: LITERAL,
          },
        ],
      },
    ],
  },
}

async function withBambuRuntime(
  run: (input: {
    peer: RuntimePeer
    report: (print: object) => void
    events: BambuRuntimeEvent[]
  }) => Promise<void> | void,
) {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  const dir = mkdtempSync(join(tmpdir(), 'rfid-bambu-runtime-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const credentialFile = join(dir, 'credential.json')
  writeFileSync(credentialFile, JSON.stringify({ accessCode: 'synthetic' }))
  chmodSync(credentialFile, 0o600)
  const events: BambuRuntimeEvent[] = []
  let peer: RuntimePeer | undefined
  let finish = () => {}
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const sub = createBambuRuntimeSubscription({
    binding: parseBambuBinding({
      printerKey: ref.printerKey,
      serial: 'SYNTHETIC',
      host: '127.0.0.1',
      port: 8883,
      credentialFile,
      pinSha256: 'a'.repeat(64),
      allowedEndpoints: [{ host: '127.0.0.1', port: 8883 }],
    }),
    signal: new AbortController().signal,
    staleAfterMs: 5000,
    onEvent: (event) => {
      events.push(event)
    },
    transport: (options) => {
      peer = options
      options.signal.addEventListener('abort', finish, { once: true })
      return { done, close: async () => finish() }
    },
  })
  try {
    const connected = peer
    if (!connected) throw new Error('Expected the Bambu transport to start')
    connected.onConnection('connected')
    await run({
      peer: connected,
      report: (print) =>
        connected.onReport(Buffer.from(JSON.stringify({ print }))),
      events,
    })
  } finally {
    sub.close()
    await sub.done
  }
}

it('reports only the evidence its own report carried, never a retained slot', () =>
  withBambuRuntime(({ report: send, events }) => {
    send(amsReport)
    const first = events.at(-1)
    expect(first?.kind).toBe('snapshot')
    if (first?.kind !== 'snapshot') throw new Error('Expected a snapshot')
    expect(first.rfidReport?.materials).toEqual([
      {
        slot: 'ams:0:1',
        rfidEvidence: {
          kind: 'observed',
          identities: [
            { field: 'tray_uuid', literal: 'AABBCCDDEEFF0011' },
            { field: 'tag_uid', literal: LITERAL },
          ],
        },
      },
    ])
    expect(first.rfidReport!.validUntilMonoMs).toBe(
      first.rfidReport!.observedAtMonoMs + 5000,
    )
    // This report says nothing about slots: the merged printer state still
    // holds the earlier tray, and it must not be re-reported as current.
    send({ gcode_state: 'RUNNING', mc_percent: 50 })
    const second = events.at(-1)
    if (second?.kind !== 'snapshot') throw new Error('Expected a snapshot')
    expect(second.rfidReport).toBeUndefined()
    expect(
      second.printer.materials?.some((material) => 'rfidEvidence' in material),
    ).toBe(true)
    // A report that clears the slot reports it without evidence.
    send({
      gcode_state: 'RUNNING',
      ams: { ams: [{ id: 0, tray: [{ id: 1 }] }] },
    })
    const third = events.at(-1)
    if (third?.kind !== 'snapshot') throw new Error('Expected a snapshot')
    expect(third.rfidReport?.materials).toEqual([{ slot: 'ams:0:1' }])
  }))

it('carries the actual collector report into the producer and keeps public status stripped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rfid-collector-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const credentialFile = join(dir, 'credential.json')
  writeFileSync(credentialFile, JSON.stringify({ accessCode: 'synthetic' }))
  chmodSync(credentialFile, 0o600)
  const queue = new TelemetryQueue(
    join(dir, 'telemetry'),
    Date.now(),
    {},
    {
      beforeRecovery: () => undefined,
    },
  )
  cleanups.push(() => queue.close())
  const abort = new AbortController()
  const observed: RfidReportObservation[] = []
  const retired: { printerKey: string; epoch: number }[] = []
  const raw: RawPrinterObservation[] = []
  let peer: RuntimePeer | undefined
  let finish = () => {}
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const collecting = collectIntoQueue({
    config: {
      version: 3,
      allowedOrigins: [],
      printers: [],
      limits: {
        maxMessageBytes: 256 * 1024,
        connectTimeoutMs: 5000,
        requestTimeoutMs: 5000,
        staleAfterMs: 30_000,
        reconnectMinMs: 1000,
        reconnectMaxMs: 30_000,
      },
      bambu: {
        printers: [
          {
            printerKey: ref.printerKey,
            serial: 'SYNTHETIC',
            host: '127.0.0.1',
            port: 8883,
            control: false,
            ftpsPort: 990,
            credentialFile,
            pinSha256: 'a'.repeat(64),
            allowedEndpoints: [{ host: '127.0.0.1', port: 8883 }],
          },
        ],
      },
    },
    bambuTransport: (options) => {
      peer = options
      options.signal.addEventListener('abort', finish, { once: true })
      return { done, close: async () => finish() }
    },
    queue,
    signal: abort.signal,
    onDiagnostic: () => {},
    onRawObservation: (value) => raw.push(value),
    onRfidObservation: (value) => observed.push(value),
    onRfidUnavailable: (value) => retired.push(value),
  })
  cleanups.push(async () => {
    abort.abort()
    finish()
    await collecting.catch(() => {})
  })
  await until(() => peer !== undefined)
  const connected = peer
  if (!connected) throw new Error('Expected the Bambu transport to start')
  connected.onConnection('connected')
  connected.onReport(Buffer.from(JSON.stringify({ print: amsReport })))
  await until(() => observed.length > 0)

  // The actual collector reports the fresh literal evidence of that report.
  expect(observed).toHaveLength(1)
  const emitted = observed[0]!
  expect(emitted).toMatchObject({
    printerKey: ref.printerKey,
    moonrakerManaged: false,
    explicitSpoolId: null,
  })
  expect(Number.isSafeInteger(emitted.epoch)).toBe(true)
  expect(emitted.epoch).toBeGreaterThanOrEqual(1)
  expect(emitted.materials).toEqual([
    {
      slot: 'ams:0:1',
      rfidEvidence: {
        kind: 'observed',
        identities: [
          { field: 'tray_uuid', literal: 'AABBCCDDEEFF0011' },
          { field: 'tag_uid', literal: LITERAL },
        ],
      },
    },
  ])
  expect(emitted.printerValidUntilMonoMs).toBeLessThanOrEqual(
    emitted.observedAtMonoMs + 5000,
  )

  // The producer resolves it against the real inventory of its own service,
  // on the monotonic clock the collector and the real provider both use.
  const { actual } = await spoolmanSource(rows(), () => performance.now())
  const cancel = new AbortController()
  const provider = createRfidOfferProvider({
    farmId: FARM,
    serviceId: SERVICE,
    source: actual,
    assignmentRefs: [ref],
    signal: cancel.signal,
  })
  cleanups.push(() => provider.close())
  const producer = createRfidObservationProducer({
    refs: [ref],
    callbacks: provider.callbacks(),
  })
  producer.report(emitted)
  const proposals = provider.snapshot()
  expect(proposals).toHaveLength(1)
  expect(proposals[0]!.result.spoolId).toBe(9)
  expect(proposals[0]!.result.scope).toEqual({ farmId: FARM, ...ref })

  // The same report reached the raw private path with its evidence, and the
  // public read-only status still carries none of it.
  expect(raw).toHaveLength(1)
  expect(JSON.stringify(raw[0]!.printer.materials)).toContain('rfidEvidence')
  const snapshots: CompleteFarmSnapshot[] = []
  const source = createFarmSnapshotSource({
    assignmentRefs: [ref],
    nowMono: () => performance.now(),
  })
  cleanups.push(source.close)
  source.observe(raw[0]!)
  const opened = source.open({
    binding: {
      v: 1,
      purpose: 'read-only-rtc',
      transport_id: FARM,
      farm_id: FARM,
      agent_id: FARM,
      account_id: 'account',
      key_id: FARM,
      browser_public_key: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' },
      browser_thumbprint: 'test',
      connector_public_key_spki: 'test',
      connector_fingerprint: 'test',
      credential_jti: FARM,
      origin: 'https://farm.example',
      audience: 'test',
      browser_nonce: 'test',
      connector_nonce: 'test',
      issued_at: 0,
      expires_at: 10000,
      commands_enabled: false,
      offer_sha256: 'test',
      answer_sha256: 'test',
      browser_dtls: 'test',
      connector_dtls: 'test',
    },
    assignmentRefs: [ref],
    deadlineMonoMs: Date.now() + 20000,
    signal: new AbortController().signal,
    onComplete: (value) => {
      snapshots.push(value)
    },
    onUnavailable: () => {},
  })
  cleanups.push(opened.close)
  expect(snapshots).toHaveLength(1)
  const published = snapshots[0]!.printers[0]!
  // The legacy observed `rfid` field stays; the raw literal evidence does not.
  expect(published.materials).toEqual([
    {
      slot: 'ams:0:1',
      materialType: 'PLA',
      colorHex: 'FF0000FF',
      rfid: { tag: TRAY_UUID },
    },
  ])
  expect(JSON.stringify(snapshots[0])).not.toContain('rfidEvidence')
  expect(JSON.stringify(snapshots[0])).not.toContain(LITERAL)

  // A disconnect retires that printer epoch for the producer. Every earlier
  // unavailable transition of this collector retired its own epoch too.
  connected.onConnection('disconnected')
  expect(retired.length).toBeGreaterThanOrEqual(1)
  expect(retired.every((value) => value.printerKey === ref.printerKey)).toBe(
    true,
  )
  const ended = retired.at(-1)!
  expect(ended.epoch).toBeGreaterThanOrEqual(emitted.epoch)
  producer.unavailable(ref.printerKey, ended.epoch)
  expect(provider.snapshot()).toEqual([])
})
