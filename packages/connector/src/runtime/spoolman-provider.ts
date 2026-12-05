import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { parseBoundedJson } from '@open3dfarmmanager/farm-protocol'
import { SpoolmanConfig } from '../spoolman/config.ts'
import { createBoundedSpoolmanReader } from '../spoolman/bounded-read.ts'
import { readSpoolmanAuthorization } from '../spoolman/credential.ts'

// Same approved ws addon policy as the Moonraker client: set before ws loads.
process.env.WS_NO_BUFFER_UTIL = '1'
process.env.WS_NO_UTF_8_VALIDATE = '1'
const { default: WebSocket } = await import('ws')
type WebSocket = InstanceType<typeof WebSocket>

type Inventory = Awaited<
  ReturnType<ReturnType<typeof createBoundedSpoolmanReader>>
>
type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T
type Qualified = Extract<
  SpoolmanInventoryQualification,
  { kind: 'observed-exhaustive' }
>
type Consumption = Readonly<{
  inventory: Immutable<Inventory>
  qualification: Qualified
  ageMs: number
}>
// Private ownership operation, never a qualification factory for caller data.
function freezeInventory<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeInventory(child)
    Object.freeze(value)
  }
  return value
}
/** Local evidence only: offset pagination does not establish an atomic snapshot. */
export type SpoolmanInventoryQualification =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{
      kind: 'observed-exhaustive'
      farmId: string
      serviceId: string
      lifecycle: Readonly<object>
      generation: number
      startedAt: number
      finishedAt: number
      startedMonotonicMs: number
      finishedMonotonicMs: number
      pagingAssumption: 'upstream-honors-requested-slices'
      /** Retained descriptors must pass this live check at the point of use. */
      isCurrent: () => boolean
    }>
export type SpoolmanSnapshot = Readonly<{
  kind: 'unavailable' | 'stale' | 'observed'
  inventory: Inventory | null
  ageMs: number | null
}>
/** Only the real provider carries lifecycle evidence; summary inputs remain compatible. */
export type SpoolmanProviderSnapshot = SpoolmanSnapshot &
  Readonly<{
    /** Freshness indication only; this descriptor does not authenticate display rows or grant permission. */
    qualification: SpoolmanInventoryQualification
  }>
const Event = z.object({
  type: z.enum(['added', 'updated', 'deleted']),
  resource: z.enum(['spool', 'filament', 'vendor']),
  date: z.string().max(128),
  payload: z.unknown(),
})

