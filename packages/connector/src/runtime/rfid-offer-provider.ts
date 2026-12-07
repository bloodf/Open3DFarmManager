// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { BrowserDeviceUuid } from '../../../farm-protocol/src/browser-device-proof.ts'
import { RtcAssignmentRef } from '../../../farm-protocol/src/rtc-assignment-set.ts'
import { PrinterState } from '../../../farm-protocol/src/state.ts'
import {
  prepareRfidInventory,
  type OfferInput,
  type OfferResult,
} from '../spoolman/rfid-offer.ts'
import { projectSpoolSummary } from './spool-inventory.ts'
import type {
  createSpoolmanProvider,
  SpoolmanInventoryQualification,
} from './spoolman-provider.ts'

type Ref = Pick<OfferInput['scope'], 'assignmentId' | 'agentId' | 'printerKey'>
type Source = Pick<ReturnType<typeof createSpoolmanProvider>, 'consumeCurrent'>
type Qualified = Extract<
  SpoolmanInventoryQualification,
  { kind: 'observed-exhaustive' }
>
/** Trusted collector evidence, after assignment admission. Never an RPC input. */
export type RfidMaterialObservation = Readonly<{
  ref: Ref
  epoch: number
  observedAt: number
  observedAtMonoMs: number
  printerValidUntilMonoMs: number
  materials: NonNullable<PrinterState['materials']>
  moonrakerManaged: boolean
  explicitSpoolId: number | null
}>
/**
 * What the actual collector saw in one manufacturer report, before any merge
 * with previously known slots. Printer-keyed on purpose: the collector asserts
 * no assignment, agent, farm, service, role or grant authority, and a cached
 * slot is never re-reported as current here.
 */
export type RfidReportObservation = Readonly<{
  printerKey: string
  epoch: number
  observedAt: number
  observedAtMonoMs: number
  printerValidUntilMonoMs: number
  materials: NonNullable<PrinterState['materials']>
  moonrakerManaged: boolean
  explicitSpoolId: number | null
}>
export type RfidOfferProposal = Readonly<{
  offerId: string
  result: Extract<OfferResult, { kind: 'offer' }>
  row: ReturnType<typeof projectSpoolSummary>
}>

/** Inactive local proposal producer. No sender, read grant, token or command authority.
 * Observed exhaustive means traversal/as-of evidence, never atomicity or installation.
 * Same-identity heartbeats refresh real material timing with the SAME offer ID.
 * A new traversal always changes IDs, even with identical rows. Snapshot reads do
 * not refresh clocks. Consumers must compare IDs and rows, never rebind old drafts.
 */
