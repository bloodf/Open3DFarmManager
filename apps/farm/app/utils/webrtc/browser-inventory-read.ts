// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Browser lifecycle adapter for the bounded spool inventory read client.
 *
 * It owns one `SpoolInventoryReadClient` and supplies it from the real
 * authenticated carrier: the current-role issuer grant held by
 * `AuthenticatedBrowserSignallingClient`, the admitted binding of the live
 * transport, and the service the page actually selected. It opens no channel,
 * creates no second read client, issues no role and never falls back to HTTP.
 *
 * Eligibility is the conjunction of the current-server grant, the admitted
 * binding, the fresh carrier lifetime and a service match. Browser support, a
 * channel ACK, a parsed role or a component boolean never grants access: with
 * no grant, no selection or a mismatch, no tuple exists and nothing is sent.
 *
 * The service id in the grant is a relayed Connector assertion. It is compared
 * against the trusted live service the page selected and never adopted as a new
 * scope.
 */
import {
  SPOOL_READ_CAPABILITY,
  SpoolInventoryReadClient,
  type SpoolReadClientState,
  type SpoolReadContext,
  type SpoolReadOutcome,
  type SpoolReadTransport,
} from '../spool-inventory-read-client.ts'
import type { ReadonlyInventoryAdapter } from '../../../../../packages/connector/src/webrtc/signalling-client-channel.ts'
import type { ExpandedInventoryServerControl } from '../../../../../packages/farm-protocol/src/expanded-inventory-negotiation.ts'
import type { SpoolInventoryReadReply } from '../../../../../packages/farm-protocol/src/spool-inventory-read.ts'
import type { BrowserInventoryGrant } from './authenticated-signalling-client.ts'

/** The authenticated signalling surface this adapter reads. It grants nothing. */
export type BrowserInventoryChannel = Readonly<{
  requestInventory(input: {
    assignmentId: string
    printerKey: string
    serviceId: string
  }): boolean
  inventoryGrant(): BrowserInventoryGrant | null
  onInventoryChange(listener: () => void): () => void
  onInventoryReply(
    listener: (reply: SpoolInventoryReadReply) => void,
  ): () => void
  requestInventoryRead(input: unknown): boolean
}>

/** The trusted assignment and live service the page selected right now. */
export type SelectedInventoryService = Readonly<{
  assignmentId: string
  printerKey: string
  serviceId: string
}>

export type BrowserInventoryReadOptions = Readonly<{
  selection(): SelectedInventoryService | null
  viewGeneration(): number
  now?(): number
  newRequestId?(): string
  setTimer?(run: () => void, ms: number): unknown
  clearTimer?(handle: unknown): void
}>

/** Support observation only. It never authorizes a read. */
export type BrowserInventorySupport = 'unknown' | 'supported' | 'unavailable'

export type BrowserInventoryRead = Readonly<{
  /** Handed to `AuthenticatedBrowserSignallingClient` so controls are observed. */
  adapter: ReadonlyInventoryAdapter
  support: BrowserInventorySupport
  state: SpoolReadClientState
  /** Bumped whenever held results are dropped, so views drop their own drafts. */
  generation: number
  attach(channel: BrowserInventoryChannel | null): void
  /** Re-reads the page selection and drops results when its context changed. */
  refresh(): void
  eligible(): boolean
  /** Sends the one selected intent on the current authenticated transport. */
  open(): boolean
  requestPage(search: string): Promise<SpoolReadOutcome>
  requestNextPage(): Promise<SpoolReadOutcome>
  requestCurrentRow(): Promise<SpoolReadOutcome>
  select(spoolId: number): boolean
  clearSelection(): void
  subscribe(listener: () => void): () => void
  dispose(): void
}>

const SEPARATOR = '\u0000'
/** Roles an expanded read may use. A viewer or unknown role builds no tuple. */
const ADMITTED_ROLES: ReadonlySet<string> = new Set([
  'operator',
  'admin',
  'owner',
])

