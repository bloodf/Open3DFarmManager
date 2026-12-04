// SPDX-License-Identifier: AGPL-3.0-or-later
// Boundary contracts of the protocol telemetry batch: the cross-printer
// identity of an observation, how a batch parses or refuses, the difference
// between a zero and an unknown reading, and the malformed values that must
// never pass as valid telemetry.
import { describe, expect, it } from 'vitest'
import {
  HeartbeatHealth,
  MAX_HEARTBEAT_HEALTH_BYTES,
  TELEMETRY_BATCH_JSON_LIMITS,
  TelemetryBatch,
  telemetryPrinterKey,
} from '../../packages/farm-protocol/src/telemetry.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import { parseBoundedJson } from '../../packages/farm-protocol/src/json.ts'

const eventId = () => crypto.randomUUID()

/** A periodic observation of one printer. */
const observation = (over: Record<string, unknown> = {}) => ({
  printerKey: 'printer-a',
  state: 'printing',
  progress: 0,
  observedAt: 1000,
  ...over,
})

const stateEvent = (over: Record<string, unknown> = {}) => ({
  eventId: eventId(),
  queuedAt: 1000,
  kind: 'printer-state',
  state: observation(),
  ...over,
})

const transitionEvent = (over: Record<string, unknown> = {}) => ({
  eventId: eventId(),
  queuedAt: 1000,
  kind: 'printer-transition',
  transition: {
    printerKey: 'printer-a',
    from: 'printing',
    to: 'error',
    observedAt: 1000,
  },
  ...over,
})

const connector = {
  version: '1.2.3',
  uptimeMs: 1000,
  queueBacklog: 0,
  storage: 'healthy',
  rtcScope: 'loopback',
}

/** The link health of one printer, as the heartbeat reports it. */
const link = (over: Record<string, unknown> = {}) => ({
  printerKey: 'printer-a',
  state: 'connected',
  lastSuccessAt: 1000,
  p50Ms: 0,
  p95Ms: null,
  reconnects: 0,
  lastErrorCode: null,
  ...over,
})

const health = (over: Record<string, unknown> = {}) => ({
  connector: { ...connector },
  printers: [link()],
  ...over,
})

const heartbeatEvent = (over: Record<string, unknown> = {}) => ({
  eventId: eventId(),
  queuedAt: 1000,
  kind: 'heartbeat',
  health: health(),
  ...over,
})

const discoveryEvent = (over: Record<string, unknown> = {}) => ({
  eventId: eventId(),
  queuedAt: 1000,
  kind: 'discovery',
  discovery: [
    {
      vendor: 'bambu',
      host: '192.168.1.10',
      port: null,
      serial: 'SERIAL-1',
      model: null,
      name: null,
      firstSeen: 0,
      lastSeen: 0,
      adopted: false,
    },
  ],
  ...over,
})

const inventoryEvent = (over: Record<string, unknown> = {}) => ({
  eventId: eventId(),
  queuedAt: 1000,
  kind: 'inventory-snapshot',
  inventory: { observedAt: 1000, stale: false, total: 0, spools: [] },
  ...over,
})

/** The body the Connector uploads and the server reads back. */
const wire = (body: unknown) =>
  parseBoundedJson(JSON.stringify(body), TELEMETRY_BATCH_JSON_LIMITS)

const without = (value: Record<string, unknown>, key: string) => {
  const copy = { ...value }
  delete copy[key]
  return copy
}

/** The link health a printer state carries, for the same readings. */
const stateLinkHealth = PrinterState.shape.linkHealth.unwrap()

