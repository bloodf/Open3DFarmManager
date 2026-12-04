// SPDX-License-Identifier: MIT
/** Per-printer Connector→printer link health for status snapshots and heartbeats. */
import {
  LINK_HEARTBEAT_INTERVAL_MS,
  type ConnectorLinkHealth,
  type LinkHealthFrame,
  type PrinterLinkHealth as PrinterLinkHealthFrame,
} from '../../../farm-protocol/src/link-health.ts'
import {
  MAX_RTC_APPLICATION_BYTES,
  boundRtcApplicationFrame,
} from '../webrtc/rtc-proof-inbox.ts'

export const LINK_RTT_WINDOW_MS = 60_000
export const LINK_RECONNECT_WINDOW_MS = 3_600_000
export const LINK_HEALTH_MAX_PRINTERS = 100
/** Bound for a compact link-health / heartbeat wire frame (100 printers). */
export const LINK_HEALTH_FRAME_MAX_BYTES = 16_384
export const LINK_ERROR_CODE_MAX = 64

export type LinkState = 'connected' | 'reconnecting' | 'offline'

export type PrinterLinkHealth = Readonly<{
  printerKey: string
  link: LinkState
  /** Caller clock units of the last successful request, when any. */
  lastSuccessAt?: number
  /** Request round-trip p50 over the last 60 s, when samples exist. */
  rttP50Ms?: number
  /** Request round-trip p95 over the last 60 s, when samples exist. */
  rttP95Ms?: number
  reconnectsLastHour: number
  lastErrorCode?: string
}>

export type LinkHealthSnapshot = Readonly<{
  printers: readonly PrinterLinkHealth[]
}>

type Sample = { at: number; rttMs: number }
type Reconnect = { at: number }

type PrinterEntry = {
  link: LinkState
  lastSuccessAt?: number
  lastErrorCode?: string | undefined
  samples: Sample[]
  reconnects: Reconnect[]
}

function assertPrinterKey(printerKey: string) {
  if (
    typeof printerKey !== 'string' ||
    printerKey.length < 1 ||
    printerKey.length > 128
  )
    throw new Error('Invalid printer key')
}

function isTime(at: number) {
  return Number.isFinite(at) && at >= 0
}

function assertTime(at: number) {
  if (!isTime(at)) throw new Error('Invalid link-health time')
}

function assertRtt(rttMs: number) {
  if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 600_000)
    throw new Error('Invalid round-trip sample')
}

function normalizeErrorCode(code: string): string {
  if (typeof code !== 'string' || code.length < 1)
    throw new Error('Invalid error code')
  return code.length <= LINK_ERROR_CODE_MAX
    ? code
    : code.slice(0, LINK_ERROR_CODE_MAX)
}

/** Nearest-rank percentile on a non-empty sorted ascending list. */
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new Error('Empty percentile sample')
  if (sorted.length === 1) return sorted[0]!
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]!
}

/** Filters in place; entries are not assumed to be in time order. */
function retain<T extends { at: number }>(
  entries: T[],
  keep: (at: number) => boolean,
) {
  let kept = 0
  for (const entry of entries) if (keep(entry.at)) entries[kept++] = entry
  entries.length = kept
}

function pruneSamples(samples: Sample[], now: number) {
  const floor = now - LINK_RTT_WINDOW_MS
  retain(samples, (at) => at >= floor)
}

function pruneReconnects(reconnects: Reconnect[], now: number) {
  const floor = now - LINK_RECONNECT_WINDOW_MS
  retain(reconnects, (at) => at >= floor)
}

function projectPrinter(
  printerKey: string,
  entry: PrinterEntry,
  now: number,
): PrinterLinkHealth {
  pruneSamples(entry.samples, now)
  pruneReconnects(entry.reconnects, now)
  // Evidence later than `now` is withheld, not discarded.
  const rtts = entry.samples
    .filter((s) => s.at <= now)
    .map((s) => s.rttMs)
    .sort((a, b) => a - b)
  return {
    printerKey,
    link: entry.link,
    reconnectsLastHour: entry.reconnects.filter((r) => r.at <= now).length,
    ...(entry.lastSuccessAt !== undefined && entry.lastSuccessAt <= now
      ? { lastSuccessAt: entry.lastSuccessAt }
      : {}),
    ...(rtts.length > 0
      ? { rttP50Ms: percentile(rtts, 50), rttP95Ms: percentile(rtts, 95) }
      : {}),
    ...(entry.lastErrorCode !== undefined
      ? { lastErrorCode: entry.lastErrorCode }
      : {}),
  }
}

/** Compact JSON projection used for frame-size checks and heartbeats. */
export function encodeLinkHealthSnapshot(snapshot: LinkHealthSnapshot): string {
  if (snapshot.printers.length > LINK_HEALTH_MAX_PRINTERS)
    throw new Error('Link health printer limit')
  const wire = JSON.stringify({
    t: 'link-health',
    printers: snapshot.printers.map((p) => {
      const row: Record<string, unknown> = {
        k: p.printerKey,
        s: p.link,
        r: p.reconnectsLastHour,
      }
      if (p.lastSuccessAt !== undefined) row.ls = p.lastSuccessAt
      if (p.rttP50Ms !== undefined) row.p50 = p.rttP50Ms
      if (p.rttP95Ms !== undefined) row.p95 = p.rttP95Ms
      if (p.lastErrorCode !== undefined) row.e = p.lastErrorCode
      return row
    }),
  })
  const bytes = Buffer.byteLength(wire, 'utf8')
  if (bytes > LINK_HEALTH_FRAME_MAX_BYTES)
    throw new Error('Link health frame limit')
  return wire
}

