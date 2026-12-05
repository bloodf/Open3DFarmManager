// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Browser client for bounded spool inventory reads.
 *
 * It never opens a channel, never falls back to HTTP and never sends commands
 * or writes. The mounting parent supplies the current negotiated transport and
 * a verified operator, admin or owner authority handle; a raw role string, a
 * boolean or a parser acknowledgement is not proof, and the Connector remains
 * authoritative.
 *
 * Adapter seam: a WebRTC data-channel adapter implements `SpoolReadTransport.send`
 * and forwards inbound frames to `receive` with the transport they arrived on.
 * Tests drive a fake port only; passing them does not qualify any live RTC path.
 *
 * Only explicit page, search and current-row requests are sent. One request
 * may be outstanding, each has a 5 s client deadline and nothing retries.
 * Selection is review evidence only and grants no assignment permission.
 */
import {
  SPOOL_READ_FRAME_LIMIT,
  SpoolInventoryReadRequest,
  SpoolReadScope,
  SpoolReadSearch,
  compareSpoolReadReview,
  parseSpoolInventoryReadReply,
  type SpoolInventoryReadReply,
  type SpoolReadRow,
} from '../../../../packages/farm-protocol/src/spool-inventory-read.ts'

export const SPOOL_READ_CLIENT_DEADLINE_MS = 5_000
export const SPOOL_READ_CAPABILITY = 'spool.read/1'
export const SPOOL_READ_PAGE_LIMIT = 2
const ROLES = new Set(['operator', 'admin', 'owner'])
const SCOPE_KEYS = [
  'farmId',
  'agentId',
  'assignmentId',
  'printerKey',
  'serviceId',
] as const
const USED_ID_LIMIT = 1_024
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

type Scope = Readonly<Record<(typeof SCOPE_KEYS)[number], string>>
type ErrorReason = Extract<
  SpoolInventoryReadReply['result'],
  { kind: 'error' }
>['reason']
export type SpoolReadReview = ReturnType<typeof compareSpoolReadReview>

export interface SpoolReadTransport {
  readonly capability: string
  send(wire: string): Promise<void>
}
export interface SpoolReadAuthority {
  /** Opaque verified handle issued by the parent; compared by identity. */
  readonly handle: object
  readonly role: 'operator' | 'admin' | 'owner'
  readonly expiresAt: number
}
export interface SpoolReadContext {
  readonly scope: Scope
  readonly transport: SpoolReadTransport
  readonly transportGeneration: number
  readonly localGeneration: number
  readonly peer: object
  readonly provider: object
  readonly authority: SpoolReadAuthority
}
export interface SpoolReadClientOptions {
  context(): SpoolReadContext | null
  now?(): number
  newRequestId?(): string
  setTimer?(run: () => void, ms: number): unknown
  clearTimer?(handle: unknown): void
}
export type SpoolReadOutcome =
  | 'ok'
  | 'unsupported'
  | 'no-authority'
  | 'busy'
  | 'invalid'
  | 'reset'
  | 'timeout'
  | 'abandoned'
  | 'send-failed'
  | 'error'
  | 'disposed'
/** Observation interval and cursor of the last accepted page result. */
export type SpoolReadPageView = Readonly<{
  observedFrom: number
  observedTo: number
  nextCursor: string | null
}>
/** Observation interval and row of the last accepted current-row result. */
export type SpoolReadCurrentView = Readonly<{
  observedFrom: number
  observedTo: number
  row: Readonly<SpoolReadRow> | null
}>
export interface SpoolReadClientState {
  readonly status: SpoolReadOutcome | 'idle' | 'pending'
  readonly pendingKind: 'page' | 'row' | null
  readonly rows: readonly Readonly<SpoolReadRow>[]
  readonly search: string | null
  readonly hasNextPage: boolean
  readonly selection: Readonly<SpoolReadRow> | null
  readonly currentRow: Readonly<SpoolReadRow> | null
  readonly review: SpoolReadReview | null
  readonly errorReason: ErrorReason | null
  readonly page: SpoolReadPageView | null
  readonly current: SpoolReadCurrentView | null
}