describe('cross-printer identity', () => {
  it('resolves every observation to the printer it reports', () => {
    const batch = TelemetryBatch.parse([
      stateEvent(),
      transitionEvent({
        transition: {
          printerKey: 'printer-b',
          from: 'printing',
          to: 'error',
          observedAt: 1000,
        },
      }),
      stateEvent({ state: observation({ printerKey: 'printer-c' }) }),
    ])
    // The server authorises each observation against its own printer set, so
    // the identity has to come from the payload the event carries.
    expect(batch.map((record) => telemetryPrinterKey(record))).toEqual([
      'printer-a',
      'printer-b',
      'printer-c',
    ])
  })

  it('carries no printer identity on a report that watches many printers', () => {
    const batch = TelemetryBatch.parse([
      heartbeatEvent(),
      discoveryEvent(),
      inventoryEvent(),
    ])
    // Only an observation speaks for one printer. A heartbeat, a discovery
    // report and an inventory summary never claim a printer, so none of them
    // can stand in for an observation of a foreign printer.
    expect(batch.map((record) => telemetryPrinterKey(record))).toEqual([
      null,
      null,
      null,
    ])
  })
})

describe('observation batch parsing and refusal', () => {
  it('refuses a batch that is empty or over the event limit', () => {
    expect(TelemetryBatch.safeParse([]).success).toBe(false)
    expect(
      TelemetryBatch.safeParse(Array.from({ length: 100 }, () => stateEvent()))
        .success,
    ).toBe(true)
    expect(
      TelemetryBatch.safeParse(Array.from({ length: 101 }, () => stateEvent()))
        .success,
    ).toBe(false)
  })

  it('refuses a batch that repeats an event id', () => {
    const id = eventId()
    expect(
      TelemetryBatch.safeParse([
        stateEvent({ eventId: id }),
        stateEvent({ eventId: id }),
      ]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([stateEvent({ eventId: id }), stateEvent()])
        .success,
    ).toBe(true)
  })

  it('refuses an unknown kind, an unknown key and a malformed envelope', () => {
    expect(
      TelemetryBatch.safeParse([stateEvent({ kind: 'printer-foo' })]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([stateEvent({ extra: true })]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([stateEvent({ queuedAt: -1 })]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([stateEvent({ queuedAt: 1.5 })]).success,
    ).toBe(false)
    // The envelope takes a version 4 identifier, not any other version.
    expect(
      TelemetryBatch.safeParse([
        stateEvent({ eventId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8' }),
      ]).success,
    ).toBe(false)
  })

  it('refuses an observation that repeats the state it came from', () => {
    expect(
      TelemetryBatch.safeParse([
        transitionEvent({
          transition: {
            printerKey: 'printer-a',
            from: 'printing',
            to: 'printing',
            observedAt: 1000,
          },
        }),
      ]).success,
    ).toBe(false)
  })

  it('refuses an observation of an unknown printer state', () => {
    // An unknown printer has no preform to report and no progress to show.
    expect(
      TelemetryBatch.safeParse([
        stateEvent({
          state: without(observation({ state: 'unknown' }), 'progress'),
        }),
      ]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([
        stateEvent({
          state: observation({ state: 'unknown', preformStatus: 'idle' }),
        }),
      ]).success,
    ).toBe(true)
  })
})

describe('zero versus unknown readings', () => {
  it('keeps a zero progress an observation and an absent progress unknown', () => {
    expect(
      TelemetryBatch.safeParse([
        stateEvent({ state: observation({ progress: 0 }) }),
      ]).success,
    ).toBe(true)
    expect(
      TelemetryBatch.safeParse([
        stateEvent({
          state: without(observation(), 'progress'),
        }),
      ]).success,
    ).toBe(false)
  })

  it('keeps a zero measurement distinct from an unknown measurement', () => {
    expect(
      HeartbeatHealth.safeParse(health({ printers: [link({ p50Ms: 0 })] }))
        .success,
    ).toBe(true)
    expect(
      HeartbeatHealth.safeParse(health({ printers: [link({ p50Ms: null })] }))
        .success,
    ).toBe(true)
    expect(
      HeartbeatHealth.safeParse(health({ printers: [link({ p50Ms: -1 })] }))
        .success,
    ).toBe(false)
    expect(
      HeartbeatHealth.safeParse(
        health({ printers: [link({ lastSuccessAt: 0 })] }),
      ).success,
    ).toBe(true)
  })

  it('keeps a zero age distinct from an unknown age', () => {
    expect(
      TelemetryBatch.safeParse([stateEvent({ ageAtSendMs: 0 })]).success,
    ).toBe(true)
    expect(
      TelemetryBatch.safeParse([stateEvent({ ageAtSendMs: -1 })]).success,
    ).toBe(false)
    expect(
      TelemetryBatch.safeParse([stateEvent({ queuedAt: 0 })]).success,
    ).toBe(true)
  })
})

describe('malformed values must not become valid telemetry', () => {
  it('never accepts a heartbeat the protocol wire refuses', () => {
    // The server reads a batch through the protocol's own bounded reader. A
    // value that reader refuses takes every other observation of the batch
    // down with it, so the schema has to refuse it first.
    for (const version of ['1.2.3', '', 'x'.repeat(65), '\uD800']) {
      const candidate = health({ connector: { ...connector, version } })
      if (!HeartbeatHealth.safeParse(candidate).success) continue
      expect(() => wire([heartbeatEvent({ health: candidate })])).not.toThrow()
    }
  })

  it('refuses a heartbeat version the wire cannot carry', () => {
    const malformed = health({ connector: { ...connector, version: '\uD800' } })
    expect(HeartbeatHealth.safeParse(malformed).success).toBe(false)
    // The body the schema used to accept is refused by the protocol reader.
    expect(() => wire([heartbeatEvent({ health: malformed })])).toThrow()
  })

  it('reads a link health row exactly as the printer state reads it', () => {
    // A heartbeat row and a printer state carry the same link health, so both
    // have to accept the same readings of the same field.
    const row = {
      state: 'connected',
      lastSuccessAt: 1000,
      p50Ms: 0,
      p95Ms: null,
      reconnects: 0,
    }
    expect(
      stateLinkHealth.safeParse({ ...row, lastErrorCode: 'ok-1' }).success,
    ).toBe(true)
    expect(
      HeartbeatHealth.safeParse(
        health({ printers: [link({ lastErrorCode: 'ok-1' })] }),
      ).success,
    ).toBe(true)
    for (const lastErrorCode of [
      null,
      'ok-1',
      '',
      'a b',
      'a\nb',
      '\uD800',
      'x'.repeat(64),
      'x'.repeat(65),
    ]) {
      expect(
        HeartbeatHealth.safeParse(
          health({ printers: [link({ lastErrorCode })] }),
        ).success,
      ).toBe(stateLinkHealth.safeParse({ ...row, lastErrorCode }).success)
    }
  })

  it('keeps a non-finite reading out of telemetry', () => {
    expect(
      HeartbeatHealth.safeParse(
        health({ printers: [link({ p50Ms: Infinity })] }),
      ).success,
    ).toBe(false)
    expect(
      HeartbeatHealth.safeParse(health({ printers: [link({ p50Ms: NaN })] }))
        .success,
    ).toBe(false)
    expect(
      HeartbeatHealth.safeParse(
        health({ printers: [link({ reconnects: 1.5 })] }),
      ).success,
    ).toBe(false)
  })

  it('keeps the widest legal heartbeat inside the health size limit', () => {
    const printers = Array.from({ length: 100 }, (_, index) =>
      link({
        printerKey: `printer-${index}`.padEnd(128, 'x'),
        lastErrorCode: 'x'.repeat(64),
      }),
    )
    const widest = HeartbeatHealth.parse(health({ printers }))
    expect(widest.printers).toHaveLength(100)
    expect(
      new TextEncoder().encode(JSON.stringify(widest)).byteLength,
    ).toBeLessThanOrEqual(MAX_HEARTBEAT_HEALTH_BYTES)
  })

  it('keeps the heartbeat document the same fields the server reads', () => {
    const parsed = HeartbeatHealth.parse(health())
    expect(Object.keys(parsed).sort()).toEqual(['connector', 'printers'])
    expect(Object.keys(parsed.connector).sort()).toEqual([
      'queueBacklog',
      'rtcScope',
      'storage',
      'uptimeMs',
      'version',
    ])
    expect(Object.keys(parsed.printers[0]!).sort()).toEqual([
      'lastErrorCode',
      'lastSuccessAt',
      'p50Ms',
      'p95Ms',
      'printerKey',
      'reconnects',
      'state',
    ])
  })
})
