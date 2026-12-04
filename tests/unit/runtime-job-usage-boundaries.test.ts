import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { FilamentUsage } from '@open3dfarmmanager/farm-protocol'
import { moonrakerFilamentUsage } from '../../packages/connector/src/runtime/job-filament-usage.ts'
import { createFarmSnapshotSource } from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type { RawPrinterObservation } from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type {
  FarmSnapshotProvider,
  CompleteFarmSnapshot,
} from '../../packages/connector/src/webrtc/farm-status-sender.ts'

type Material = NonNullable<
  Parameters<typeof moonrakerFilamentUsage>[1]
>[number]

type PrintState = NonNullable<
  RawPrinterObservation['status']
>['print_stats']['state']

const spool = (slot: string, extra: Partial<Material> = {}): Material =>
  ({
    slot,
    filamentDiameterMm: 1.75,
    filamentDensityGramsPerCm3: 1.24,
    ...extra,
  }) as Material

describe('moonraker filament usage identity boundaries', () => {
  it('falls back to the only spool when the printer reports no active one', () => {
    // A printer that never flags an active spool still has exactly one spool.
    expect(
      moonrakerFilamentUsage(100, [spool('external', { active: false })]),
    ).toEqual({
      tool: 'external',
      millimetres: 100,
      grams: expect.closeTo(0.298254952550181, 10),
    })
    // An absent `active` flag is the same observation as an inactive one.
    expect(moonrakerFilamentUsage(100, [spool('external')])).toEqual(
      moonrakerFilamentUsage(100, [spool('external', { active: false })]),
    )
  })

  it('uses the single active spool and never borrows a sibling spool properties', () => {
    const usage = moonrakerFilamentUsage(100, [
      spool('idle', { active: false }),
      spool('loaded', { active: true }),
    ])
    expect(usage.tool).toBe('loaded')
    expect(usage.millimetres).toBe(100)
    expect(usage.grams).toBeCloseTo(0.298254952550181, 10)
  })

  it('keeps the spool identity when the mass cannot be derived', () => {
    // Diameter without density (or the other way round) leaves the mass
    // unknown, but the tool that ran the job is still known.
    const usage = moonrakerFilamentUsage(100, [
      {
        slot: 'external',
        active: true,
        filamentDiameterMm: 1.75,
      } as Material,
    ])
    expect(usage).toEqual({ tool: 'external', millimetres: 100 })
    expect('grams' in usage).toBe(false)
  })

  it('reports no spool identity when several spools are loaded', () => {
    const usage = moonrakerFilamentUsage(100, [
      spool('a', { active: false }),
      spool('b', { active: false }),
    ])
    expect(usage).toEqual({ tool: 'unknown', millimetres: 100 })
    expect('grams' in usage).toBe(false)
  })

  it('reports no spool identity when the observed list is empty', () => {
    expect(moonrakerFilamentUsage(100, [])).toEqual({
      tool: 'unknown',
      millimetres: 100,
    })
  })

  it('treats a blank slot as no identity instead of an empty tool', () => {
    // `PrinterState` accepts an empty slot to mean "no tool identified".
    // An empty tool name breaks the `FilamentUsage` contract and would drop
    // the whole farm snapshot, so the usage keeps the unknown identity.
    const usage = moonrakerFilamentUsage(100, [spool('', { active: true })])
    expect(usage.tool).toBe('unknown')
    expect(usage.tool.length).toBeGreaterThan(0)
    expect(FilamentUsage.safeParse(usage).success).toBe(true)
  })
})

/**
 * A Moonraker printer observed through the farm snapshot source. Only the
 * source's own bookkeeping is exercised: no network, no server and no printer.
 */