export function createRfidOfferProvider(input: {
  farmId: string
  serviceId: string
  source: Source
  assignmentRefs: readonly Ref[]
  signal: AbortSignal
  nowMono?: () => number
  onInvalidate?: () => void
}) {
  const farmId = BrowserDeviceUuid.parse(input.farmId)
  const serviceId = BrowserDeviceUuid.parse(input.serviceId)
  const now = input.nowMono ?? (() => performance.now())
  let source = input.source
  let session = 0
  let generation = 0
  let closed = false
  let lastNow = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let qualification: Qualified | undefined
  let prepared: ReturnType<typeof prepareRfidInventory> | undefined
  let inventoryUntil = 0
  let inventoryObservedAt = 0
  let refs = admit(input.assignmentRefs)
  const observations = new Map<string, RfidMaterialObservation>()
  const retired = new Map<string, number>()
  const cache = new Map<
    string,
    { identity: string; proposal: RfidOfferProposal }
  >()

  function admit(values: readonly Ref[]) {
    if (!values.length || values.length > 16) throw Error('Assignment bound')
    const parsed = values.map((ref) => RtcAssignmentRef.parse(ref))
    if (
      new Set(parsed.map((ref) => ref.assignmentId)).size !== parsed.length ||
      new Set(parsed.map((ref) => ref.printerKey)).size !== parsed.length ||
      new Set(parsed.map((ref) => ref.agentId)).size !== 1
    )
      throw Error('Assignment scope')
    return parsed
  }
  function revoke() {
    generation++
    cache.clear()
    clearTimeout(timer)
    timer = undefined
  }
  function clock() {
    const time = now()
    if (!Number.isFinite(time) || time < 0 || time < lastNow) {
      close()
      return null
    }
    lastNow = time
    return time
  }
  function syncInventory(time: number) {
    const consumed = source.consumeCurrent(
      { farmId, serviceId },
      ({ inventory, qualification: q, ageMs }) => {
        if (
          !inventory ||
          !q ||
          q.kind !== 'observed-exhaustive' ||
          q.farmId !== farmId ||
          q.serviceId !== serviceId ||
          inventory.farmId !== farmId ||
          inventory.serviceId !== serviceId ||
          !q.isCurrent() ||
          ageMs === null ||
          !Number.isFinite(ageMs) ||
          ageMs < 0 ||
          ageMs >= 30_000 ||
          !Number.isSafeInteger(q.generation) ||
          q.generation < 0 ||
          ![
            q.startedAt,
            q.finishedAt,
            inventory.observedFrom,
            inventory.observedThrough,
          ].every((value) => Number.isSafeInteger(value) && value >= 0) ||
          q.finishedAt < q.startedAt ||
          inventory.observedThrough < inventory.observedFrom ||
          !Number.isFinite(q.startedMonotonicMs) ||
          !Number.isFinite(q.finishedMonotonicMs) ||
          q.startedMonotonicMs < 0 ||
          q.finishedMonotonicMs < q.startedMonotonicMs ||
          time < q.finishedMonotonicMs
        ) {
          revoke()
          qualification = undefined
          prepared = undefined
          return false
        }
        // The actual provider gives each successful traversal a distinct timing pair.
        const same =
          qualification?.lifecycle === q.lifecycle &&
          qualification.generation === q.generation &&
          qualification.startedMonotonicMs === q.startedMonotonicMs &&
          qualification.finishedMonotonicMs === q.finishedMonotonicMs &&
          qualification.startedAt === q.startedAt &&
          qualification.finishedAt === q.finishedAt
        const deadline = Math.min(
          q.startedMonotonicMs + 30_000,
          time + 30_000 - ageMs,
          q.finishedMonotonicMs +
            30_000 -
            Math.max(0, q.finishedAt - inventory.observedFrom),
        )
        if (!same) {
          revoke()
          qualification = q
          prepared = prepareRfidInventory(inventory.items)
          inventoryUntil = deadline
          inventoryObservedAt = inventory.observedFrom
        } else inventoryUntil = Math.min(inventoryUntil, deadline)
        if (time >= inventoryUntil) {
          revoke()
          qualification = undefined
          prepared = undefined
          return false
        }
        return true
      },
    )
    if (!consumed) {
      revoke()
      qualification = undefined
      prepared = undefined
    }
    return consumed ?? false
  }
  function snapshot(): readonly RfidOfferProposal[] {
    if (closed) return []
    const time = clock()
    if (time === null) return []
    if (
      !syncInventory(time) ||
      !qualification ||
      !prepared ||
      !qualification.isCurrent() ||
      time >= inventoryUntil
    ) {
      revoke()
      qualification = undefined
      prepared = undefined
      return []
    }
    let until = inventoryUntil
    const proposals: RfidOfferProposal[] = []
    const retained = new Set<string>()
    for (const ref of refs) {
      const observation = observations.get(ref.assignmentId)
      if (!observation) continue
      const expiry = Math.min(
        observation.observedAtMonoMs + 5000,
        observation.printerValidUntilMonoMs,
      )
      if (expiry <= time) continue
      until = Math.min(until, expiry)
      for (const material of observation.materials) {
        const raw = material.rfidEvidence
        if (raw?.kind !== 'observed') continue
        const key = JSON.stringify([ref.assignmentId, material.slot])
        // Provenance participates even though the matching adapter needs only literals.
        const identity = JSON.stringify([
          session,
          generation,
          ref,
          observation.epoch,
          material.slot,
          raw,
          observation.explicitSpoolId,
          observation.moonrakerManaged,
          observation.materials.map((item) => item.slot),
        ])
        let entry = cache.get(key)
        if (entry?.identity !== identity) {
          cache.delete(key)
          const result = prepared.offer({
            scope: { farmId, ...ref },
            serviceId,
            viewGeneration: generation,
            slot: material.slot,
            observedAt: observation.observedAt,
            inventoryObservedAt,
            live: true,
            inventoryState: 'observed-exhaustive',
            moonrakerManaged: observation.moonrakerManaged,
            slots: observation.materials.map((item) => item.slot),
            identities: raw.identities,
            explicitSpoolId: observation.explicitSpoolId,
          })
          if (result.kind !== 'offer') continue
          const row = prepared.row(result.spoolId)
          if (!row) continue
          entry = {
            identity,
            proposal: {
              offerId: randomUUID(),
              result,
              row: projectSpoolSummary(row),
            },
          }
          cache.set(key, entry)
        } else {
          // Only a real admitted heartbeat changes this source timestamp.
          entry.proposal = {
            ...entry.proposal,
            result: {
              ...entry.proposal.result,
              observedAt: observation.observedAt,
            },
          }
        }
        retained.add(key)
        proposals.push(entry.proposal)
      }
    }
    for (const key of cache.keys()) if (!retained.has(key)) cache.delete(key)
    clearTimeout(timer)
    const epoch = session
    const timerGeneration = generation
    timer = setTimeout(
      () => {
        timer = undefined
        if (closed || epoch !== session) return
        snapshot()
        input.onInvalidate?.()
      },
      Math.max(1, until - time),
    )
    timer.unref?.()
    return structuredClone(proposals)
  }
  /** Bind callbacks to this exact admitted session and source. Old callbacks are inert. */
  function callbacks() {
    const epoch = session
    return {
      observe(value: RfidMaterialObservation) {
        if (closed || epoch !== session) return
        const ref = refs.find(
          (item) => item.assignmentId === value.ref.assignmentId,
        )
        if (
          !ref ||
          ref.agentId !== value.ref.agentId ||
          ref.printerKey !== value.ref.printerKey
        )
          return
        const time = clock()
        if (time === null) return
        const previous = observations.get(ref.assignmentId)
        if (
          !Number.isSafeInteger(value.epoch) ||
          value.epoch < 1 ||
          value.epoch <= (retired.get(ref.assignmentId) ?? 0) ||
          value.epoch < (previous?.epoch ?? 0)
        )
          return
        if (
          previous &&
          value.epoch === previous.epoch &&
          value.observedAtMonoMs < previous.observedAtMonoMs
        )
          return
        const materials = PrinterState.shape.materials.safeParse(
          value.materials,
        )
        if (
          !materials.success ||
          !materials.data ||
          !Number.isSafeInteger(value.observedAt) ||
          value.observedAt < 0 ||
          !Number.isFinite(value.observedAtMonoMs) ||
          value.observedAtMonoMs < 0 ||
          value.observedAtMonoMs > time ||
          !Number.isFinite(value.printerValidUntilMonoMs) ||
          value.printerValidUntilMonoMs > value.observedAtMonoMs + 5000
        ) {
          observations.delete(ref.assignmentId)
        } else
          observations.set(
            ref.assignmentId,
            structuredClone({ ...value, materials: materials.data }),
          )
        snapshot()
        input.onInvalidate?.()
      },
      invalidate(assignmentId: string, printerEpoch: number) {
        if (
          closed ||
          epoch !== session ||
          !refs.some((ref) => ref.assignmentId === assignmentId) ||
          !Number.isSafeInteger(printerEpoch) ||
          printerEpoch < 1
        )
          return
        retired.set(
          assignmentId,
          Math.max(retired.get(assignmentId) ?? 0, printerEpoch),
        )
        if ((observations.get(assignmentId)?.epoch ?? Infinity) <= printerEpoch)
          observations.delete(assignmentId)
        snapshot()
        input.onInvalidate?.()
      },
      inventoryChanged() {
        if (closed || epoch !== session) return
        const time = clock()
        if (time !== null) syncInventory(time)
        snapshot()
        input.onInvalidate?.()
      },
    }
  }
  function replace(next: { source: Source; assignmentRefs: readonly Ref[] }) {
    if (closed) return callbacks()
    const admitted = admit(next.assignmentRefs)
    session++
    revoke()
    source = next.source
    refs = admitted
    qualification = undefined
    prepared = undefined
    observations.clear()
    retired.clear()
    const time = clock()
    if (time !== null) syncInventory(time)
    input.onInvalidate?.()
    return callbacks()
  }
  function close() {
    if (closed) return
    closed = true
    session++
    revoke()
    observations.clear()
    retired.clear()
    prepared = undefined
    qualification = undefined
    input.signal.removeEventListener('abort', close)
    input.onInvalidate?.()
  }
  input.signal.addEventListener('abort', close, { once: true })
  if (input.signal.aborted) close()
  else {
    const time = clock()
    if (time !== null) syncInventory(time)
  }
  /**
   * Local read-only view for an already qualified consumer. It transports
   * nothing and grants no access; `generation` is read live, so a consumer
   * that observed an older generation fails its own comparison.
   */
  function view() {
    return {
      get generation() {
        return generation
      },
      isCurrent: () => !closed,
      snapshot,
    }
  }
  return { snapshot, callbacks, replace, close, view }
}

