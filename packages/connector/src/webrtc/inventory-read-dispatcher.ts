// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  authenticateExpandedInventoryObservation,
  type AuthenticatedExpandedInventoryObservation,
  type ExpandedInventoryClock,
  type ExpandedInventoryObservationLocalState,
} from '../../../farm-protocol/src/expanded-inventory-attestation.ts'
import {
  parseSpoolInventoryReadRequest,
  SpoolInventoryReadReply,
} from '../../../farm-protocol/src/spool-inventory-read.ts'
import { createSpoolInventoryReadSession } from '../spoolman/inventory-read-session.ts'
import { projectSpoolSummary } from '../runtime/spool-inventory.ts'
import type { createSpoolmanProvider } from '../runtime/spoolman-provider.ts'
import type { InventoryServiceObservation } from '../runtime/inventory-service-observation.ts'

type Provider = ReturnType<typeof createSpoolmanProvider>
type Consumption = Parameters<Parameters<Provider['consumeCurrent']>[1]>[0]

type ObservationContext = ExpandedInventoryObservationLocalState['context']
type DispatcherOptions = {
  clock: ExpandedInventoryClock
  provider: Provider
  currentService: (
    scope: ObservationContext['scope'],
  ) => Promise<InventoryServiceObservation | null>
  port: { emit: (wire: string) => void; close: () => void }
  currentPeer: () => object | null
}