export function createBrowserInventoryRead(
  options: BrowserInventoryReadOptions,
): BrowserInventoryRead {
  let channel: BrowserInventoryChannel | null = null
  let transport: SpoolReadTransport | null = null
  let transportGeneration = 0
  let generation = 0
  let support: BrowserInventorySupport = 'unknown'
  let lastKey = ''
  let syncing = false
  let disposed = false
  let providerKey = ''
  let provider: object = Object.freeze({})
  const listeners = new Set<() => void>()
  const detach: (() => void)[] = []

  const client = new SpoolInventoryReadClient({
    ...options,
    context: () => currentContext(),
  })

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A view listener must not break the read lifecycle.
      }
    }
  }

  function providerFor(key: string): object {
    if (key !== providerKey) {
      providerKey = key
      provider = Object.freeze({})
    }
    return provider
  }

  /**
   * Pure: it reads current trusted state and never mutates. Returning null
   * leaves the read client with no tuple, so it refuses before sending.
   */
  function currentContext(): SpoolReadContext | null {
    const active = channel
    if (!active || !transport) return null
    const grant = active.inventoryGrant()
    const selection = options.selection()
    if (!grant || !selection) return null
    const { claims } = grant
    const { statement } = grant.context
    // The relayed Connector assertion must match the service the page actually
    // selected, and the grant must stay bound to that exact assignment.
    if (
      grant.context.provenance !== 'connector-assertion' ||
      !ADMITTED_ROLES.has(claims.farm_role) ||
      claims.assignment_id !== selection.assignmentId ||
      claims.printer_key !== selection.printerKey ||
      claims.service_id !== selection.serviceId ||
      statement.assignment_id !== selection.assignmentId ||
      statement.printer_key !== selection.printerKey ||
      statement.current_service_id !== selection.serviceId
    )
      return null
    const localGeneration = options.viewGeneration()
    if (!Number.isSafeInteger(localGeneration) || localGeneration < 0)
      return null
    return {
      scope: {
        farmId: claims.farm_id,
        agentId: claims.agent_id,
        assignmentId: claims.assignment_id,
        printerKey: claims.printer_key,
        serviceId: claims.service_id,
      },
      transport,
      transportGeneration,
      localGeneration,
      // The admitted binding of this exact transport; a new admission is a new peer.
      peer: grant.binding,
      // Provider instance identity from the relayed statement, never a role.
      provider: providerFor(
        `${selection.serviceId}${SEPARATOR}${statement.service_epoch}`,
      ),
      authority: {
        // Compared by identity, so a new observation invalidates the old tuple.
        handle: grant,
        role: claims.farm_role,
        expiresAt: Math.min(claims.expires_at, statement.expires_at),
      },
    }
  }

  function contextKey(): string {
    const selection = options.selection()
    return [
      channel ? 'live' : 'none',
      transportGeneration,
      channel?.inventoryGrant()?.wire ?? '',
      selection?.assignmentId ?? '',
      selection?.printerKey ?? '',
      selection?.serviceId ?? '',
      options.viewGeneration(),
    ].join(SEPARATOR)
  }

  /**
   * Drops every held row, cursor, review and pending request when the transport,
   * grant, assignment, service or view generation stopped being current. A late
   * reply is then ignored because the read client has no pending request.
   */
  function sync() {
    if (syncing) return
    syncing = true
    try {
      const key = contextKey()
      if (key === lastKey) return
      lastKey = key
      client.invalidate()
      generation++
    } finally {
      syncing = false
    }
  }

  function makeTransport(active: BrowserInventoryChannel): SpoolReadTransport {
    return Object.freeze({
      capability: SPOOL_READ_CAPABILITY,
      send(wire: string) {
        let parsed: unknown
        try {
          parsed = JSON.parse(wire)
        } catch {
          return Promise.reject(new Error('inventory read wire'))
        }
        // The signalling client revalidates the request against the current
        // grant and the Connector stays authoritative on every read.
        return active.requestInventoryRead(parsed)
          ? Promise.resolve()
          : Promise.reject(new Error('inventory read refused'))
      },
    })
  }

  function attach(next: BrowserInventoryChannel | null) {
    if (disposed) return
    while (detach.length) detach.pop()?.()
    channel = next
    transport = null
    support = 'unknown'
    transportGeneration++
    if (next) {
      transport = makeTransport(next)
      detach.push(
        next.onInventoryChange(() => {
          sync()
          notify()
        }),
      )
      detach.push(
        next.onInventoryReply((reply) => {
          const via = transport
          if (!via) return
          client.receive(JSON.stringify(reply), via)
          sync()
          notify()
        }),
      )
    }
    sync()
    notify()
  }

  const adapter: ReadonlyInventoryAdapter = Object.freeze({
    onControl(control: ExpandedInventoryServerControl) {
      const observed: BrowserInventorySupport =
        control.t === 'rtc.inventory-support'
          ? 'supported'
          : control.t === 'rtc.inventory-unavailable'
            ? 'unavailable'
            : support
      if (observed === support) return
      support = observed
      notify()
    },
  })

  return {
    adapter,
    get support() {
      return support
    },
    get state() {
      return client.state
    },
    get generation() {
      return generation
    },
    attach,
    refresh() {
      sync()
      notify()
    },
    eligible: () => currentContext() !== null,
    open() {
      const active = channel
      const selection = options.selection()
      if (!active || !selection) return false
      return active.requestInventory({
        assignmentId: selection.assignmentId,
        printerKey: selection.printerKey,
        serviceId: selection.serviceId,
      })
    },
    requestPage: (search: string) => client.requestPage(search),
    requestNextPage: () => client.requestNextPage(),
    requestCurrentRow: () => client.requestCurrentRow(),
    select: (spoolId: number) => client.select(spoolId),
    clearSelection: () => client.clearSelection(),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      while (detach.length) detach.pop()?.()
      channel = null
      transport = null
      listeners.clear()
      client.dispose()
    },
  }
}
