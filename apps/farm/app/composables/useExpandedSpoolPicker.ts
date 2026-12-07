// SPDX-License-Identifier: AGPL-3.0-or-later
import { getCurrentInstance, onBeforeUnmount, shallowRef } from 'vue'
import {
  createBrowserInventoryRead,
  type BrowserInventoryChannel,
  type BrowserInventoryRead,
} from '../utils/webrtc/browser-inventory-read.ts'
import type { ReadonlyInventoryAdapter } from '../../../../packages/connector/src/webrtc/signalling-client-channel.ts'
import type { SpoolInventoryReadReply } from '../../../../packages/farm-protocol/src/spool-inventory-read.ts'
import type { SpoolReadClientState } from '../utils/spool-inventory-read-client.ts'

type Result = SpoolInventoryReadReply['result']
type PageResult = Extract<Result, { kind: 'page' }>
type RowResult = Extract<Result, { kind: 'row' }>

/** The assignment and trusted live service the page selected for this picker. */
export type ExpandedSpoolPickerTarget = Readonly<{
  agentId: string
  assignmentId: string
  printerKey: string
  serviceId: string
}>

export type ExpandedSpoolPickerStatus =
  'empty' | 'loading' | 'refused' | 'expired' | 'changed-generation' | 'ready'

/** Presentation inputs of the already built `ExpandedSpoolPicker`. */
export type ExpandedSpoolPickerView = Readonly<{
  /** Whether this assignment's picker is the one currently expanded. */
  expanded: boolean
  eligible: boolean
  generation: number
  status: ExpandedSpoolPickerStatus
  page: { generation: number; result: PageResult } | null
  /** No cursor history is kept, so there is never a previous page to show. */
  hasPrevious: false
  review: { generation: number; result: RowResult } | null
}>

export type ExpandedSpoolPickerIntent = Readonly<{ generation: number }>

export type ExpandedSpoolPickerController = Readonly<{
  view: ExpandedSpoolPickerView
  openPicker(): void
  closePicker(): void
  search(intent: ExpandedSpoolPickerIntent & { search: string }): void
  next(intent: ExpandedSpoolPickerIntent): void
  previous(intent: ExpandedSpoolPickerIntent): void
  select(intent: ExpandedSpoolPickerIntent & { spoolId: number }): void
  review(intent: ExpandedSpoolPickerIntent & { spoolId: number }): void
}>

const REFUSED = new Set<SpoolReadClientState['status']>([
  'unsupported',
  'no-authority',
  'reset',
  'disposed',
  'send-failed',
])

function statusOf(state: SpoolReadClientState): ExpandedSpoolPickerStatus {
  if (state.status === 'pending' || state.status === 'busy') return 'loading'
  if (state.status === 'ok') return 'ready'
  if (state.status === 'timeout') return 'expired'
  if (state.status === 'error') {
    if (state.errorReason === 'expired') return 'expired'
    if (
      state.errorReason === 'scope-changed' ||
      state.errorReason === 'service-changed'
    )
      return 'changed-generation'
    return 'refused'
  }
  return REFUSED.has(state.status) ? 'refused' : 'empty'
}

/**
 * Owns one browser inventory read adapter per Connector transport and exposes
 * the picker presentation for the single assignment the user expanded.
 *
 * It never grants access: with no current-server grant, no admitted binding, no
 * fresh carrier or a service that does not match the selected live service, no
 * tuple exists and no read is sent.
 */