function moonrakerFixture() {
  const agentId = randomUUID()
  const refs = [
    { assignmentId: randomUUID(), agentId, printerKey: 'printer-1' },
  ]
  let now = 100
  const source = createFarmSnapshotSource({
    assignmentRefs: refs,
    nowMono: () => now,
  })
  const received: CompleteFarmSnapshot[] = []
  let unavailable = 0
  const binding: Parameters<FarmSnapshotProvider>[0]['binding'] = {
    v: 1,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: agentId,
    account_id: 'account',
    key_id: randomUUID(),
    browser_public_key: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' },
    browser_thumbprint: 'test',
    connector_public_key_spki: 'test',
    connector_fingerprint: 'test',
    credential_jti: randomUUID(),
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
  }
  const controller = new AbortController()
  let handle: ReturnType<typeof source.open> | undefined
  function open() {
    handle = source.open({
      binding,
      deadlineMonoMs: 100_000,
      assignmentRefs: refs,
      signal: controller.signal,
      onComplete(value) {
        received.push(value)
      },
      onUnavailable() {
        unavailable++
      },
    })
  }
  function observe(options: {
    state?: 'idle' | 'printing'
    printState?: PrintState
    filamentUsedMillimetres?: number
    endedAt?: number
    materials?: readonly Material[]
  }) {
    const mono = now
    source.observe({
      printerKey: 'printer-1',
      epoch: 1,
      printer: {
        printerKey: 'printer-1',
        state: options.state ?? 'idle',
        progress: options.state === 'printing' ? 0.2 : 1,
        observedAt: options.endedAt ?? 10,
      },
      status: {
        webhooks: { state: 'ready' },
        print_stats: {
          state: options.printState ?? 'complete',
          ...(options.filamentUsedMillimetres === undefined
            ? {}
            : { filament_used: options.filamentUsedMillimetres }),
        },
        virtual_sdcard: { progress: 1 },
      },
      fieldObservedAtMonoMs: {
        webhooks: mono,
        printState: mono,
        progress: mono,
      },
      receivedAtMonoMs: mono,
      ...(options.materials
        ? {
            materialsObservation: {
              materials: options.materials as never,
              observedAtMonoMs: mono,
            },
          }
        : {}),
    })
  }
  return {
    source,
    received,
    open,
    observe,
    lastJob: () => received.at(-1)?.printers[0]?.lastJob,
    unavailable: () => unavailable,
    advance(amount: number) {
      now += amount
    },
    close() {
      controller.abort()
      handle?.close()
      source.close()
    },
  }
}

describe('per-job usage transitions', () => {
  it('reports the finished job usage against the spool that ran it', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('external', { active: true })],
      })
      f.open()
      expect(f.unavailable()).toBe(0)
      expect(f.lastJob()?.filamentUsage).toEqual([
        {
          tool: 'external',
          millimetres: 42.25,
          grams: expect.closeTo(0.12601271745245146, 10),
        },
      ])
    } finally {
      f.close()
    }
  })

  it('keeps the job length without a spool identity when the spool is unknown', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('a', { active: true }), spool('b', { active: true })],
      })
      f.open()
      expect(f.unavailable()).toBe(0)
      expect(f.lastJob()?.filamentUsage).toEqual([
        { tool: 'unknown', millimetres: 42.25 },
      ])
    } finally {
      f.close()
    }
  })

  it('publishes the snapshot when the observed slot identifies no tool', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('', { active: true })],
      })
      f.open()
      // A blank slot must never cost the farm its live snapshot.
      expect(f.unavailable()).toBe(0)
      expect(f.received.length).toBe(1)
      expect(f.lastJob()?.filamentUsage).toEqual([
        {
          tool: 'unknown',
          millimetres: 42.25,
          grams: expect.closeTo(0.12601271745245146, 10),
        },
      ])
    } finally {
      f.close()
    }
  })

  it('clears the finished job usage while the next job runs', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('external', { active: true })],
      })
      f.open()
      expect(f.lastJob()?.filamentUsage).toHaveLength(1)

      f.advance(100)
      f.observe({ state: 'printing', printState: 'printing', endedAt: 20 })
      expect(f.lastJob()).toBeUndefined()
    } finally {
      f.close()
    }
  })

  it('replaces the usage with the next finished job', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('external', { active: true })],
      })
      f.open()

      f.advance(100)
      f.observe({ state: 'printing', printState: 'printing', endedAt: 20 })
      f.advance(100)
      f.observe({
        filamentUsedMillimetres: 8.5,
        endedAt: 30,
        materials: [spool('external', { active: true })],
      })
      expect(f.lastJob()?.filamentUsage).toEqual([
        {
          tool: 'external',
          millimetres: 8.5,
          grams: expect.closeTo(0.025351670966765383, 10),
        },
      ])
      expect(f.lastJob()?.endedAt).toBe(30)
    } finally {
      f.close()
    }
  })
})

describe('terminal job deduplication', () => {
  it('keeps the first end time and usage of a re-observed terminal job', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('external', { active: true })],
      })
      f.open()
      const finished = f.lastJob()

      // Moonraker keeps reporting the terminal state until the next print.
      f.advance(100)
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 999,
        materials: [spool('external', { active: true })],
      })
      expect(f.lastJob()).toEqual(finished)
      expect(f.lastJob()?.endedAt).toBe(10)
      expect(f.lastJob()?.filamentUsage).toHaveLength(1)
    } finally {
      f.close()
    }
  })

  it('records a different terminal job as a new one', () => {
    const f = moonrakerFixture()
    try {
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 10,
        materials: [spool('external', { active: true })],
      })
      f.open()

      f.advance(100)
      f.observe({ state: 'printing', printState: 'printing', endedAt: 20 })
      f.advance(100)
      f.observe({
        filamentUsedMillimetres: 42.25,
        endedAt: 30,
        materials: [spool('external', { active: true })],
      })
      expect(f.lastJob()?.endedAt).toBe(30)
    } finally {
      f.close()
    }
  })
})