/**
 * The actual collector's producer. It maps one printer-keyed report to the
 * exact admitted assignment ref and calls the provider's session-bound
 * callback, so an old callback stays inert after a replace or close. A printer
 * outside the admitted refs is dropped: it never widens scope, and it invents
 * no role, grant, farm, service or provenance.
 */
export function createRfidObservationProducer(input: {
  refs: readonly Ref[]
  callbacks: Pick<
    ReturnType<ReturnType<typeof createRfidOfferProvider>['callbacks']>,
    'observe' | 'invalidate'
  >
}) {
  const refs = input.refs.map((ref) => RtcAssignmentRef.parse(ref))
  const admitted = (printerKey: string) =>
    refs.find((ref) => ref.printerKey === printerKey)
  return Object.freeze({
    report(value: RfidReportObservation) {
      const ref = admitted(value.printerKey)
      if (!ref) return
      input.callbacks.observe({
        ref: {
          assignmentId: ref.assignmentId,
          agentId: ref.agentId,
          printerKey: ref.printerKey,
        },
        epoch: value.epoch,
        observedAt: value.observedAt,
        observedAtMonoMs: value.observedAtMonoMs,
        printerValidUntilMonoMs: value.printerValidUntilMonoMs,
        materials: value.materials,
        moonrakerManaged: value.moonrakerManaged,
        explicitSpoolId: value.explicitSpoolId,
      })
    },
    /** Retires every observation of a printer epoch that ended. */
    unavailable(printerKey: string, epoch: number) {
      const ref = admitted(printerKey)
      if (!ref) return
      input.callbacks.invalidate(ref.assignmentId, epoch)
    },
  })
}
