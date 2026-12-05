import type { AgentRuntimeConfig } from '../config/runtime.ts'
import type { readDurableRevision } from '../provisioning/revision.ts'
import type { createSpoolmanProvider } from './spoolman-provider.ts'

type Scope = Readonly<{ farmId: string; agentId: string }>
type Assignment = Readonly<{ assignmentId: string; printerKey: string }>
type Provider = ReturnType<typeof createSpoolmanProvider>

/** A trusted runtime activation, never a browser selector or stored receipt. */
export type InventoryServiceRuntime = Scope &
  Readonly<{
    configurationRevision: number
    collection: Pick<AgentRuntimeConfig['collection'], 'spoolman'>
    assignments: readonly Pick<
      AgentRuntimeConfig['assignments'][number],
      'farm_id' | 'agent_id' | 'assignment_id' | 'printer_key'
    >[]
    provider: Provider | null
  }>

export type InventoryServiceObservation = Scope &
  Assignment &
  Readonly<{
    serviceId: string
    epoch: string
    configurationRevision: number
    isCurrent: () => Promise<boolean>
  }>

/** Inactive source for a future service-proof signer. Does not grant read authority.
 * The owner supplies the live activation and its committed durable revision.
 * No provider is constructed and no inventory/network request is made here.
 */
export function createInventoryServiceObservationSource(input: {
  scope: Scope
  currentRuntime: () => InventoryServiceRuntime | null
  readDurableRevision: () =>
    | ReturnType<typeof readDurableRevision>
    | Promise<ReturnType<typeof readDurableRevision>>
}) {
  const scope = Object.freeze({
    farmId: input.scope.farmId,
    agentId: input.scope.agentId,
  })
  return Object.freeze({
    async current(
      assignment: Assignment,
    ): Promise<InventoryServiceObservation | null> {
      // Copy the selector before any await; it only selects trusted assignments.
      const selected = Object.freeze({
        assignmentId: assignment.assignmentId,
        printerKey: assignment.printerKey,
      })
      try {
        const runtime = input.currentRuntime()
        const provider = runtime?.provider
        const section = runtime?.collection.spoolman
        const service = provider?.currentService()
        if (!runtime || !provider || !section || !service) return null
        const revision = runtime.configurationRevision
        let invalid = false
        function live() {
          if (invalid) return false
          const current = input.currentRuntime()
          const configured = current?.collection.spoolman
          const identity = provider?.currentService()
          const matches =
            current === runtime &&
            current?.farmId === scope.farmId &&
            current?.agentId === scope.agentId &&
            current?.configurationRevision === revision &&
            current?.provider === provider &&
            configured === section &&
            configured?.farmId === scope.farmId &&
            configured?.serviceId === service?.serviceId &&
            identity === service &&
            identity?.farmId === scope.farmId &&
            Number.isSafeInteger(revision) &&
            revision >= 0 &&
            current.assignments.some(
              (value) =>
                value.farm_id === scope.farmId &&
                value.agent_id === scope.agentId &&
                value.assignment_id === selected.assignmentId &&
                value.printer_key === selected.printerKey,
            )
          if (!matches) invalid = true
          return matches
        }
        async function isCurrent() {
          try {
            if (!live()) return false
            const durable = await input.readDurableRevision()
            if (!live() || durable !== revision) {
              invalid = true
              return false
            }
            return true
          } catch {
            invalid = true
            return false
          }
        }
        if (!(await isCurrent())) return null
        // Recheck after the asynchronous check's own continuation as well.
        if (!live()) return null
        return Object.freeze({
          ...scope,
          ...selected,
          serviceId: service.serviceId,
          epoch: service.epoch,
          configurationRevision: revision,
          isCurrent,
        })
      } catch {
        return null
      }
    },
  })
}
