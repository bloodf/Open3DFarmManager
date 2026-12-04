// SPDX-License-Identifier: MIT
/**
 * Boundary regression coverage for the bounded Connector telemetry heartbeat
 * (`packages/connector/src/runtime/heartbeat.ts`).
 *
 * Covered boundaries: observation-time validity, bounded projection, unknown
 * (missing) observations and cancellation of the heartbeat runtime.
 *
 * Every dependency is in-process and fake: the link-health registry is a pure
 * module and the heartbeat timer is driven by vitest fake timers. No server,
 * browser, printer or external service is involved.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  createConnectorHeartbeat,
  encodeConnectorHeartbeat,
  type ConnectorHeartbeat,
} from '../../packages/connector/src/runtime/heartbeat.ts'
import {
  createLinkHealthRegistry,
  LINK_HEALTH_MAX_PRINTERS,
  type LinkHealthRegistry,
  type PrinterLinkHealth,
} from '../../packages/connector/src/runtime/link-health.ts'

afterEach(() => {
  vi.useRealTimers()
})

const observedHeartbeat: ConnectorHeartbeat = {
  t: 'connector-heartbeat',
  connectorVersion: '0.0.1-test',
  protocolRevision: 1,
  uptimeMs: 1_000,
  queueBacklog: 0,
  storage: 'ok',
  rtcScope: 'loopback',
  printers: [],
  observedAt: 1_000,
}

/** In-process registry fake that always projects the same printer rows. */
function fixedRegistry(
  printers: readonly PrinterLinkHealth[],
): LinkHealthRegistry {
  return {
    ensure() {},
    setLinkState() {},
    recordSuccess() {},
    recordFailure() {},
    recordReconnect() {},
    snapshot: () => ({ printers }),
    close() {},
  }
}

describe('connector heartbeat observation time', () => {
  test('refuses a heartbeat whose observation time is not a usable timestamp', () => {
    // A missing observation time must be rejected, never serialised as null
    // or silently dropped from the frame.
    expect(() =>
      encodeConnectorHeartbeat({
        ...observedHeartbeat,
        observedAt: Number.NaN,
      }),
    ).toThrow(/Invalid connector heartbeat/)
    expect(() =>
      encodeConnectorHeartbeat({
        ...observedHeartbeat,
        observedAt: undefined as unknown as number,
      }),
    ).toThrow(/Invalid connector heartbeat/)
    expect(() =>
      encodeConnectorHeartbeat({ ...observedHeartbeat, observedAt: -1 }),
    ).toThrow(/Invalid connector heartbeat/)
  })

  test('keeps the observation time on the wire', () => {
    const wire = JSON.parse(encodeConnectorHeartbeat(observedHeartbeat))
    expect(wire.observedAt).toBe(1_000)
  })
})

describe('connector heartbeat runtime projection', () => {
  test('never hands out a snapshot the encoder would reject', () => {
    const links = createLinkHealthRegistry({ now: () => 0 })
    // The farm-protocol telemetry vocabulary spells the healthy storage state
    // "healthy" and also allows a disabled rtc scope; neither is encodable by
    // the heartbeat frame, so the projection must refuse it instead of
    // returning a snapshot that fails later at encode time.
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 0,
      storage: () => 'healthy' as unknown as 'ok',
      rtcScope: () => 'disabled' as unknown as 'lan',
    })
    expect(() => beat.snapshot()).toThrow(/Invalid connector heartbeat/)
    expect(() => beat.statusSnapshot()).toThrow(/Invalid connector heartbeat/)
    expect(() => beat.encode()).toThrow(/Invalid connector heartbeat/)
    beat.close()
    links.close()
  })

  test('rejects an observation beyond the safe-integer uptime range', () => {
    const links = createLinkHealthRegistry({ now: () => 0 })
    const beat = createConnectorHeartbeat({ links, startedAt: 0, now: () => 0 })
    expect(() => beat.snapshot(Number.MAX_SAFE_INTEGER + 2)).toThrow(
      /Invalid connector heartbeat/,
    )
    expect(() => beat.statusSnapshot(Number.MAX_SAFE_INTEGER + 2)).toThrow(
      /Invalid connector heartbeat/,
    )
    expect(() => beat.encode(Number.MAX_SAFE_INTEGER + 2)).toThrow(
      /Invalid connector heartbeat/,
    )
    beat.close()
    links.close()
  })

  test('accepts the largest observation that still yields a safe uptime', () => {
    const links = createLinkHealthRegistry({ now: () => 0 })
    const beat = createConnectorHeartbeat({ links, startedAt: 0, now: () => 0 })
    const atLimit = beat.snapshot(Number.MAX_SAFE_INTEGER)
    expect(atLimit.uptimeMs).toBe(Number.MAX_SAFE_INTEGER)
    expect(() => beat.encode(Number.MAX_SAFE_INTEGER)).not.toThrow()
    beat.close()
    links.close()
  })
})

