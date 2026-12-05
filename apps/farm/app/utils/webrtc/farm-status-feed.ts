import type { WebcamDetailOptions } from './readonly-peer.ts'
import { assignmentSetDigest } from '../../../../../packages/farm-protocol/src/rtc-assignment-set.ts'
import type {
  FarmStatusFeed,
  FarmScope,
  FarmAdmittedSession,
} from '../farm-view.ts'
import type { BrowserInventoryChannel } from './browser-inventory-read.ts'
import type { ReadonlyInventoryAdapter } from '../../../../../packages/connector/src/webrtc/signalling-client-channel.ts'
import type { LocalDeviceKey } from '../device-key.ts'
import {
  BrowserDeviceUuid,
  BrowserDeviceTextId,
  validateBrowserDevicePublicKey,
} from '../../../../../packages/farm-protocol/src/browser-device-proof.ts'
import { parseStatusMessageTolerant } from '../../../../../packages/farm-protocol/src/channel.ts'
import { RtcSessionBinding } from '../../../../../packages/farm-protocol/src/rtc-session-binding.ts'
import { AuthenticatedBrowserSignallingClient } from './authenticated-signalling-client.ts'
import { BrowserCameraMedia, type BrowserCameraHooks } from './camera-media.ts'

type Assignment = { assignmentId: string; agentId: string; printerKey: string }
type ResolvedKey = {
  scope: FarmScope
  keyId: string
  localKey: LocalDeviceKey
  origin: string
  audience: string
}
type Client = {
  start(): Promise<void>
  close(): void
  /** Expanded inventory read surface of the current authenticated transport. */
  inventoryChannel?(): BrowserInventoryChannel | undefined
}
type ClientInput = {
  scope: {
    farmId: string
    agentId: string
    keyId: string
    accountId: string
    origin: string
    audience: string
    publicKey: unknown
    privateKey: CryptoKey
    cameraPrinterId?: string
  }
  assignmentRefs: readonly Assignment[]
  onVerifiedAdmission: (value: {
    binding: RtcSessionBinding
    deadlineMonoMs: number
  }) => void
  onStatus: (value: unknown) => void
  onTerminal: (reason: string) => void
  webcamDetail?: WebcamDetailOptions
  cameraMedia?: (onViolation: (reason: string) => void) => BrowserCameraHooks
  /** Observed negotiation controls. Controls grant no role, rows or commands. */
  inventory?: ReadonlyInventoryAdapter
}
export type FarmCameraEvent = Readonly<{
  assignmentId: string
  stream: MediaStream | null
  cameraId?: string
}>
type Options = {
  resolveKey: (input: {
    scope: FarmScope
    browserKeyId: string
    signal: AbortSignal
  }) => Promise<ResolvedKey>
  createClient?: (input: ClientInput) => Client
  /** Opt-in camera. Streams are offered only for this feed's server assignment
   * refs; null is always emitted when an attached stream is revoked. */
  onCamera?: (event: FarmCameraEvent) => void
  cameraTarget?: () => string | null
  webcamDetail?: WebcamDetailOptions & { onClose: () => void }
  /** Supplies the observed inventory adapter for an agent's own transport. */
  inventoryFor?: (agentId: string) => ReadonlyInventoryAdapter | undefined
}
function requireSync(callback: () => void) {
  const result: unknown = callback()
  if (result !== undefined) {
    void Promise.resolve(result).catch(() => {})
    throw Error('Callback must return synchronously')
  }
}
let generation = 0

/** Injection only. The caller supplies existing keys; current authorization remains server-owned. */
function rateLimited(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const status =
    'statusCode' in error
      ? error.statusCode
      : 'status' in error
        ? error.status
        : undefined
  return status === 429
}
/**
 * The concrete feed. It returns the expanded inventory read surface of the
 * current authenticated transport, so a parent can bind a read adapter without
 * widening the shared `FarmStatusFeed` contract used by the view.
 */
export type AuthenticatedFarmStatusFeed = {
  open(input: Parameters<FarmStatusFeed['open']>[0]): {
    close(): void
    inventory(): BrowserInventoryChannel | null
  }
}