export function useExpandedSpoolPicker(input: {
  resolve(assignmentId: string): ExpandedSpoolPickerTarget | null
  viewGeneration(): number
}) {
  const open = shallowRef<string | null>(null)
  const revision = shallowRef(0)
  const reads = new Map<string, BrowserInventoryRead>()
  const controllers = new Map<string, ExpandedSpoolPickerController>()
  let disposed = false

  function dispose() {
    if (disposed) return
    disposed = true
    open.value = null
    for (const read of reads.values()) read.dispose()
    reads.clear()
    controllers.clear()
  }
  // Inside a component the adapter teardown follows the component lifetime.
  if (getCurrentInstance()) onBeforeUnmount(dispose)

  function readFor(agentId: string): BrowserInventoryRead {
    let read = reads.get(agentId)
    if (read) return read
    read = createBrowserInventoryRead({
      selection() {
        const assignmentId = open.value
        const target = assignmentId ? input.resolve(assignmentId) : null
        // An adapter only ever serves its own Connector's transport.
        return target && target.agentId === agentId
          ? {
              assignmentId: target.assignmentId,
              printerKey: target.printerKey,
              serviceId: target.serviceId,
            }
          : null
      },
      viewGeneration: input.viewGeneration,
    })
    read.subscribe(() => {
      revision.value++
    })
    reads.set(agentId, read)
    return read
  }

  function buildView(assignmentId: string): ExpandedSpoolPickerView {
    // Tracked so the view recomputes whenever the adapter or selection changed.
    void revision.value
    const target = input.resolve(assignmentId)
    const read = target ? reads.get(target.agentId) : undefined
    if (!read || open.value !== assignmentId)
      return {
        expanded: false,
        eligible: false,
        generation: 0,
        status: 'refused',
        page: null,
        hasPrevious: false,
        review: null,
      }
    const { state, generation } = read
    return {
      expanded: true,
      eligible: read.eligible(),
      generation,
      status: statusOf(state),
      page: state.page
        ? {
            generation,
            result: {
              kind: 'page',
              observedFrom: state.page.observedFrom,
              observedTo: state.page.observedTo,
              rows: [...state.rows],
              nextCursor: state.page.nextCursor,
            },
          }
        : null,
      hasPrevious: false,
      review: state.current
        ? {
            generation,
            result: {
              kind: 'row',
              observedFrom: state.current.observedFrom,
              observedTo: state.current.observedTo,
              row: state.current.row,
            },
          }
        : null,
    }
  }

  function closePicker() {
    open.value = null
    for (const read of reads.values()) read.refresh()
    revision.value++
  }

  function openPicker(assignmentId: string) {
    const target = input.resolve(assignmentId)
    if (!target || disposed) return
    open.value = assignmentId
    // Every adapter re-reads the selection, so another Connector's held rows go.
    for (const read of reads.values()) read.refresh()
    // One selected intent on this exact authenticated transport.
    readFor(target.agentId).open()
    revision.value++
  }

  function controllerFor(
    assignmentId: string,
  ): ExpandedSpoolPickerController | null {
    void revision.value
    // No trusted live service for this assignment means no expanded picker at
    // all; the legacy status, camera and known-reference view stay intact.
    if (!input.resolve(assignmentId)) return null
    let controller = controllers.get(assignmentId)
    if (!controller) {
      const current = (intent: ExpandedSpoolPickerIntent) => {
        const target = input.resolve(assignmentId)
        const read = target ? reads.get(target.agentId) : undefined
        // An intent from an older context is dropped, never replayed.
        return read && intent.generation === read.generation ? read : null
      }
      controller = Object.freeze({
        // A getter, so the picker always reads the current adapter state.
        get view() {
          return buildView(assignmentId)
        },
        openPicker: () => openPicker(assignmentId),
        closePicker,
        search: (intent) => {
          void current(intent)?.requestPage(intent.search)
        },
        next: (intent) => {
          void current(intent)?.requestNextPage()
        },
        // No cursor history is kept, so there is nothing to step back to.
        previous: () => {},
        select: (intent) => {
          current(intent)?.select(intent.spoolId)
        },
        review: (intent) => {
          const read = current(intent)
          if (read?.state.selection?.spoolId !== intent.spoolId) return
          void read.requestCurrentRow()
        },
      })
      controllers.set(assignmentId, controller)
    }
    return controller
  }

  return {
    /** Handed to the feed so negotiation controls are observed for this agent. */
    adapterFor: (agentId: string): ReadonlyInventoryAdapter | undefined =>
      readFor(agentId).adapter,
    attach(agentId: string, channel: BrowserInventoryChannel | null) {
      if (disposed) return
      readFor(agentId).attach(channel)
      revision.value++
    },
    controllerFor,
    isOpen: (assignmentId: string) => open.value === assignmentId,
    openPicker,
    closePicker,
    dispose,
  }
}
