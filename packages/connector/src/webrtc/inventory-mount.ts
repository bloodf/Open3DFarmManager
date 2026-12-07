// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  authenticateExpandedInventoryObservation,
  type AuthenticatedExpandedInventoryObservation,
  type ExpandedInventoryClock,
  type ExpandedInventoryObservationChallenge,
  type ExpandedInventoryObservationLocalState,
} from '../../../farm-protocol/src/expanded-inventory-attestation.ts'
import type { createInventoryServiceObservationSource } from '../runtime/inventory-service-observation.ts'
import type { createSpoolmanProvider } from '../runtime/spoolman-provider.ts'
import type { createInventoryPurposeKeySource } from './inventory-purpose-key-source.ts'
import { createInventoryReadDispatcher } from './inventory-read-dispatcher.ts'
import type {
  createInventoryServiceResponder,
  InventoryServiceRecordHandle,
  InventoryServiceResponderContext,
} from './inventory-service-responder.ts'
import type { ConnectorInventoryMount } from './readonly-peer.ts'
import type { ConnectorInventoryAdapter } from './signalling-client-channel.ts'

/** One Connector-owned mount per authenticated signalling socket. */
export function createConnectorInventoryMount(input: {
  responder: ReturnType<typeof createInventoryServiceResponder>
  keys: ReturnType<typeof createInventoryPurposeKeySource>
  source: ReturnType<typeof createInventoryServiceObservationSource>
  provider: () => ReturnType<typeof createSpoolmanProvider> | null
  clock: ExpandedInventoryClock
}) {
  let supportedTransport: string | undefined
  let admission: InventoryServiceResponderContext | null = null
  let settleAdmission: () => void = () => {}
  const admissionReady = new Promise<void>((resolve) => {
    settleAdmission = resolve
  })
  let pending: InventoryServiceRecordHandle | undefined
  let challenged = false
  let closed = false
  let grant:
    | {
        wire: string
        observation: AuthenticatedExpandedInventoryObservation
        context: ExpandedInventoryObservationLocalState['context']
      }
    | undefined
  let opened = false

  function close() {
    if (closed) return
    closed = true
    supportedTransport = undefined
    admission = null
    pending = undefined
    grant = undefined
    input.responder.update(null)
    settleAdmission()
  }

  const adapter: ConnectorInventoryAdapter = {
    async onControl(control, sendProof) {
      if (closed) return
      if (control.t === 'rtc.inventory-support') {
        supportedTransport = control.transport_id
        return
      }
      if (control.t === 'rtc.inventory-unavailable') {
        close()
        return
      }
      if (supportedTransport !== control.transport_id) return
      if (control.t === 'connector.inventory-service-challenge') {
        if (challenged) return
        challenged = true
        await admissionReady
        if (!admission || closed) return
        const [proof, lease] = await Promise.all([
          input.responder.respond(control.wire),
          input.keys.current() ?? input.keys.refresh(),
        ])
        if (closed || !proof || !lease?.isCurrent()) return
        pending = proof.recordHandle
        sendProof({
          v: 1,
          t: 'connector.inventory-service-proof',
          transport_id: control.transport_id,
          wire: proof.wire,
        })
        return
      }
      if (control.t !== 'connector.inventory-role-observation') return
      const handle = pending
      pending = undefined
      const admitted = admission
      const lease = input.keys.current()
      if (!handle || !admitted || !lease) return
      const statement = await input.responder.pendingRecord(handle)
      const now = input.clock.sample()
      if (!statement || !now || admission !== admitted || !lease.isCurrent())
        return
      const assignment = Object.freeze({
        assignmentId: statement.assignment_id,
        printerKey: statement.printer_key,
        agentId: statement.agent_id,
      })
      const challenge: ExpandedInventoryObservationChallenge = Object.freeze({
        challenge_id: statement.challenge_id,
        binding_digest: statement.binding_digest,
        assignment,
        service_id: statement.current_service_id,
        service_epoch: statement.service_epoch,
        configuration_revision: statement.configuration_revision,
        issued_at: statement.issued_at,
        expires_at: statement.expires_at,
        monotonic_deadline: Math.min(
          admitted.deadline.monotonic -
            (admitted.deadline.wall - statement.expires_at),
          now.monotonic + statement.expires_at - now.wall,
        ),
      })
      const context: ExpandedInventoryObservationLocalState['context'] = {
        binding: admitted.binding,
        assignments: admitted.assignments,
        scope: {
          ...assignment,
          farmId: statement.farm_id,
          serviceId: statement.current_service_id,
        },
        service_epoch: statement.service_epoch,
        configuration_revision: statement.configuration_revision,
        valid_until: Math.min(admitted.deadline.wall, lease.expiresAt),
        monotonic_deadline: admitted.deadline.monotonic,
        admitted: true,
        expanded_revalidation_current: true,
        invalidated: false,
      }
      let consumed = false
      const local: ExpandedInventoryObservationLocalState = {
        context,
        pin: lease.pin,
        challenge,
        consumeChallenge(record) {
          if (!localCurrent() || consumed || record !== challenge) return false
          consumed = true
          return true
        },
      }
      function localCurrent() {
        return admission === admitted && !closed && lease?.isCurrent()
          ? local
          : null
      }
      const observation = await authenticateExpandedInventoryObservation(
        control.wire,
        localCurrent,
        input.clock,
      )
      if (observation?.isCurrent())
        grant = { wire: control.wire, observation, context }
    },
  }

  return {
    adapter,
    admit(value: InventoryServiceResponderContext) {
      if (!closed && input.responder.update(value)) admission = value
      settleAdmission()
    },
    close,
    mount(transportId: () => string | undefined): ConnectorInventoryMount {
      return {
        supported: () =>
          supportedTransport !== undefined &&
          transportId() === supportedTransport,
        eligible: () => grant?.observation.isCurrent() === true,
        async open({ attestation, port, currentPeer }) {
          const provider = input.provider()
          if (!grant || opened || attestation !== grant.wire || !provider)
            return null
          opened = true
          return createInventoryReadDispatcher({
            observation: grant.observation,
            context: grant.context,
            provider,
            currentService: input.source.current,
            clock: input.clock,
            port,
            currentPeer,
          })
        },
      }
    },
  }
}