/** Dispatch only within the authenticated scope and current peer. */
export async function createInventoryReadDispatcher(
  input: DispatcherOptions &
    (
      | {
          attestation: unknown
          localCurrent: () => ExpandedInventoryObservationLocalState | null
          service: InventoryServiceObservation
        }
      | {
          observation: AuthenticatedExpandedInventoryObservation
          context: ObservationContext
        }
    ),
) {
  const observation =
    'observation' in input
      ? input.observation
      : await authenticateExpandedInventoryObservation(
          input.attestation,
          input.localCurrent,
          input.clock,
        )
  const localContext =
    'context' in input ? input.context : input.localCurrent()?.context
  const peer = input.currentPeer()
  const identity = input.provider.currentService()
  if (!observation?.isCurrent() || !localContext || !peer || !identity)
    return null
  const { claims } = observation
  const scope = {
    farmId: claims.farm_id,
    agentId: claims.agent_id,
    assignmentId: claims.assignment_id,
    printerKey: claims.printer_key,
    serviceId: claims.service_id,
  }
  let service = 'service' in input ? input.service : null
  const matchesService = (value: InventoryServiceObservation | null) =>
    !!value &&
    value.farmId === scope.farmId &&
    value.agentId === scope.agentId &&
    value.assignmentId === scope.assignmentId &&
    value.printerKey === scope.printerKey &&
    value.serviceId === scope.serviceId &&
    value.epoch === identity.epoch &&
    value.configurationRevision === localContext.configuration_revision
  let closed = false
  let pending = false
  let generation: number | undefined
  let lifecycle: object | undefined
  const abort = new AbortController()
  const context = {
    ...scope,
    sessionIdentity: observation.claims.binding_digest,
    viewGeneration: 0,
    providerIdentity: identity,
  }
  const live = () =>
    !closed &&
    observation.isCurrent() &&
    input.currentPeer() === peer &&
    input.provider.currentService() === identity
  // Session observation is supplied only while inside the provider's owned consumer.
  let activeConsumption: Consumption | null = null
  let prepared: ReturnType<
    typeof createSpoolInventoryReadSession<
      Parameters<typeof projectSpoolSummary>[0]
    >
  > | null = null
  let expiry: ReturnType<typeof setTimeout> | undefined
  let watch: ReturnType<typeof setTimeout> | undefined
  function close() {
    if (closed) return
    closed = true
    clearTimeout(expiry)
    clearTimeout(watch)
    abort.abort()
    prepared?.close()
    prepared = null
    input.port.close()
  }
  async function bounded<T>(work: Promise<T>): Promise<T | null> {
    if (abort.signal.aborted) return null
    let cancel = () => {}
    const stopped = new Promise<null>((resolve) => {
      cancel = () => resolve(null)
      abort.signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      return await Promise.race([work, stopped])
    } finally {
      abort.signal.removeEventListener('abort', cancel)
    }
  }
  async function current() {
    try {
      if (!live()) return false
      service ??= await bounded(input.currentService(scope))
      if (
        !service ||
        !matchesService(service) ||
        !(await bounded(service.isCurrent())) ||
        !live()
      )
        return false
      const value = await bounded(input.currentService(scope))
      return (
        live() &&
        matchesService(value) &&
        !!value &&
        (await bounded(value.isCurrent())) &&
        live()
      )
    } catch {
      return false
    }
  }
  const sample = input.clock.sample()
  if (!sample) {
    close()
    return null
  }
  expiry = setTimeout(
    close,
    Math.max(
      0,
      Math.min(
        observation.claims.expires_at - sample.wall,
        localContext.monotonic_deadline - sample.monotonic,
      ),
    ),
  )
  if (!(await current())) {
    close()
    return null
  }
  const admitted = input.provider.consumeCurrent(scope, ({ qualification }) => {
    generation = qualification.generation
    lifecycle = qualification.lifecycle
    return true
  })
  if (!admitted || !live()) {
    close()
    return null
  }
  async function monitor() {
    if (!(await current())) {
      close()
      return
    }
    const valid = input.provider.consumeCurrent(
      scope,
      ({ qualification }) =>
        generation === undefined ||
        (generation === qualification.generation &&
          lifecycle === qualification.lifecycle),
    )
    if (!valid) {
      close()
      return
    }
    if (!closed)
      watch = setTimeout(() => {
        void monitor()
      }, 50)
  }
  watch = setTimeout(() => {
    void monitor()
  }, 50)
  const seen = new Set<string>()
  return Object.freeze({
    close,
    async dispatch(wire: string): Promise<void> {
      if (closed || pending) return
      pending = true
      const timeout = setTimeout(close, 5000)
      try {
        const request = parseSpoolInventoryReadRequest(wire)
        if (seen.has(request.requestId) || seen.size >= 256) {
          close()
          return
        }
        if (
          Object.entries(scope).some(
            ([key, value]) => Reflect.get(request, key) !== value,
          )
        ) {
          close()
          return
        }
        seen.add(request.requestId)
        if (!(await current())) {
          close()
          return
        }
        const result = await input.provider.consumeCurrent(
          scope,
          async (consumption) => {
            const { qualification } = consumption
            if (generation === undefined) {
              generation = qualification.generation
              lifecycle = qualification.lifecycle
            }
            if (
              generation !== qualification.generation ||
              lifecycle !== qualification.lifecycle ||
              !(await current()) ||
              !qualification.isCurrent()
            )
              return null
            if (!prepared)
              prepared = createSpoolInventoryReadSession({
                context,
                currentContext: () =>
                  live() && activeConsumption?.qualification.isCurrent()
                    ? context
                    : null,
                observation: () =>
                  activeConsumption &&
                  activeConsumption.qualification.isCurrent()
                    ? {
                        items: activeConsumption.inventory.items,
                        observedFrom: activeConsumption.qualification.startedAt,
                        observedTo: activeConsumption.qualification.finishedAt,
                      }
                    : null,
                project: projectSpoolSummary,
                clock: {
                  wall: () => input.clock.sample()?.wall ?? Infinity,
                  monotonic: () => input.clock.sample()?.monotonic ?? Infinity,
                },
                signal: abort.signal,
              })
            activeConsumption = consumption
            try {
              const reply = await prepared.read(wire, abort.signal)
              if (!(await current()) || !qualification.isCurrent()) return null
              return { reply, isCurrent: qualification.isCurrent }
            } finally {
              activeConsumption = null
            }
          },
        )
        if (!result || !(await current())) {
          close()
          return
        }
        // No await between the last provider/peer check and emission.
        const emitted = input.provider.consumeCurrent(
          scope,
          ({ qualification }) => {
            if (
              !live() ||
              !result.isCurrent() ||
              generation !== qualification.generation ||
              lifecycle !== qualification.lifecycle ||
              !qualification.isCurrent()
            )
              return false
            input.port.emit(
              JSON.stringify(SpoolInventoryReadReply.parse(result.reply)),
            )
            return true
          },
        )
        if (!emitted) close()
      } catch {
        close()
      } finally {
        clearTimeout(timeout)
        pending = false
      }
    },
  })
}