type Tuple = Readonly<{
  scope: Scope
  transport: SpoolReadTransport
  transportGeneration: number
  localGeneration: number
  peer: object
  provider: object
  handle: object
  role: string
  expiresAt: number
}>
type Pending = {
  requestId: string
  kind: 'page' | 'row'
  tuple: Tuple
  search: string
  spoolId: number
  timer: unknown
  resolve(outcome: SpoolReadOutcome): void
}
type Request =
  | { kind: 'page'; search: string; cursor: string | null }
  | { kind: 'row'; spoolId: number }

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function'
const isGeneration = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) >= 0

function withinFrame(wire: unknown): wire is string {
  return (
    typeof wire === 'string' &&
    wire.length <= SPOOL_READ_FRAME_LIMIT &&
    new TextEncoder().encode(wire).length <= SPOOL_READ_FRAME_LIMIT
  )
}

function captureTuple(
  read: () => unknown,
  now: number,
): Tuple | 'unsupported' | 'no-authority' {
  let context: Partial<Record<keyof SpoolReadContext, unknown>>
  try {
    const value = read()
    if (!isObject(value)) return 'unsupported'
    context = value as typeof context
  } catch {
    return 'unsupported'
  }
  const transport = context.transport as SpoolReadTransport | undefined
  const scope = SpoolReadScope.safeParse(context.scope)
  if (
    !isObject(transport) ||
    transport.capability !== SPOOL_READ_CAPABILITY ||
    typeof transport.send !== 'function' ||
    !scope.success ||
    !isGeneration(context.transportGeneration) ||
    !isGeneration(context.localGeneration) ||
    !isObject(context.peer) ||
    !isObject(context.provider)
  )
    return 'unsupported'
  const authority = context.authority as Partial<SpoolReadAuthority> | null
  if (
    !isObject(authority) ||
    !isObject(authority.handle) ||
    typeof authority.role !== 'string' ||
    !ROLES.has(authority.role) ||
    !Number.isSafeInteger(authority.expiresAt) ||
    (authority.expiresAt as number) <= now
  )
    return 'no-authority'
  return Object.freeze({
    scope: Object.freeze({ ...scope.data }),
    transport,
    transportGeneration: context.transportGeneration as number,
    localGeneration: context.localGeneration as number,
    peer: context.peer as object,
    provider: context.provider as object,
    handle: authority.handle,
    role: authority.role,
    expiresAt: authority.expiresAt as number,
  })
}

function sameTuple(a: Tuple, b: Tuple) {
  return (
    SCOPE_KEYS.every((key) => a.scope[key] === b.scope[key]) &&
    a.transport === b.transport &&
    a.transportGeneration === b.transportGeneration &&
    a.localGeneration === b.localGeneration &&
    a.peer === b.peer &&
    a.provider === b.provider &&
    a.handle === b.handle &&
    a.role === b.role &&
    a.expiresAt === b.expiresAt
  )
}

const EMPTY: SpoolReadClientState = Object.freeze({
  status: 'idle',
  pendingKind: null,
  rows: Object.freeze([]),
  search: null,
  hasNextPage: false,
  selection: null,
  currentRow: null,
  review: null,
  errorReason: null,
  page: null,
  current: null,
})

export class SpoolInventoryReadClient {
  #options: Required<SpoolReadClientOptions>
  #state: SpoolReadClientState = EMPTY
  #tuple: Tuple | null = null
  #pending: Pending | null = null
  #nextCursor: string | null = null
  #usedIds = new Set<string>()
  #disposed = false

  constructor(options: SpoolReadClientOptions) {
    this.#options = {
      now: () => Date.now(),
      newRequestId: () => globalThis.crypto.randomUUID(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
      ...options,
    }
  }

