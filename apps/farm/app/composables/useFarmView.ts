import type { WebcamDetailOptions } from '../utils/webrtc/readonly-peer.ts'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { resolveFarmScope } from '../utils/farm-scope.ts'
import { onBeforeRouteLeave } from 'vue-router'
import {
  createFarmView,
  type FarmStatusFeed,
  type FarmViewState,
} from '../utils/farm-view.ts'
import { listenForAuthInvalidation } from '../utils/auth-invalidation.ts'
import { listDeviceKeys } from '../utils/device-key.ts'
import { createAuthenticatedFarmStatusFeed } from '../utils/webrtc/farm-status-feed.ts'
import { createFarmStatusKeyResolver } from '../utils/webrtc/farm-status-key-resolver.ts'
import type { BrowserInventoryChannel } from '../utils/webrtc/browser-inventory-read.ts'
import type { ReadonlyInventoryAdapter } from '../../../../packages/connector/src/webrtc/signalling-client-channel.ts'

type FarmViewOptions = {
  webcamDetail?: WebcamDetailOptions & { onClose: () => void }
  cameraTarget?: () => string | null
  requestedFarm?: () => unknown
  /** Observed inventory adapter for an agent's own authenticated transport. */
  inventoryFor?: (agentId: string) => ReadonlyInventoryAdapter | undefined
  /** Binds an agent's inventory surface; null once its transport ends. */
  attachInventory?: (
    agentId: string,
    channel: BrowserInventoryChannel | null,
  ) => void
}

export function useFarmView({
  webcamDetail,
  cameraTarget,
  requestedFarm,
  inventoryFor,
  attachInventory,
}: FarmViewOptions = {}) {
  // Per component instance, client-only. Never serialize private scope into a Nuxt payload.
  const state = shallowRef<FarmViewState>({ kind: 'loading' })
  const now = shallowRef({ wall: 0, mono: 0 })
  const clock = () => ({ wall: Date.now(), mono: performance.now() })
  let feed: ReturnType<typeof createAuthenticatedFarmStatusFeed> | undefined
  // Streams arrive only through camera-purpose authorization for server
  // assignment refs; revocation publishes null synchronously.
  const cameras = shallowRef<
    ReadonlyMap<string, { stream: MediaStream; cameraId?: string }>
  >(new Map())
  const view = createFarmView({
    read: (path, signal, query) =>
      $fetch<unknown>(path, {
        signal,
        ...(query === undefined ? {} : { query }),
        retry: 0,
        timeout: 10_000,
        cache: 'no-store',
      }),
    ...(requestedFarm ? { requestedFarm } : {}),
    listKeys: listDeviceKeys,
    clock,
    changed: (next) => {
      state.value = next
    },
    feed: {
      open(input) {
        if (!feed) {
          input.onHealth({ kind: 'closed', reason: 'rejected' })
          return { close() {} }
        }
        const handle = feed.open(input)
        // The inventory surface belongs to this exact transport and ends with
        // it, so held rows never outlive the admitted session.
        attachInventory?.(input.agentId, handle.inventory())
        return {
          close() {
            attachInventory?.(input.agentId, null)
            handle.close()
          },
        }
      },
    },
  })
  if (requestedFarm)
    watch(requestedFarm, (requested) => {
      if (state.value.kind !== 'ready') return
      const selected = resolveFarmScope(state.value.farms, requested)?.farmId
      if (selected !== state.value.scope?.farmId)
        void view.selectFarm(selected ?? '')
    })
  let timer: ReturnType<typeof setInterval> | undefined
  let stopAuthInvalidation: (() => void) | undefined
  const revalidate = () => {
    view.invalidate()
    if (document.visibilityState !== 'hidden') void view.discover()
  }
  const hide = () => view.invalidate()
  onMounted(() => {
    feed = createAuthenticatedFarmStatusFeed({
      ...(webcamDetail ? { webcamDetail } : {}),
      ...(cameraTarget ? { cameraTarget } : {}),
      ...(inventoryFor ? { inventoryFor } : {}),
      onCamera({ assignmentId, stream, cameraId }) {
        const next = new Map(cameras.value)
        if (stream)
          next.set(assignmentId, { stream, ...(cameraId ? { cameraId } : {}) })
        else next.delete(assignmentId)
        cameras.value = next
      },
      resolveKey: createFarmStatusKeyResolver({
        isCurrent(scope, keyId) {
          const current = state.value
          return (
            current.kind === 'ready' &&
            current.accountId === scope.accountId &&
            current.scope?.accountId === scope.accountId &&
            current.scope.farmId === scope.farmId &&
            current.scope.viewEpoch === scope.viewEpoch &&
            current.keys.kind === 'available' &&
            current.keys.selected === keyId
          )
        },
      }),
    })
    now.value = clock()
    void view.discover()
    timer = setInterval(() => {
      now.value = clock()
      view.tick()
    }, 1000)
    window.addEventListener('focus', revalidate)
    window.addEventListener('pageshow', revalidate)
    window.addEventListener('pagehide', hide)
    stopAuthInvalidation = listenForAuthInvalidation(revalidate)
    document.addEventListener('visibilitychange', revalidate)
  })
  onBeforeRouteLeave(hide)
  onBeforeUnmount(() => {
    view.dispose()
    feed = undefined
    cameras.value = new Map()
    clearInterval(timer)
    window.removeEventListener('focus', revalidate)
    window.removeEventListener('pageshow', revalidate)
    window.removeEventListener('pagehide', hide)
    stopAuthInvalidation?.()
    document.removeEventListener('visibilitychange', revalidate)
  })
  return {
    state,
    now,
    ready: computed(() => (state.value.kind === 'ready' ? state.value : null)),
    cameraFor: (assignmentId: string, cameraId?: string) => {
      const camera = cameras.value.get(assignmentId)
      return camera && (cameraId === undefined || camera.cameraId === cameraId)
        ? camera.stream
        : null
    },
    ...view,
  }
}