describe('connector heartbeat bounded projection', () => {
  test('bounds the whole heartbeat envelope, not only the printer list', () => {
    const links = createLinkHealthRegistry({ now: () => 0 })
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 1_000,
      connectorVersion: 'v'.repeat(20_000),
    })
    // The printer list is empty, so only the envelope bound can reject this.
    expect(() => beat.encode()).toThrow(/Connector heartbeat frame limit/)
    beat.close()
    links.close()
  })

  test('refuses to encode a projection beyond the printer bound', () => {
    const printers: PrinterLinkHealth[] = Array.from(
      { length: LINK_HEALTH_MAX_PRINTERS + 1 },
      (_, index) => ({
        printerKey: `printer-${index}`,
        link: 'offline' as const,
        reconnectsLastHour: 0,
      }),
    )
    const beat = createConnectorHeartbeat({
      links: fixedRegistry(printers),
      startedAt: 0,
      now: () => 1_000,
    })
    expect(() => beat.encode()).toThrow(/printer limit/)
    beat.close()
  })
})

describe('connector heartbeat missing observations', () => {
  test('withholds printer observations later than the heartbeat time', () => {
    const links = createLinkHealthRegistry({ now: () => 1_000 })
    links.recordSuccess('printer-a', 12, 1_000)
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 1_000,
    })
    const earlier = beat.snapshot(500)
    expect(earlier.printers[0]).toMatchObject({
      printerKey: 'printer-a',
      link: 'connected',
      reconnectsLastHour: 0,
    })
    expect(earlier.printers[0]).not.toHaveProperty('lastSuccessAt')
    expect(earlier.printers[0]).not.toHaveProperty('rttP50Ms')
    expect(earlier.printers[0]).not.toHaveProperty('rttP95Ms')
    const row = JSON.parse(beat.encode(500)).printers[0]
    expect(row).toMatchObject({ k: 'printer-a', s: 'connected', r: 0 })
    expect(row).not.toHaveProperty('ls')
    expect(row).not.toHaveProperty('p50')
    expect(row).not.toHaveProperty('p95')
    beat.close()
    links.close()
  })

  test('projects a printer that was never observed without invented observations', () => {
    const links = createLinkHealthRegistry({ now: () => 1_000 })
    links.ensure('printer-b')
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 1_000,
    })
    const snapshot = beat.snapshot()
    expect(snapshot.printers).toHaveLength(1)
    expect(snapshot.printers[0]).toMatchObject({
      printerKey: 'printer-b',
      link: 'offline',
      reconnectsLastHour: 0,
    })
    const row = JSON.parse(beat.encode()).printers[0]
    expect(row).toMatchObject({ k: 'printer-b', s: 'offline', r: 0 })
    expect(row).not.toHaveProperty('ls')
    expect(row).not.toHaveProperty('p50')
    expect(row).not.toHaveProperty('p95')
    expect(row).not.toHaveProperty('e')
    beat.close()
    links.close()
  })

  test('emits no frame when the heartbeat cannot be built', async () => {
    vi.useFakeTimers()
    const links = createLinkHealthRegistry({ now: () => 0 })
    const emitted: string[] = []
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 0,
      intervalMs: 1_000,
      queueBacklog: () => -1,
      onHeartbeat: (_heartbeat, wire) => {
        emitted.push(wire)
      },
    })
    beat.start()
    // A heartbeat that cannot be built must never reach the wire. How the
    // failure is surfaced to the timer host stays an open question, so only
    // the invariant that no frame is emitted is asserted here.
    await vi.advanceTimersByTimeAsync(1_000).catch(() => undefined)
    expect(emitted).toHaveLength(0)
    beat.close()
    links.close()
  })
})

describe('connector heartbeat cancellation', () => {
  test('stops emitting and refuses further use once closed', async () => {
    vi.useFakeTimers()
    const links = createLinkHealthRegistry({ now: () => 0 })
    const emitted: string[] = []
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => 0,
      intervalMs: 1_000,
      onHeartbeat: (_heartbeat, wire) => {
        emitted.push(wire)
      },
    })
    beat.start()
    beat.close()
    expect(() => beat.snapshot()).toThrow(/closed/)
    expect(() => beat.statusSnapshot()).toThrow(/closed/)
    expect(() => beat.encode()).toThrow(/closed/)
    expect(() => beat.start()).toThrow(/closed/)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(emitted).toHaveLength(0)
    links.close()
  })

  test('halts on stop and resumes on start without duplicating frames', async () => {
    vi.useFakeTimers()
    let now = 10_000
    const links = createLinkHealthRegistry({ now: () => now })
    const emitted: string[] = []
    const beat = createConnectorHeartbeat({
      links,
      startedAt: 0,
      now: () => now,
      intervalMs: 1_000,
      onHeartbeat: (_heartbeat, wire) => {
        emitted.push(wire)
      },
    })
    beat.start()
    // A repeated start must not arm a second timer.
    beat.start()
    now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    expect(emitted).toHaveLength(1)
    expect(JSON.parse(emitted[0]!).observedAt).toBe(now)
    now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    expect(emitted).toHaveLength(2)
    beat.stop()
    now += 5_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(emitted).toHaveLength(2)
    beat.start()
    now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    expect(emitted).toHaveLength(3)
    beat.close()
    links.close()
  })
})