  get state(): SpoolReadClientState {
    return this.#state
  }

  requestPage(search: string): Promise<SpoolReadOutcome> {
    if (!SpoolReadSearch.safeParse(search).success)
      return Promise.resolve('invalid')
    return this.#start({ kind: 'page', search, cursor: null })
  }

  requestNextPage(): Promise<SpoolReadOutcome> {
    const { search } = this.#state
    if (this.#nextCursor === null || search === null)
      return Promise.resolve('invalid')
    return this.#start({ kind: 'page', search, cursor: this.#nextCursor })
  }

  requestCurrentRow(): Promise<SpoolReadOutcome> {
    const selection = this.#state.selection
    if (!selection) return Promise.resolve('invalid')
    return this.#start({ kind: 'row', spoolId: selection.spoolId })
  }

  /** Marks a listed row as review evidence. It authorizes no assignment. */
  select(spoolId: number): boolean {
    if (this.#disposed) return false
    if (!this.#currentTupleMatches()) {
      this.#reset('reset')
      return false
    }
    const row = this.#state.rows.find((item) => item.spoolId === spoolId)
    if (!row) return false
    this.#set({ selection: row, currentRow: null, review: null })
    return true
  }

  clearSelection() {
    this.#set({
      selection: null,
      currentRow: null,
      review: null,
      current: null,
    })
  }

