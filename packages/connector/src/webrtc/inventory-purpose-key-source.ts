// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from 'zod'
import {
  EXPANDED_INVENTORY_PURPOSE,
  type ExpandedInventoryClock,
  type ExpandedInventoryPurposePin,
} from '../../../farm-protocol/src/expanded-inventory-attestation.ts'
import {
  decodeExpandedInventoryKeyMetadata,
  importExpandedInventoryKeyMetadata,
  isExpandedInventoryKeyMetadataCurrent,
  MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES,
} from '../../../farm-protocol/src/expanded-inventory-key-metadata.ts'
import { BrowserDeviceTextId } from '../../../farm-protocol/src/browser-device-proof.ts'

const time = z.number().int().nonnegative().safe()
const revision = z.number().int().positive().safe()
const contextSchema = z.strictObject({
  enrollment: z.strictObject({
    authenticated: z.literal(true),
    enabled: z.literal(true),
    origin: z.string().max(256),
    issuer: BrowserDeviceTextId,
    revision,
    expiresAt: time,
  }),
  configuration: z.strictObject({
    enabled: z.literal(true),
    purpose: z.literal(EXPANDED_INVENTORY_PURPOSE),
    issuer: BrowserDeviceTextId,
    key_id: BrowserDeviceTextId,
    revision,
    expiresAt: time,
    ttlMs: z.number().int().positive().max(60_000),
  }),
  bindingExpiresAt: time,
})

export type InventoryPurposeKeyContext = z.infer<typeof contextSchema>
export interface InventoryPurposeKeyLease {
  readonly pin: ExpandedInventoryPurposePin
  readonly expiresAt: number
  isCurrent(): boolean
}

/**
 * INACTIVE trust-distribution primitive; nothing mounts this in a peer/channel.
 * All constructor parameters and update() calls are trusted internal input, NOT
 * browser authentication. A future adapter must supply actual authenticated
 * enrollment state and report every revocation/replacement synchronously.
 * Metadata, legacy key sets and browser frames cannot establish that state.
 *
 * Metadata defines no endpoint. metadataPath is a fixed, normalized resource
 * path chosen by trusted configuration; it is never a URL supplied by a browser.
 * Revisions are monotonic. Changing an origin/issuer/kid requires a new revision;
 * only an explicit configuration revision increase resets key continuity.
 * No timers refresh keys, no retry, rotation inference, or offline grace exists.
 * Consumers must obtain current() after awaits and use the lease's expiry as an
 * issuer-pin deadline in the qualified attestation verifier's current authority.
 */