export function createAuthenticatedFarmStatusFeed(
  options: Options,
): AuthenticatedFarmStatusFeed {
  const active = new Map<string, () => void>()
  return {
    open(input) {
      const scope = Object.freeze({ ...input.scope })
      const refs = Object.freeze(
        input.assignmentRefs.map((ref) =>
          Object.freeze({
            assignmentId: ref.assignmentId,
            agentId: ref.agentId,
            printerKey: ref.printerKey,
          }),
        ),
      )
      const agentId = input.agentId,
        keyId = input.browserKeyId
      const signal = input.signal,
        onHealth = input.onHealth,
        onSnapshot = input.onSnapshot
      const slot = JSON.stringify([scope.accountId, scope.farmId, agentId])
      const peerGeneration = ++generation
      const controller = new AbortController()
      const started = performance.now(),
        wallStarted = Date.now()
      const authDeadline = started + 8000,
        lifetimeDeadline = started + 30000
      let terminal = false,
        client: Client | undefined,
        session: FarmAdmittedSession | undefined,
        seq = -1
      let authTimer: ReturnType<typeof setTimeout>,
        lifeTimer: ReturnType<typeof setTimeout>
      const current = () =>
        !terminal &&
        !controller.signal.aborted &&
        !signal.aborted &&
        performance.now() < lifetimeDeadline &&
        (!session
          ? performance.now() < authDeadline
          : performance.now() < session.deadlineMonoMs &&
            Date.now() < session.expiresAt)
      // A lapsed lease or deadline is expiry, not a validation failure: the
      // view renews or reopens on 'expired' and stops on 'rejected'.
      const lapsed = () =>
        performance.now() >= lifetimeDeadline ||
        (!session
          ? performance.now() >= authDeadline
          : performance.now() >= session.deadlineMonoMs ||
            Date.now() >= session.expiresAt)
      const stale = () => close(lapsed() ? 'expired' : 'rejected')
      // The inventory surface belongs to this exact transport; it disappears
      // with it and never outlives the admitted session.
      const handle = () => ({
        close,
        inventory: (): BrowserInventoryChannel | null =>
          client?.inventoryChannel?.() ?? null,
      })
      const webcamDetail = options.webcamDetail
      const hasWebcamDetail =
        webcamDetail &&
        refs.some((ref) => ref.printerKey === webcamDetail.printerKey)
      const close = (
        reason:
          'expired' | 'revoked' | 'disconnected' | 'rejected' = 'disconnected',
      ) => {
        if (terminal) return
        terminal = true
        clearTimeout(authTimer)
        clearTimeout(lifeTimer)
        signal.removeEventListener('abort', aborted)
        if (active.get(slot) === retire) active.delete(slot)
        controller.abort()
        if (hasWebcamDetail) webcamDetail?.onClose()
        try {
          client?.close()
        } catch {}
        try {
          requireSync(() => onHealth({ kind: 'closed', reason }))
        } catch {}
      }
      const retire = () => close('disconnected')
      const aborted = retire
      authTimer = setTimeout(() => close('expired'), 8000)
      lifeTimer = setTimeout(() => close('expired'), 30000)
      signal.addEventListener('abort', aborted, { once: true })
      if (
        !Number.isSafeInteger(peerGeneration) ||
        !Number.isSafeInteger(scope.viewEpoch) ||
        scope.viewEpoch < 0 ||
        !BrowserDeviceUuid.safeParse(scope.farmId).success ||
        !BrowserDeviceUuid.safeParse(agentId).success ||
        !BrowserDeviceUuid.safeParse(keyId).success ||
        !BrowserDeviceTextId.safeParse(scope.accountId).success ||
        refs.length === 0 ||
        refs.length > 100 ||
        refs.some(
          (ref) =>
            ref.agentId !== agentId ||
            !BrowserDeviceUuid.safeParse(ref.assignmentId).success ||
            !ref.printerKey ||
            ref.printerKey.length > 128 ||
            ref.printerKey.includes('\0') ||
            /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
              ref.printerKey,
            ),
        ) ||
        new Set(refs.map((ref) => ref.assignmentId)).size !== refs.length ||
        new Set(refs.map((ref) => ref.printerKey)).size !== refs.length ||
        signal.aborted
      ) {
        close('rejected')
        return handle()
      }
      active.get(slot)?.()
      // Local capacity and callback faults are not producer tampering.
      if (active.has(slot) || active.size >= 100) {
        close('disconnected')
        return handle()
      }
      active.set(slot, retire)
      try {
        requireSync(() => onHealth({ kind: 'connecting' }))
      } catch {
        close('disconnected')
      }
      void (async () => {
        try {
          if (!current()) return close('expired')
          const result = await options.resolveKey({
            scope,
            browserKeyId: keyId,
            signal: controller.signal,
          })
          if (!current()) return
          const resolved = {
            scope: { ...result.scope },
            keyId: result.keyId,
            origin: result.origin,
            audience: result.audience,
            thumbprint: result.localKey.thumbprint,
            publicKey: structuredClone(result.localKey.publicKey),
            privateKey: result.localKey.keyPair.privateKey,
            publicCryptoKey: result.localKey.keyPair.publicKey,
          }
          if (
            resolved.scope.accountId !== scope.accountId ||
            resolved.scope.farmId !== scope.farmId ||
            resolved.scope.viewEpoch !== scope.viewEpoch ||
            resolved.keyId !== keyId ||
            resolved.privateKey.type !== 'private' ||
            resolved.privateKey.extractable ||
            resolved.privateKey.algorithm.name !== 'ECDSA' ||
            !('namedCurve' in resolved.privateKey.algorithm) ||
            resolved.privateKey.algorithm.namedCurve !== 'P-256' ||
            resolved.publicCryptoKey.type !== 'public' ||
            resolved.publicCryptoKey.algorithm.name !== 'ECDSA' ||
            !('namedCurve' in resolved.publicCryptoKey.algorithm) ||
            resolved.publicCryptoKey.algorithm.namedCurve !== 'P-256'
          )
            throw Error('Key scope mismatch')
          const key = await validateBrowserDevicePublicKey(resolved.publicKey)
          if (!current()) return
          const exported = await crypto.subtle.exportKey(
            'jwk',
            resolved.publicCryptoKey,
          )
          if (!current()) return
          const actual = await validateBrowserDevicePublicKey({
            kty: exported.kty,
            crv: exported.crv,
            x: exported.x,
            y: exported.y,
          })
          if (!current()) return
          if (
            key.thumbprint !== resolved.thumbprint ||
            key.thumbprint !== actual.thumbprint
          )
            throw Error('Key mismatch')
          const challenge = crypto.getRandomValues(new Uint8Array(32))
          const signature = await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            resolved.privateKey,
            challenge,
          )
          if (!current()) return
          if (
            !(await crypto.subtle.verify(
              { name: 'ECDSA', hash: 'SHA-256' },
              resolved.publicCryptoKey,
              signature,
              challenge,
            ))
          )
            throw Error('Key pair mismatch')
          if (!current()) return
          const assignments = await assignmentSetDigest(
            { farmId: scope.farmId, agentId },
            refs,
          )
          if (!current()) return
          const create =
            options.createClient ??
            ((value: ClientInput) =>
              new AuthenticatedBrowserSignallingClient(value.scope, {
                genuineStatus: {
                  assignmentRefs: value.assignmentRefs,
                  onStatus: value.onStatus,
                },
                ...(value.webcamDetail
                  ? { webcamDetail: value.webcamDetail }
                  : {}),
                onVerifiedAdmission: value.onVerifiedAdmission,
                onTerminal: value.onTerminal,
                ...(value.cameraMedia
                  ? { cameraMedia: value.cameraMedia }
                  : {}),
                ...(value.inventory ? { inventory: value.inventory } : {}),
              }))
          const onCamera = options.onCamera
          const inventory = options.inventoryFor?.(agentId)
          const target = options.cameraTarget?.()
          const cameraIds = refs
            .map((ref) => ref.assignmentId)
            .filter((id) => !options.cameraTarget || id === target)
          const cameraPrinterId = onCamera ? cameraIds[0] : undefined
          let attached: string | undefined
          const cameraMedia =
            onCamera &&
            cameraIds.length > 0 &&
            ((onViolation: (reason: string) => void) =>
              new BrowserCameraMedia({
                privateKey: resolved.privateKey,
                authorizedPrinterIds: cameraIds,
                onStream(stream, printerId, cameraId) {
                  if (stream && printerId && current() && !attached) {
                    attached = printerId
                    onCamera({
                      assignmentId: printerId,
                      stream,
                      ...(cameraId ? { cameraId } : {}),
                    })
                  } else if (!stream && attached) {
                    const assignmentId = attached
                    attached = undefined
                    onCamera({ assignmentId, stream: null })
                  }
                },
                onViolation,
              }))
          const made = create({
            scope: {
              farmId: scope.farmId,
              agentId,
              keyId,
              accountId: scope.accountId,
              origin: resolved.origin,
              audience: resolved.audience,
              publicKey: key.publicKey,
              privateKey: resolved.privateKey,
              ...(cameraPrinterId ? { cameraPrinterId } : {}),
            },
            assignmentRefs: refs,
            ...(hasWebcamDetail && webcamDetail
              ? {
                  webcamDetail: {
                    printerKey: webcamDetail.printerKey,
                    onUpdate(value) {
                      if (current() && session) webcamDetail.onUpdate(value)
                    },
                    ...(webcamDetail.onGcodeHelp && {
                      onGcodeHelp(commands) {
                        if (current() && session)
                          webcamDetail.onGcodeHelp?.(commands)
                      },
                    }),
                    onGcodeResponse(frame) {
                      if (current() && session)
                        webcamDetail.onGcodeResponse?.(frame)
                    },
                    onDetail(frame) {
                      if (current() && session) webcamDetail.onDetail?.(frame)
                    },
                    ...(webcamDetail.advertised && {
                      advertised: webcamDetail.advertised,
                    }),
                    ...(webcamDetail.onQuery && {
                      onQuery(frame) {
                        if (current() && session) webcamDetail.onQuery?.(frame)
                      },
                    }),
                  },
                }
              : {}),
            ...(cameraMedia ? { cameraMedia } : {}),
            ...(inventory ? { inventory } : {}),
            onVerifiedAdmission(value) {
              if (session) return close('rejected')
              if (!current()) return stale()
              try {
                const b = RtcSessionBinding.parse(
                    structuredClone(value.binding),
                  ),
                  now = performance.now(),
                  wall = Date.now()
                if (
                  b.v !== 2 ||
                  b.assignment_count !== assignments.count ||
                  b.assignment_digest !== assignments.digest ||
                  b.camera_printer_id !== cameraPrinterId ||
                  b.account_id !== scope.accountId ||
                  b.farm_id !== scope.farmId ||
                  b.agent_id !== agentId ||
                  b.key_id !== keyId ||
                  b.browser_thumbprint !== key.thumbprint ||
                  b.origin !== resolved.origin ||
                  b.audience !== resolved.audience ||
                  wall < b.issued_at ||
                  wall >= b.expires_at ||
                  !Number.isFinite(value.deadlineMonoMs) ||
                  value.deadlineMonoMs <= now
                )
                  return close('rejected')
                session = Object.freeze({
                  transportId: b.transport_id,
                  peerGeneration,
                  accountId: scope.accountId,
                  farmId: scope.farmId,
                  agentId,
                  browserKeyId: keyId,
                  expiresAt: b.expires_at,
                  deadlineMonoMs: Math.min(
                    lifetimeDeadline,
                    value.deadlineMonoMs,
                    now + b.expires_at - wall,
                  ),
                })
                clearTimeout(authTimer)
                clearTimeout(lifeTimer)
                lifeTimer = setTimeout(
                  () => close('expired'),
                  Math.max(0, session.deadlineMonoMs - performance.now()),
                )
                try {
                  const snapshot = Object.freeze({ ...session })
                  requireSync(() =>
                    onHealth({ kind: 'authenticated', session: snapshot }),
                  )
                } catch {
                  close('rejected')
                }
              } catch {
                close('rejected')
              }
            },
            onStatus(value) {
              if (!session) return close('rejected')
              if (!current()) return stale()
              try {
                const parsed = parseStatusMessageTolerant(
                  structuredClone(value),
                )
                if (
                  !parsed.success ||
                  !Number.isSafeInteger(parsed.data.seq) ||
                  parsed.data.seq <= seq ||
                  parsed.data.printers.length !== refs.length ||
                  new Set(parsed.data.printers.map((p) => p.printerKey))
                    .size !== refs.length ||
                  parsed.data.printers.some(
                    (p) =>
                      !refs.some((ref) => ref.printerKey === p.printerKey) ||
                      !Number.isSafeInteger(p.observedAt),
                  ) ||
                  new TextEncoder().encode(JSON.stringify(parsed.data))
                    .byteLength > 2048
                )
                  return close('rejected')
                const now = performance.now(),
                  wall = Date.now()
                if (now < started || wall < wallStarted || !current())
                  return close('expired')
                seq = parsed.data.seq
                try {
                  const admitted = session
                  const message = parsed.data
                  for (const printer of message.printers) Object.freeze(printer)
                  Object.freeze(message.printers)
                  if (message.inventory) {
                    for (const spool of message.inventory.spools)
                      Object.freeze(spool)
                    Object.freeze(message.inventory.spools)
                    Object.freeze(message.inventory)
                  }
                  Object.freeze(message)
                  requireSync(() =>
                    onSnapshot(
                      Object.freeze({
                        session: Object.freeze({ ...admitted }),
                        message,
                        receivedAtWallMs: wall,
                        receivedAtMonoMs: now,
                        sourceClockComparable: false,
                        complete: true,
                      }),
                    ),
                  )
                } catch {
                  close('rejected')
                }
              } catch {
                close('rejected')
              }
            },
            onTerminal() {
              close('disconnected')
            },
          })
          if (!current()) {
            made.close()
            return
          }
          client = made
          try {
            requireSync(() => onHealth({ kind: 'verifying' }))
          } catch {
            return close('rejected')
          }
          if (!current()) return
          await client.start()
          if (!current()) return
        } catch (error) {
          // A rate-limited lookup is server pacing, not a rejected Connector:
          // the view reopens it with backoff instead of stopping for good.
          close(rateLimited(error) ? 'disconnected' : 'rejected')
        }
      })()
      return handle()
    },
  }
}
