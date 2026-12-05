import { afterEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import {
  createFarmSnapshotSource,
  type RawPrinterObservation,
} from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type { CompleteFarmSnapshot } from '../../packages/connector/src/webrtc/farm-status-sender.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import { validatedStatusMessage } from '../../packages/connector/src/webrtc/readonly-session.ts'

const agentId = '11111111-1111-4111-8111-111111111111'
const refs = [
  {
    agentId,
    assignmentId: '22222222-2222-4222-8222-222222222222',
    printerKey: 'printer',
  },
]
const binding = {
  v: 1,
  purpose: 'read-only-rtc',
  transport_id: agentId,
  farm_id: agentId,
  agent_id: agentId,
  account_id: 'account',
  key_id: agentId,
  browser_public_key: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' },
  browser_thumbprint: 'test',
  connector_public_key_spki: 'test',
  connector_fingerprint: 'test',
  credential_jti: agentId,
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
} satisfies Parameters<
  ReturnType<typeof createFarmSnapshotSource>['open']
>[0]['binding']

function materials(evidence: boolean) {
  return Array.from({ length: 8 }, (_, slot) => ({
    slot: `ams:0:${slot}`,
    rfid: { tag: `TAG-${slot}`, sku: `SKU-${slot}` },
    ...(slot === 0
      ? {
          materialType: 'PLA',
          colorHex: 'AABBCCFF',
          remainingPercent: 75,
          active: true,
          filamentInlet: true,
          filamentDiameterMm: 1.75,
          filamentDensityGramsPerCm3: 1.24,
        }
      : {}),
    ...(evidence
      ? {
          rfidEvidence: {
            kind: 'observed' as const,
            identities: [
              { field: 'tray_uuid' as const, literal: 'a'.repeat(64) },
              { field: 'tag_uid' as const, literal: 'b'.repeat(64) },
              {
                field: 'CARD_UID' as const,
                literal: Array.from({ length: 32 }, () => 255),
                physicalHead: slot % 4,
              },
            ],
          },
        }
      : {}),
  }))
}

function observation(
  evidence: boolean,
  route: 'separate' | 'printer',
): RawPrinterObservation {
  const trays = materials(evidence)
  return {
    printerKey: 'printer',
    epoch: 1,
    receivedAtMonoMs: 1000,
    printer: {
      printerKey: 'printer',
      state: 'printing',
      progress: 0.25,
      observedAt: 1700000000000,
      statusMessage: 'Impressão em andamento',
      fans: { part: 50 },
      light: { chamber: true },
      ...(route === 'printer' ? { materials: trays } : {}),
    },
    fieldObservedAtMonoMs: {
      bambu: {
        state: 1000,
        progress: 1000,
        fans: 1000,
        light: 1000,
        ...(route === 'printer' ? { materials: 1000 } : {}),
      },
    },
    ...(route === 'separate'
      ? { materialsObservation: { materials: trays, observedAtMonoMs: 1000 } }
      : {}),
  }
}

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
  vi.useRealTimers()
})

function fixture(raw: RawPrinterObservation) {
  vi.useFakeTimers({ now: 1700000000000 })
  let now = 1000
  const source = createFarmSnapshotSource({
    assignmentRefs: refs,
    nowMono: () => now,
    controlsFor: () => ['pause'],
  })
  cleanup.push(source.close)
  source.observe(raw)
  const snapshots: CompleteFarmSnapshot[] = []
  const unavailable = vi.fn()
  const provider = source.open({
    binding,
    assignmentRefs: refs,
    deadlineMonoMs: 20000,
    signal: new AbortController().signal,
    onComplete: (value) => {
      snapshots.push(value)
    },
    onUnavailable: unavailable,
  })
  cleanup.push(provider.close)
  return {
    source,
    snapshots,
    unavailable,
    advance(ms: number) {
      now += ms
      vi.advanceTimersByTime(ms)
    },
  }
}

// Recreate the strict legacy material schema by removing only the new field.
const legacyMaterials = z.array(
  PrinterState.shape.materials.unwrap().element.omit({ rfidEvidence: true }),
)