export function createInventoryPurposeKeySource(options: {
  metadataPath: string
  fetch?: typeof fetch
  clock?: ExpandedInventoryClock
  timeoutMs?: number
}) {
  const path = options.metadataPath
  if (
    typeof path !== 'string' ||
    path.length > 256 ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/.test(path) ||
    path.split('/').some((part) => part === '.' || part === '..')
  )
    throw new Error('Fixed normalized metadata resource path required')
  const timeoutMs = options.timeoutMs ?? 5_000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000)
    throw new Error('Bounded metadata timeout required')
  let transport: typeof fetch | null = options.fetch ?? globalThis.fetch
  let clock: ExpandedInventoryClock | null = options.clock ?? {
    sample: () => ({ wall: Date.now(), monotonic: performance.now() }),
  }
  let context: InventoryPurposeKeyContext | null = null
  let closed = false
  let epoch = 0
  let controller: AbortController | null = null
  let flight: Promise<InventoryPurposeKeyLease | null> | null = null
  let draining = false
  let cached: InventoryPurposeKeyLease | null = null
  let lastSample: { wall: number; monotonic: number } | null = null
  let enrollmentRevision = 0
  let configurationRevision = 0
  let enrollmentIdentity = ''
  let configurationIdentity = ''
  let acceptedSpki: string | null = null

  function invalidate() {
    epoch++
    cached = null
    const pending = controller
    controller = null
    pending?.abort()
  }
  function sample() {
    let value: ReturnType<ExpandedInventoryClock['sample']>
    try {
      value = clock?.sample() ?? null
    } catch {
      value = null
    }
    if (
      !value ||
      !Number.isSafeInteger(value.wall) ||
      value.wall < 0 ||
      !Number.isFinite(value.monotonic) ||
      value.monotonic < 0 ||
      (lastSample &&
        (value.wall < lastSample.wall ||
          value.monotonic < lastSample.monotonic))
    ) {
      invalidate()
      context = null
      return null
    }
    lastSample = { ...value }
    return value
  }
  function currentContext(now: number) {
    return (
      !closed &&
      context !== null &&
      now < context.enrollment.expiresAt &&
      now < context.configuration.expiresAt &&
      now < context.bindingExpiresAt
    )
  }
  function update(input: unknown): boolean {
    invalidate()
    context = null
    if (closed || input === null) return false
    const parsed = contextSchema.safeParse(input)
    if (!parsed.success) return false
    const next = parsed.data
    const { enrollment: e, configuration: c } = next
    let origin: URL
    try {
      origin = new URL(e.origin)
    } catch {
      return false
    }
    if (
      origin.protocol !== 'https:' ||
      origin.origin !== e.origin ||
      e.issuer !== c.issuer
    )
      return false
    const ei = JSON.stringify([e.origin, e.issuer])
    const ci = JSON.stringify([c.issuer, c.key_id, e.origin])
    if (
      e.revision < enrollmentRevision ||
      c.revision < configurationRevision ||
      (e.revision === enrollmentRevision && ei !== enrollmentIdentity) ||
      (c.revision === configurationRevision && ci !== configurationIdentity)
    )
      return false
    if (c.revision > configurationRevision) acceptedSpki = null
    enrollmentRevision = e.revision
    configurationRevision = c.revision
    enrollmentIdentity = ei
    configurationIdentity = ci
    context = Object.freeze({
      ...next,
      enrollment: Object.freeze(e),
      configuration: Object.freeze(c),
    })
    const now = sample()
    if (!now || !currentContext(now.wall)) {
      context = null
      return false
    }
    return true
  }
  function current(): InventoryPurposeKeyLease | null {
    return cached?.isCurrent() ? cached : null
  }
  function refresh(): Promise<InventoryPurposeKeyLease | null> {
    if (flight) return flight
    // A cancelled primitive must settle before another fetch/import is admitted.
    if (draining) return Promise.resolve(null)
    invalidate()
    const start = sample()
    const state = context
    const fetchMetadata = transport
    if (!start || !state || !fetchMetadata || !currentContext(start.wall))
      return Promise.resolve(null)
    const generation = epoch
    const abort = new AbortController()
    controller = abort
    const url = state.enrollment.origin + path
    const deadline = Math.min(
      state.enrollment.expiresAt,
      state.configuration.expiresAt,
      state.bindingExpiresAt,
      start.wall + state.configuration.ttlMs,
    )
    const valid = () => {
      const now = sample()
      return (
        now !== null &&
        !abort.signal.aborted &&
        epoch === generation &&
        context === state &&
        currentContext(now.wall) &&
        now.wall < deadline &&
        now.monotonic - start.monotonic < deadline - start.wall
      )
    }
    const cancelled = new Promise<null>((resolve) => {
      abort.signal.addEventListener('abort', () => resolve(null), {
        once: true,
      })
    })
    const timer = setTimeout(() => abort.abort(), timeoutMs)
    const load = async (): Promise<InventoryPurposeKeyLease | null> => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
      const cancelReader = () => {
        void reader?.cancel().catch(() => {})
      }
      abort.signal.addEventListener('abort', cancelReader, { once: true })
      try {
        const response = await fetchMetadata(url, {
          method: 'GET',
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          headers: { Accept: 'application/json' },
          signal: abort.signal,
        })
        if (
          !valid() ||
          response.status !== 200 ||
          response.redirected ||
          response.url !== url ||
          !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
            response.headers.get('content-type') ?? '',
          ) ||
          !response.body
        ) {
          void response.body?.cancel().catch(() => {})
          return null
        }
        const length = response.headers.get('content-length')
        if (
          length !== null &&
          (!/^\d+$/.test(length) ||
            Number(length) > MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES)
        ) {
          void response.body.cancel().catch(() => {})
          return null
        }
        reader = response.body.getReader()
        const bytes = new Uint8Array(MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES)
        let size = 0
        while (true) {
          const chunk = await reader.read()
          if (!valid()) return null
          if (chunk.done) break
          if (chunk.value.byteLength > bytes.byteLength - size) return null
          bytes.set(chunk.value, size)
          size += chunk.value.byteLength
        }
        const wire = new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.subarray(0, size),
        )
        const metadata = decodeExpandedInventoryKeyMetadata(wire)
        const now = sample()
        if (
          !now ||
          !valid() ||
          !isExpandedInventoryKeyMetadataCurrent(metadata, now.wall) ||
          metadata.issuer !== state.configuration.issuer ||
          metadata.key_id !== state.configuration.key_id ||
          (acceptedSpki !== null && acceptedSpki !== metadata.public_key_spki)
        )
          return null
        const { publicKey } = await importExpandedInventoryKeyMetadata(wire)
        if (!valid()) return null
        // Record continuity only after a successful import in this exact context.
        acceptedSpki = metadata.public_key_spki
        const expiresAt = Math.min(deadline, metadata.not_after)
        let live = true
        const pin: ExpandedInventoryPurposePin = Object.freeze({
          purpose: EXPANDED_INVENTORY_PURPOSE,
          issuer: metadata.issuer,
          key_id: metadata.key_id,
          publicKey,
        })
        const lease: InventoryPurposeKeyLease = Object.freeze({
          pin,
          expiresAt,
          isCurrent() {
            const now = sample()
            live =
              live &&
              valid() &&
              cached === lease &&
              now !== null &&
              now.wall < expiresAt &&
              now.monotonic - start.monotonic < expiresAt - start.wall
            if (!live && cached === lease) cached = null
            return live
          },
        })
        cached = lease
        return lease.isCurrent() ? lease : null
      } catch {
        return null
      } finally {
        abort.signal.removeEventListener('abort', cancelReader)
        if (reader) {
          void reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      }
    }
    draining = true
    const operation = load().finally(() => {
      draining = false
    })
    flight = Promise.race([operation, cancelled]).finally(() => {
      clearTimeout(timer)
      if (!cached) abort.abort()
      if (controller === abort) controller = null
      flight = null
    })
    return flight
  }
  return Object.freeze({
    update,
    current,
    refresh,
    close() {
      closed = true
      invalidate()
      context = null
      transport = null
      clock = null
      flight = null
      acceptedSpki = null
      enrollmentIdentity = ''
      configurationIdentity = ''
      lastSample = null
    },
  })
}