  /**
   * Drops every locally held result and abandons an outstanding request. The
   * parent calls it when its authority, transport or selection context stops
   * being current, so no row, cursor or review outlives the context that
   * produced it. A late reply is then ignored by `receive`.
   */
  invalidate() {
    if (this.#disposed) return
    this.#reset('reset')
  }

  /** Stops waiting locally. It never claims the Connector cancelled or resolved anything. */
  cancel() {
    if (this.#pending) this.#finish('abandoned')
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#reset('disposed')
  }

  receive(wire: unknown, via: SpoolReadTransport) {
    const pending = this.#pending
    if (this.#disposed || !pending || via !== pending.tuple.transport) return
    if (!withinFrame(wire)) return
    if (!this.#currentTupleMatches(pending.tuple)) return this.#reset('reset')
    let reply: SpoolInventoryReadReply
    try {
      reply = parseSpoolInventoryReadReply(wire)
    } catch {
      return
    }
    if (reply.requestId !== pending.requestId) return
    if (SCOPE_KEYS.some((key) => reply[key] !== pending.tuple.scope[key]))
      return this.#reset('reset')
    this.#apply(pending, reply.result)
  }

  #apply(pending: Pending, result: SpoolInventoryReadReply['result']) {
    if (result.kind === 'error') {
      const drop = ['scope-changed', 'service-changed', 'expired'].includes(
        result.reason,
      )
      if (drop) this.#clearResults()
      if (result.reason === 'invalid-cursor') this.#nextCursor = null
      this.#set({ errorReason: result.reason, hasNextPage: !!this.#nextCursor })
      return this.#finish('error')
    }
    if (result.kind !== pending.kind) return this.#finish('invalid')
    if (result.kind === 'page') {
      this.#nextCursor = result.nextCursor
      this.#set({
        rows: Object.freeze(result.rows.map((row) => Object.freeze(row))),
        search: pending.search,
        hasNextPage: result.nextCursor !== null,
        errorReason: null,
        page: Object.freeze({
          observedFrom: result.observedFrom,
          observedTo: result.observedTo,
          nextCursor: result.nextCursor,
        }),
      })
      return this.#finish('ok')
    }
    if (result.row && result.row.spoolId !== pending.spoolId)
      return this.#finish('invalid')
    const selection = this.#state.selection
    const currentRow = result.row ? Object.freeze(result.row) : null
    this.#set({
      currentRow,
      review:
        selection?.spoolId === pending.spoolId
          ? compareSpoolReadReview(selection, currentRow)
          : null,
      errorReason: null,
      current: Object.freeze({
        observedFrom: result.observedFrom,
        observedTo: result.observedTo,
        row: currentRow,
      }),
    })
    this.#finish('ok')
  }

  #start(request: Request): Promise<SpoolReadOutcome> {
    if (this.#disposed) return Promise.resolve('disposed')
    if (this.#pending) return Promise.resolve('busy')
    const tuple = captureTuple(this.#options.context, this.#options.now())
    if (typeof tuple === 'string') {
      this.#reset(tuple)
      return Promise.resolve(tuple)
    }
    if (this.#tuple && !sameTuple(this.#tuple, tuple)) this.#reset('reset')
    this.#tuple = tuple
    const requestId = this.#options.newRequestId()
    if (!UUID.test(requestId) || this.#usedIds.has(requestId))
      return Promise.resolve('invalid')
    const parsed = SpoolInventoryReadRequest.safeParse(
      request.kind === 'page'
        ? {
            v: 1,
            t: 'spool.read',
            requestId,
            ...tuple.scope,
            ...request,
            limit: SPOOL_READ_PAGE_LIMIT,
          }
        : { v: 1, t: 'spool.read', requestId, ...tuple.scope, ...request },
    )
    if (!parsed.success) return Promise.resolve('invalid')
    this.#remember(requestId)
    return this.#send(tuple, request, requestId, JSON.stringify(parsed.data))
  }

  #send(
    tuple: Tuple,
    request: Request,
    requestId: string,
    wire: string,
  ): Promise<SpoolReadOutcome> {
    return new Promise((resolve) => {
      const pending: Pending = {
        requestId,
        kind: request.kind,
        tuple,
        search: request.kind === 'page' ? request.search : '',
        spoolId: request.kind === 'row' ? request.spoolId : 0,
        timer: undefined,
        resolve,
      }
      this.#pending = pending
      pending.timer = this.#options.setTimer(() => {
        if (this.#pending === pending) this.#finish('timeout')
      }, SPOOL_READ_CLIENT_DEADLINE_MS)
      this.#set({ status: 'pending', pendingKind: request.kind })
      let sent: Promise<void>
      try {
        sent = Promise.resolve(tuple.transport.send(wire))
      } catch {
        sent = Promise.reject(new Error('send failed'))
      }
      sent.then(
        () => {
          if (this.#pending !== pending) return
          if (!this.#currentTupleMatches(pending.tuple)) this.#reset('reset')
        },
        () => {
          if (this.#pending === pending) this.#finish('send-failed')
        },
      )
    })
  }

  #currentTupleMatches(expected = this.#tuple) {
    if (!expected) return false
    const current = captureTuple(this.#options.context, this.#options.now())
    return typeof current !== 'string' && sameTuple(expected, current)
  }

  #finish(outcome: SpoolReadOutcome) {
    const pending = this.#pending
    if (!pending) return
    this.#pending = null
    this.#options.clearTimer(pending.timer)
    this.#set({ status: outcome, pendingKind: null })
    pending.resolve(outcome)
  }

  #clearResults() {
    this.#nextCursor = null
    this.#set({
      rows: EMPTY.rows,
      search: null,
      hasNextPage: false,
      selection: null,
      currentRow: null,
      review: null,
      page: null,
      current: null,
    })
  }

  #reset(outcome: SpoolReadOutcome) {
    this.#tuple = null
    this.#clearResults()
    this.#set({ errorReason: null })
    if (this.#pending) this.#finish(outcome)
    else this.#set({ status: outcome })
  }

  #remember(requestId: string) {
    this.#usedIds.add(requestId)
    if (this.#usedIds.size > USED_ID_LIMIT)
      this.#usedIds.delete(this.#usedIds.values().next().value as string)
  }

  #set(patch: Partial<SpoolReadClientState>) {
    this.#state = Object.freeze({ ...this.#state, ...patch })
  }
}