test.each(['separate', 'printer'] as const)(
  'keeps bounded many-tray raw evidence local through %s input',
  (route) => {
    const raw = observation(true, route)
    const before = structuredClone(raw)
    const bytes = JSON.stringify(raw)
    const { source, snapshots, unavailable } = fixture(raw)
    expect(unavailable).not.toHaveBeenCalled()
    expect(snapshots).toHaveLength(1)
    const first = snapshots[0]!
    expect(first.printers[0]).toMatchObject({
      state: 'printing',
      progress: 0.25,
      statusMessage: 'Impressão em andamento',
      fans: { part: 50 },
      light: { chamber: true },
      controls: ['pause'],
    })
    expect(first.printers[0]!.materials).toStrictEqual(materials(false))
    expect(legacyMaterials.parse(first.printers[0]!.materials)).toStrictEqual(
      materials(false),
    )
    const message = validatedStatusMessage(
      { t: 'snapshot', seq: 1024, printers: first.printers },
      refs,
    )
    expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(message)).not.toContain('rfidEvidence')
    expect(Buffer.byteLength(JSON.stringify(raw))).toBeGreaterThan(2048)
    source.setInventory({ kind: 'observed', ageMs: 0, inventory: null })
    expect(snapshots).toHaveLength(2)
    expect(snapshots[1]).toStrictEqual(first)
    expect(raw).toStrictEqual(before)
    expect(JSON.stringify(raw)).toBe(bytes)
  },
)

test('keeps evidence-free snapshots identical and inventory updates independent', () => {
  const raw = observation(false, 'separate')
  const { source, snapshots, unavailable, advance } = fixture(raw)
  expect(snapshots[0]).toStrictEqual({
    assignmentRefs: refs,
    complete: true,
    capturedAtMonoMs: 1000,
    validUntilMonoMs: 6000,
    printers: [
      { ...raw.printer, materials: materials(false), controls: ['pause'] },
    ],
  })
  source.setInventory({
    kind: 'observed',
    ageMs: 0,
    inventory: {
      farmId: agentId,
      observedFrom: 1700000000000,
      observedThrough: 1700000000000,
      serviceId: '33333333-3333-4333-8333-333333333333',
      items: [],
    },
  })
  expect(snapshots.at(-1)!.printers).toStrictEqual(snapshots[0]!.printers)
  expect(snapshots.at(-1)!.inventory).toMatchObject({
    total: 0,
    spools: [],
    stale: false,
  })
  advance(5000)
  expect(unavailable).toHaveBeenCalledOnce()
  expect(raw.materialsObservation!.materials).toStrictEqual(materials(false))
})

test('omits evidence even when raw bytes fit the baseline packet', () => {
  const raw = observation(true, 'separate')
  const oneTray = {
    ...raw,
    materialsObservation: {
      observedAtMonoMs: 1000,
      materials: raw.materialsObservation!.materials.slice(0, 1),
    },
  }
  const { snapshots, unavailable } = fixture(oneTray)
  expect(unavailable).not.toHaveBeenCalled()
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0]!.printers[0]!.materials).toStrictEqual(
    materials(false).slice(0, 1),
  )
})

test('omits unavailable evidence and expires old materials while fresh status survives', () => {
  const raw = observation(false, 'separate')
  const trays = [
    {
      slot: 'tool:0',
      rfid: { tag: 'legacy', sku: 'SKU' },
      rfidEvidence: {
        kind: 'unavailable' as const,
        reason: 'malformed' as const,
      },
    },
  ]
  const original = {
    ...raw,
    materialsObservation: { materials: trays, observedAtMonoMs: 1000 },
  }
  const before = JSON.stringify(original)
  const { source, snapshots, unavailable, advance } = fixture(original)
  expect(snapshots[0]!.printers[0]!.materials).toStrictEqual([
    { slot: 'tool:0', rfid: { tag: 'legacy', sku: 'SKU' } },
  ])
  advance(4000)
  source.observe({
    ...original,
    receivedAtMonoMs: 5000,
    fieldObservedAtMonoMs: {
      bambu: { state: 5000, progress: 5000, fans: 5000, light: 5000 },
    },
  })
  advance(1000)
  expect(unavailable).not.toHaveBeenCalled()
  expect(snapshots.at(-1)!.printers[0]!.materials).toBeUndefined()
  expect(snapshots.at(-1)!.printers[0]).toMatchObject({
    state: 'printing',
    progress: 0.25,
    controls: ['pause'],
  })
  expect(JSON.stringify(original)).toBe(before)
})
