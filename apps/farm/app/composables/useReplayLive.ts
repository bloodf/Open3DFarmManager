import { computed, watch, type Ref } from 'vue'
import { useFarmControls } from '../components/farm/useFarmControls.ts'
import { useFarmView } from './useFarmView.ts'
import {
  liveReplayIndex,
  type LiveReplayInfo,
  type ReplaySend,
} from '../utils/replay-live.ts'
import {
  checkReplayConnection,
  replayWithFreshAvailability,
} from '../utils/replay-availability.ts'
import { replayWithRequestedAudit } from '../utils/library-replay-audit.ts'
import { activeSlotSpools } from '../utils/slot-spools.ts'
import { readReplaySpoolWeights } from '../utils/replay-spool-weights.ts'

/**
 * The live, signed session replay needs: which printers can be picked right
 * now and the one signed `start_library_print`. Client-only, like the farm view.
 */
export function useReplayLive(farmId: Ref<string>) {
  const view = useFarmView()
  watch(
    [farmId, view.ready],
    ([selected, current]) => {
      if (current && (current.scope?.farmId ?? '') !== selected)
        void view.selectFarm(selected)
    },
    { immediate: true },
  )
  const controls = useFarmControls(view, { value: null })
  const index = computed<ReadonlyMap<string, LiveReplayInfo>>(() => {
    const current =
      view.ready.value?.scope?.farmId === farmId.value ? view.ready.value : null
    return current
      ? liveReplayIndex(
          current.rows,
          current.keys,
          controls.pauseEnabled.value,
          view.now.value,
          (row) =>
            activeSlotSpools({
              farmId: farmId.value,
              row,
              inventory: current.spools,
              now: view.now.value,
            }),
        )
      : new Map()
  })
  const liveFor = (printerKey: string) => index.value.get(printerKey)
  const send: ReplaySend = async (
    printerKey,
    args,
    selectionCurrent = () => true,
    versionId,
  ) => {
    const scope = view.ready.value?.scope
    const row = view.ready.value?.rows.find(
      (item) => item.assignment.printerKey === printerKey,
    )
    if (!row || scope?.farmId !== farmId.value)
      return versionId
        ? { outcome: 'not-sent', code: 'stale-selection' }
        : { outcome: 'not-sent' }
    const assignment = { ...row.assignment }
    const { farmId: selectedFarmId, viewEpoch } = scope
    const abort = new AbortController()
    const current = () =>
      selectionCurrent() &&
      farmId.value === selectedFarmId &&
      view.ready.value?.scope?.farmId === selectedFarmId &&
      view.ready.value.scope.viewEpoch === viewEpoch &&
      view.ready.value.rows.some(
        ({ assignment: current }) =>
          current.assignmentId === assignment.assignmentId &&
          current.agentId === assignment.agentId &&
          current.printerKey === assignment.printerKey &&
          current.status === 'active' &&
          current.connectorStatus === 'approved',
      )
    return replayWithRequestedAudit({
      farmId: selectedFarmId,
      printerAssignmentId: assignment.assignmentId,
      ...(versionId !== undefined ? { versionId } : {}),
      args,
      current,
      fetch: (url, options) => $fetch<unknown>(url, options),
      run: (frozenArgs) =>
        replayWithFreshAvailability({
          isLive: () => !!liveFor(printerKey)?.live,
          current,
          connect: (onState) =>
            controls.connectFiles(row, abort.signal, onState),
          args: frozenArgs,
        }),
    })
  }
  send.spoolWeightScope = (printerKey) => {
    const ready = view.ready.value
    const row = ready?.rows.find(
      (item) => item.assignment.printerKey === printerKey,
    )
    if (
      !ready ||
      ready.scope?.farmId !== farmId.value ||
      !row ||
      row.assignment.status !== 'active' ||
      row.assignment.connectorStatus !== 'approved' ||
      !liveFor(printerKey)?.live
    )
      return null
    return JSON.stringify([
      'farm-library',
      farmId.value,
      ready.scope.viewEpoch,
      row.assignment.assignmentId,
      row.assignment.agentId,
    ])
  }
  send.readSpoolWeights = async (selection, signal) => {
    if (send.spoolWeightScope?.(selection.printerKey) !== selection.scope)
      return null
    const row = view.ready.value?.rows.find(
      (item) => item.assignment.printerKey === selection.printerKey,
    )
    if (
      !row ||
      !liveFor(selection.printerKey)?.materials.some(
        (m) => m.slot === selection.slot,
      )
    )
      return null
    const weights = await readReplaySpoolWeights(
      farmId.value,
      row.assignment.assignmentId,
      selection.slot,
      signal,
    )
    return !signal.aborted &&
      send.spoolWeightScope?.(selection.printerKey) === selection.scope &&
      liveFor(selection.printerKey)?.materials.some(
        (m) => m.slot === selection.slot,
      )
      ? weights
      : null
  }
  send.reconnect = async (printerKey) => {
    const row = view.ready.value?.rows.find(
      (item) => item.assignment.printerKey === printerKey,
    )
    if (!row || view.ready.value?.scope?.farmId !== farmId.value) return false
    return checkReplayConnection((onState) =>
      controls.connectFiles(row, new AbortController().signal, onState),
    )
  }
  return { liveFor, send }
}