/** Owned by the maintained collector. One socket, one traversal, one pending invalidation. */
export function createSpoolmanProvider(input: {
  config: SpoolmanConfig
  signal: AbortSignal
  onSnapshot?: (value: SpoolmanProviderSnapshot) => void
  transport?: {
    fetch?: typeof fetch
    socket?: (url: string) => WebSocket
    now?: () => number
  }
}) {
  const config = SpoolmanConfig.parse(input.config)
  const now = input.transport?.now ?? (() => performance.now())
  const authorization = readSpoolmanAuthorization(
    config.credentialFile,
    config.origin,
  )
  const reader = createBoundedSpoolmanReader({
    origin: config.origin,
    ...(authorization ? { authorization } : {}),
    context: {
      farmId: config.farmId,
      serviceId: config.serviceId,
      limit: config.limit,
    },
    timeoutMs: 10_000,
    ...(input.transport?.fetch ? { fetch: input.transport.fetch } : {}),
  })
  const controller = new AbortController()
  const signal = AbortSignal.any([input.signal, controller.signal])
  let socket: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let active: Promise<void> | undefined
  const epoch = randomUUID()
  const service = Object.freeze({
    farmId: config.farmId,
    serviceId: config.serviceId,
    epoch,
  })
  const lifecycle = Object.freeze({})
  let observation: {
    startedAt: number
    finishedAt: number
    startedMonotonicMs: number
    finishedMonotonicMs: number
    generation: number
  } | null = null
  let inventory: Inventory | null = null
  let observedAt: number | null = null
  let stale = true,
    dirty = true,
    closed = false,
    connected = false
  let generation = 0,
    failures = 0,
    nextRead = 0,
    pongAt = 0
  let finish!: () => void
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  function currentQualification(
    savedObservation = observation,
  ): SpoolmanInventoryQualification {
    function isCurrent() {
      if (!savedObservation || observation !== savedObservation) return false
      const time = now()
      const age = time - savedObservation.startedMonotonicMs
      return (
        !closed &&
        !signal.aborted &&
        connected &&
        !stale &&
        savedObservation.generation === generation &&
        Number.isFinite(time) &&
        Number.isFinite(age) &&
        age >= 0 &&
        age < 30_000 &&
        time >= savedObservation.finishedMonotonicMs &&
        Number.isFinite(savedObservation.startedMonotonicMs) &&
        Number.isFinite(savedObservation.finishedMonotonicMs) &&
        savedObservation.finishedMonotonicMs >=
          savedObservation.startedMonotonicMs &&
        Number.isFinite(savedObservation.startedAt) &&
        Number.isFinite(savedObservation.finishedAt) &&
        savedObservation.finishedAt >= savedObservation.startedAt
      )
    }
    if (!savedObservation || !isCurrent())
      return Object.freeze({ kind: 'unavailable' })
    return Object.freeze({
      kind: 'observed-exhaustive',
      farmId: config.farmId,
      serviceId: config.serviceId,
      lifecycle,
      ...savedObservation,
      pagingAssumption: 'upstream-honors-requested-slices',
      isCurrent,
    })
  }
  function snapshot(): SpoolmanProviderSnapshot {
    const ageMs = observedAt === null ? null : Math.max(0, now() - observedAt)
    const savedObservation = observation
    const value = structuredClone<SpoolmanSnapshot>({
      kind:
        inventory === null
          ? 'unavailable'
          : stale || !connected || ageMs === null || ageMs >= 30_000
            ? 'stale'
            : 'observed',
      inventory,
      ageMs,
    })
    const result = {
      ...value,
      get qualification(): SpoolmanInventoryQualification {
        return currentQualification(savedObservation)
      },
    }
    // Local lifecycle evidence must not enter ordinary snapshot serialization.
    Object.defineProperty(result, 'qualification', { enumerable: false })
    return result
  }
  /** Consume complete source-owned rows. A display clone or descriptor is no proof.
   * Results are advisory and must be discarded if invalidated during consumption.
   * Callbacks must not perform commands or other irreversible effects.
   */
  function consumeCurrent<T>(
    scope: { farmId: string; serviceId: string },
    consumer: (value: Consumption) => Promise<T>,
  ): Promise<T | null>
  function consumeCurrent<T>(
    scope: { farmId: string; serviceId: string },
    consumer: (value: Consumption) => T,
  ): T | null
  function consumeCurrent<T>(
    scope: { farmId: string; serviceId: string },
    consumer: (value: Consumption) => T | Promise<T>,
  ): T | null | Promise<T | null> {
    const q = currentQualification()
    const rows = inventory
    if (
      scope.farmId !== config.farmId ||
      scope.serviceId !== config.serviceId ||
      !rows ||
      q.kind !== 'observed-exhaustive' ||
      !q.isCurrent()
    )
      return null
    const value = consumer({
      inventory: rows,
      qualification: q,
      ageMs: Math.max(0, now() - q.finishedMonotonicMs),
    })
    const current = () => inventory === rows && q.isCurrent()
    if (value instanceof Promise)
      return value.then((result) => (current() ? result : null))
    return current() ? value : null
  }
  function publish() {
    try {
      input.onSnapshot?.(snapshot())
    } catch {
      close()
    }
  }
  function scheduleRead() {
    if (closed || !connected || active || refreshTimer) return
    refreshTimer = setTimeout(
      () => {
        refreshTimer = undefined
        if (closed || !connected) return
        const epoch = generation
        dirty = false
        nextRead = now() + 1000
        active = (async () => {
          try {
            const startedMonotonicMs = now()
            const startedAt = Date.now()
            const value = await reader(signal)
            const finishedMonotonicMs = now()
            const finishedAt = Date.now()
            if (closed || epoch !== generation || dirty || !connected) return
            inventory = freezeInventory(value)
            observation = {
              startedAt,
              finishedAt,
              startedMonotonicMs,
              finishedMonotonicMs,
              generation: epoch,
            }
            observedAt = finishedMonotonicMs
            stale = false
            failures = 0
            publish()
          } catch {
            if (!closed) {
              stale = true
              dirty = true
              failures = Math.min(5, failures + 1)
              publish()
            }
          } finally {
            active = undefined
            if (!closed) {
              nextRead = Math.max(
                nextRead,
                now() +
                  (dirty ? Math.min(30_000, 1000 * 2 ** failures) : 15_000),
              )
              scheduleRead()
            }
          }
        })()
      },
      Math.max(0, nextRead - now()),
    )
  }
  function invalidate() {
    if (closed) return
    dirty = true
    const changed = !stale
    stale = true
    if (changed) publish()
    scheduleRead()
  }
  function detach() {
    clearInterval(heartbeat)
    clearTimeout(timer)
    const previous = socket
    socket = undefined
    if (previous) {
      previous.removeAllListeners()
      // ws can emit an error after terminating a connecting socket.
      if (previous.readyState !== WebSocket.CLOSED) {
        const swallow = () => {}
        previous.on('error', swallow)
        previous.once('close', () => previous.removeListener('error', swallow))
        previous.terminate()
      }
    }
  }
  function disconnected() {
    if (closed) return
    generation++
    connected = false
    detach()
    invalidate()
    if (closed) return
    failures = Math.min(5, failures + 1)
    timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** failures))
  }
  function connect() {
    if (closed) return
    const url = new URL('/api/v1/', config.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    try {
      socket =
        input.transport?.socket?.(url.href) ??
        new WebSocket(url, {
          followRedirects: false,
          handshakeTimeout: 5000,
          maxPayload: 256 * 1024,
          perMessageDeflate: false,
          ...(authorization ? { headers: { authorization } } : {}),
        })
      const connection = socket
      const epoch = generation
      const current = () =>
        !closed && socket === connection && epoch === generation
      socket.on('error', () => {
        if (current()) disconnected()
      })
      socket.on('close', () => {
        if (current()) disconnected()
      })
      socket.on('open', () => {
        if (!current() || connected) return
        connected = true
        pongAt = now()
        invalidate()
        if (closed) return
        heartbeat = setInterval(() => {
          if (now() - pongAt >= 15_000) {
            disconnected()
            return
          }
          socket?.ping()
        }, 5000)
      })
      socket.on('pong', () => {
        if (!current()) return
        pongAt = now()
      })
      socket.on('message', (data, binary) => {
        if (!current() || !connected) return
        try {
          if (binary) throw Error()
          const bytes = Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.isBuffer(data)
              ? data
              : Buffer.from(data)
          if (bytes.byteLength > 256 * 1024) throw Error()
          const value = parseBoundedJson(
            new TextDecoder('utf-8', { fatal: true }).decode(bytes),
            {
              maxBytes: 256 * 1024,
              maxDepth: 12,
              maxValues: 20_000,
              maxStringChars: 4096,
            },
          )
          if (Event.safeParse(value).success) invalidate()
        } catch {
          disconnected()
        }
      })
    } catch {
      disconnected()
    }
  }
  function close() {
    if (closed) return
    closed = true
    connected = false
    stale = true
    controller.abort()
    detach()
    clearTimeout(refreshTimer)
    input.signal.removeEventListener('abort', close)
    if (inventory !== null) publish()
    void (active ?? Promise.resolve()).finally(finish)
  }
  input.signal.addEventListener('abort', close, { once: true })
  if (input.signal.aborted) close()
  else connect()
  return Object.freeze({
    epoch,
    /** Configuration identity only. Inventory still requires consumeCurrent. */
    currentService: () => (closed || signal.aborted ? null : service),
    snapshot,
    consumeCurrent,
    close,
    done,
  })
}
