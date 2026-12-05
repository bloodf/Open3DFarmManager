// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import {
  SpoolReadScope,
  SpoolReadRow,
  SpoolInventoryReadReply,
  parseSpoolInventoryReadRequest,
  type SpoolInventoryReadRequest,
} from '../../../farm-protocol/src/spool-inventory-read.ts'
import { SPOOL_INVENTORY_STALE_MS } from '../../../farm-protocol/src/inventory.ts'

type Context = z.infer<typeof SpoolReadScope> & {
  sessionIdentity: string
  viewGeneration: number
  providerIdentity: object
}
type Observation<T> = {
  observedFrom: number
  observedTo: number
  items: readonly T[]
}
type Snapshot = {
  rows: SpoolReadRow[]
  observedFrom: number
  observedTo: number
  deadline: number
}
type Reason = Extract<
  SpoolInventoryReadReply['result'],
  { kind: 'error' }
>['reason']
const scopeKeys = [
  'farmId',
  'agentId',
  'assignmentId',
  'printerKey',
  'serviceId',
] as const

/** Unmounted prerequisite. Trusted integration must establish approved authority before use.
 * Observation access is local only and must never initiate a source traversal.
 */
export function createSpoolInventoryReadSession<T>(options: {
  context: Context
  currentContext: () => Context | null
  observation: (
    signal: AbortSignal,
  ) => Observation<T> | null | Promise<Observation<T> | null>
  project: (item: T) => unknown
  clock: { wall: () => number; monotonic: () => number }
  signal?: AbortSignal
}) {
  const initial = {
    ...options.context,
    ...SpoolReadScope.parse(
      options.context &&
        Object.fromEntries(scopeKeys.map((key) => [key, options.context[key]])),
    ),
  }
  let snapshot: Snapshot | null = null
  let continuation: {
    token: string
    search: string
    limit: number
    index: number
  } | null = null
  let pending: AbortController | null = null
  let closed = false
  const release = () => {
    snapshot = null
    continuation = null
  }
  const close = () => {
    closed = true
    options.signal?.removeEventListener('abort', close)
    release()
    pending?.abort()
  }
  options.signal?.addEventListener('abort', close, { once: true })
  function scopeFailure(request: SpoolInventoryReadRequest): Reason | null {
    const current = options.currentContext()
    if (!current || closed || options.signal?.aborted) return 'scope-changed'
    if (
      current.serviceId !== initial.serviceId ||
      request.serviceId !== initial.serviceId ||
      current.providerIdentity !== initial.providerIdentity
    )
      return 'service-changed'
    if (
      current.sessionIdentity !== initial.sessionIdentity ||
      current.viewGeneration !== initial.viewGeneration ||
      scopeKeys.some(
        (key) => current[key] !== initial[key] || request[key] !== initial[key],
      )
    )
      return 'scope-changed'
    return null
  }
  async function read(
    wire: string,
    signal?: AbortSignal,
  ): Promise<SpoolInventoryReadReply> {
    const request = parseSpoolInventoryReadRequest(wire)
    const { farmId, agentId, assignmentId, printerKey, serviceId, requestId } =
      request
    const reply = (
      result: SpoolInventoryReadReply['result'],
    ): SpoolInventoryReadReply => ({
      v: 1,
      t: 'spool.read.result',
      farmId,
      agentId,
      assignmentId,
      printerKey,
      serviceId,
      requestId,
      result,
    })
    const error = (reason: Reason) => reply({ kind: 'error', reason })
    const failure = scopeFailure(request)
    if (failure) {
      release()
      pending?.abort()
      return error(failure)
    }
    if (pending) return error('busy')
    const controller = new AbortController()
    pending = controller
    const abort = () => {
      release()
      controller.abort()
    }
    signal?.addEventListener('abort', abort, { once: true })
    const started = options.clock.monotonic()
    const timer = setTimeout(abort, 2000)
    const check = (): Reason | null =>
      scopeFailure(request) ??
      (signal?.aborted ||
      controller.signal.aborted ||
      options.clock.monotonic() - started >= 2000
        ? 'expired'
        : null)
    try {
      const before = check()
      if (before) return error(before)
      if (request.kind === 'row' || request.cursor === null) {
        if (request.kind === 'page') release()
        const cancelled = new Promise<null>((resolve) => {
          controller.signal.addEventListener('abort', () => resolve(null), {
            once: true,
          })
        })
        const outcome = await Promise.race([
          cancelled,
          Promise.resolve(options.observation(controller.signal)),
        ])
        const after = check()
        if (after) {
          release()
          return error(after)
        }
        if (!outcome) return error('unavailable')
        const now = options.clock.wall()
        const observedMono = options.clock.monotonic()
        if (
          !Number.isSafeInteger(outcome.observedFrom) ||
          !Number.isSafeInteger(outcome.observedTo) ||
          outcome.observedFrom < 0 ||
          outcome.observedTo < outcome.observedFrom ||
          outcome.observedTo > now
        )
          return error('unavailable')
        if (now - outcome.observedFrom >= SPOOL_INVENTORY_STALE_MS)
          return error('expired')
        if (outcome.items.length > 10000) return error('too-large')
        const rows: SpoolReadRow[] = []
        const ids = new Set<number>()
        let bytes = 2
        for (const item of outcome.items) {
          const parsed = SpoolReadRow.safeParse(options.project(item))
          if (!parsed.success || ids.has(parsed.data.spoolId))
            return error('unavailable')
          ids.add(parsed.data.spoolId)
          bytes +=
            Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') +
            (rows.length ? 1 : 0)
          if (bytes > 4 * 1024 * 1024) return error('too-large')
          rows.push(parsed.data)
        }
        const projectedFailure = check()
        if (projectedFailure) {
          release()
          return error(projectedFailure)
        }
        if (
          options.clock.monotonic() -
            observedMono +
            now -
            outcome.observedFrom >=
          SPOOL_INVENTORY_STALE_MS
        )
          return error('expired')
        const observed = {
          observedFrom: outcome.observedFrom,
          observedTo: outcome.observedTo,
        }
        if (request.kind === 'row') {
          const response = reply({
            kind: 'row',
            ...observed,
            row: rows.find((row) => row.spoolId === request.spoolId) ?? null,
          })
          return SpoolInventoryReadReply.safeParse(response).success
            ? response
            : error('too-large')
        }
        snapshot = {
          ...observed,
          rows: rows.sort((a, b) => a.spoolId - b.spoolId),
          deadline:
            observedMono +
            SPOOL_INVENTORY_STALE_MS -
            (now - outcome.observedFrom),
        }
      }
      if (request.kind !== 'page') return error('unavailable')
      if (!snapshot) return error('invalid-cursor')
      if (options.clock.monotonic() >= snapshot.deadline) {
        release()
        return error('expired')
      }
      let index = 0
      if (request.cursor !== null) {
        if (
          !continuation ||
          continuation.token !== request.cursor ||
          continuation.search !== request.search ||
          continuation.limit !== request.limit
        ) {
          release()
          return error('invalid-cursor')
        }
        index = continuation.index
      }
      continuation = null
      const search = request.search.toLowerCase()
      const matches = snapshot.rows.filter((row) =>
        [String(row.spoolId), row.name, row.material, row.location].some(
          (value) => value?.normalize('NFC').toLowerCase().includes(search),
        ),
      )
      const rows: SpoolReadRow[] = []
      let nextCursor: string | null = null
      while (index < matches.length && rows.length < request.limit) {
        const row = matches[index]
        if (!row) break
        const token =
          index + 1 < matches.length
            ? randomBytes(32).toString('base64url')
            : null
        const candidate = reply({
          kind: 'page',
          observedFrom: snapshot.observedFrom,
          observedTo: snapshot.observedTo,
          rows: [...rows, row],
          nextCursor: token,
        })
        if (!SpoolInventoryReadReply.safeParse(candidate).success) {
          if (!rows.length) {
            release()
            return error('too-large')
          }
          break
        }
        rows.push(row)
        index++
        nextCursor = token
      }
      if (nextCursor)
        continuation = {
          token: nextCursor,
          search: request.search,
          limit: request.limit,
          index,
        }
      return reply({
        kind: 'page',
        observedFrom: snapshot.observedFrom,
        observedTo: snapshot.observedTo,
        rows,
        nextCursor,
      })
    } catch {
      release()
      return error('unavailable')
    } finally {
      clearTimeout(timer)
      controller.abort()
      signal?.removeEventListener('abort', abort)
      pending = null
    }
  }
  return { read, close }
}