export function linkHealthWireBytes(snapshot: LinkHealthSnapshot): number {
  return Buffer.byteLength(encodeLinkHealthSnapshot(snapshot), 'utf8')
}

export type LinkHealthRegistry = Readonly<{
  ensure(printerKey: string): void
  setLinkState(printerKey: string, link: LinkState): void
  recordSuccess(printerKey: string, rttMs: number, at?: number): void
  recordFailure(printerKey: string, errorCode: string, at?: number): void
  recordReconnect(printerKey: string, at?: number): void
  snapshot(at?: number): LinkHealthSnapshot
  close(): void
}>

export function createLinkHealthRegistry(options?: {
  now?: () => number
  maxPrinters?: number
}): LinkHealthRegistry {
  const nowFn = options?.now ?? (() => Date.now())
  const maxPrinters = options?.maxPrinters ?? LINK_HEALTH_MAX_PRINTERS
  if (
    !Number.isSafeInteger(maxPrinters) ||
    maxPrinters < 1 ||
    maxPrinters > LINK_HEALTH_MAX_PRINTERS
  )
    throw new Error('Invalid link-health printer bound')
  const printers = new Map<string, PrinterEntry>()
  let closed = false

  function ready() {
    if (closed) throw new Error('Link health registry closed')
  }

  function entry(printerKey: string): PrinterEntry {
    assertPrinterKey(printerKey)
    let current = printers.get(printerKey)
    if (!current) {
      if (printers.size >= maxPrinters)
        throw new Error('Link health printer limit')
      current = {
        link: 'offline',
        samples: [],
        reconnects: [],
      }
      printers.set(printerKey, current)
    }
    return current
  }

  return {
    ensure(printerKey) {
      ready()
      entry(printerKey)
    },
    setLinkState(printerKey, link) {
      ready()
      switch (link) {
        case 'connected':
        case 'reconnecting':
        case 'offline':
          break
        default: {
          const _exhaustive: never = link
          void _exhaustive
          throw new Error('Invalid link state')
        }
      }
      const row = entry(printerKey)
      // Only a return from reconnecting counts; first connect from offline does not.
      if (link === 'connected' && row.link === 'reconnecting') {
        const at = nowFn()
        assertTime(at)
        row.reconnects.push({ at })
        pruneReconnects(row.reconnects, at)
      }
      row.link = link
    },
    recordSuccess(printerKey, rttMs, at) {
      ready()
      assertRtt(rttMs)
      const time = at ?? nowFn()
      assertTime(time)
      const row = entry(printerKey)
      row.lastSuccessAt = time
      row.lastErrorCode = undefined
      row.samples.push({ at: time, rttMs })
      pruneSamples(row.samples, time)
      if (row.link !== 'connected') {
        const previous = row.link
        row.link = 'connected'
        if (previous === 'reconnecting') {
          row.reconnects.push({ at: time })
          pruneReconnects(row.reconnects, time)
        }
      }
    },
    recordFailure(printerKey, errorCode, at) {
      ready()
      const time = at ?? nowFn()
      assertTime(time)
      const row = entry(printerKey)
      row.lastErrorCode = normalizeErrorCode(errorCode)
      if (row.link === 'connected') row.link = 'reconnecting'
      else if (row.link !== 'reconnecting') row.link = 'offline'
    },
    recordReconnect(printerKey, at) {
      ready()
      const time = at ?? nowFn()
      assertTime(time)
      const row = entry(printerKey)
      row.reconnects.push({ at: time })
      pruneReconnects(row.reconnects, time)
      row.link = 'reconnecting'
    },
    snapshot(at) {
      ready()
      const time = at ?? nowFn()
      assertTime(time)
      const keys = [...printers.keys()].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      )
      return {
        printers: keys.map((key) =>
          projectPrinter(key, printers.get(key)!, time),
        ),
      }
    },
    close() {
      closed = true
      printers.clear()
    },
  }
}

/**
 * Time one HTTP request to a printer origin and record success or failure.
 * Used by tests against the E16 mock harness (delay / drop fault hooks).
 */
export async function probePrinterLink(input: {
  registry: LinkHealthRegistry
  printerKey: string
  origin: string
  path?: string
  signal?: AbortSignal
  now?: () => number
  fetch?: typeof fetch
}): Promise<{ ok: boolean; rttMs: number; errorCode?: string }> {
  const path = input.path ?? '/server/info'
  const url = new URL(path, input.origin)
  if (url.hostname !== '127.0.0.1' && url.hostname !== '::1')
    throw new Error('Link probe requires loopback origin')
  const clock = input.now ?? (() => Date.now())
  const runFetch = input.fetch ?? fetch
  const started = clock()
  try {
    const response = await runFetch(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      ...(input.signal ? { signal: input.signal } : {}),
    })
    const rttMs = Math.max(0, clock() - started)
    if (!response.ok) {
      const errorCode = `http-${response.status}`
      input.registry.recordFailure(input.printerKey, errorCode, clock())
      // Drain to release the socket.
      try {
        await response.arrayBuffer()
      } catch {
        /* ignore */
      }
      return { ok: false, rttMs, errorCode }
    }
    try {
      await response.arrayBuffer()
    } catch {
      /* ignore body errors after a successful status */
    }
    input.registry.recordSuccess(input.printerKey, rttMs, clock())
    return { ok: true, rttMs }
  } catch (error) {
    const rttMs = Math.max(0, clock() - started)
    const errorCode =
      error instanceof Error && error.name === 'AbortError'
        ? 'aborted'
        : error instanceof Error &&
            typeof error.message === 'string' &&
            error.message
          ? normalizeProbeError(error)
          : 'drop'
    input.registry.recordFailure(input.printerKey, errorCode, clock())
    return { ok: false, rttMs, errorCode }
  }
}

function normalizeProbeError(error: Error): string {
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : undefined
  if (code) return normalizeErrorCode(code)
  if (/fetch failed|ECONNRESET|ECONNREFUSED|socket/i.test(error.message))
    return 'drop'
  return normalizeErrorCode(error.message)
}

// Farm-protocol link-health frames (RTC snapshot and heartbeat pages) used by the
// Connector agent and the farm network map.
function expire<T extends { at: number }>(entries: T[], cutoff: number): void {
  retain(entries, (at) => at > cutoff)
}

export function createPrinterLinkHealth(
  printerKey: string,
  mono = () => performance.now(),
  wall = Date.now,
) {
  const health: PrinterLinkHealthFrame = {
    printerKey,
    state: 'offline',
    lastSuccessAt: null,
    p50Ms: null,
    p95Ms: null,
    reconnects: 0,
    lastErrorCode: null,
  }
  const samples: { at: number; ms: number }[] = []
  const reconnects: { at: number }[] = []

  return {
    success(startedAt: number, at = mono()) {
      // An unusable or future receipt time is no evidence of a current link.
      if (!isTime(startedAt) || !isTime(at) || at > mono()) return
      expire(samples, at - 60_000)
      samples.push({ at, ms: Math.max(0, at - startedAt) })
      health.state = 'connected'
      health.lastSuccessAt = wall()
    },
    reconnect() {
      const at = mono()
      expire(reconnects, at - 3_600_000)
      reconnects.push({ at })
      health.state = 'reconnecting'
    },
    failure(code: string) {
      health.state = 'offline'
      health.lastErrorCode = /^[a-zA-Z0-9_.-]{1,64}$/.test(code)
        ? code
        : 'unknown'
    },
    read(): PrinterLinkHealthFrame {
      const at = mono()
      expire(samples, at - 60_000)
      expire(reconnects, at - 3_600_000)
      const sorted = samples
        .filter((sample) => sample.at <= at)
        .map(({ ms }) => ms)
        .sort((a, b) => a - b)
      return {
        ...health,
        p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1] ?? null,
        p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
        reconnects: reconnects.filter((entry) => entry.at <= at).length,
      }
    },
  }
}

export function encodeLinkHealthFrames(
  kind: LinkHealthFrame['kind'],
  observedAt: number,
  connector: ConnectorLinkHealth,
  printers: PrinterLinkHealthFrame[],
): string[] {
  if (printers.length > 100) throw Error('Link health printer limit')
  const groups: PrinterLinkHealthFrame[][] = [[]]
  const frame: LinkHealthFrame = {
    kind,
    observedAt,
    connector,
    page: 100,
    pages: 100,
    printers: [],
  }
  for (const printer of printers) {
    const group = groups[groups.length - 1]!
    frame.printers = [...group, printer]
    if (Buffer.byteLength(JSON.stringify(frame)) <= MAX_RTC_APPLICATION_BYTES) {
      group.push(printer)
    } else if (group.length) {
      groups.push([printer])
    } else {
      throw Error('Link health frame limit')
    }
  }
  return groups.map((group, index) =>
    boundRtcApplicationFrame(
      JSON.stringify({
        ...frame,
        page: index + 1,
        pages: groups.length,
        printers: group,
      }),
    ),
  )
}

export function startLinkHealthHeartbeat(
  read: () => {
    connector: ConnectorLinkHealth
    printers: PrinterLinkHealthFrame[]
  },
  emit: (frames: string[]) => void,
  signal: AbortSignal,
): void {
  if (signal.aborted) return
  const timer = setInterval(() => {
    const { connector, printers } = read()
    emit(
      encodeLinkHealthFrames(
        'link-health-heartbeat',
        Date.now(),
        connector,
        printers,
      ),
    )
  }, LINK_HEARTBEAT_INTERVAL_MS)
  timer.unref()
  signal.addEventListener('abort', () => clearInterval(timer), { once: true })
}
