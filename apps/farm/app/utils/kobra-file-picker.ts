import { watch } from 'vue'
import type { FileListResult } from '../../../../packages/farm-protocol/src/file-list.ts'
import type { FarmPauseControl } from './webrtc/farm-pause-control.ts'

type PrinterFile = Extract<FileListResult, { ok: true }>['files'][number]
type Session = Pick<FarmPauseControl, 'listFiles' | 'close' | 'dispose'>

/**
 * Who a listing belongs to. Every field is a stable identity, never live
 * telemetry: a change of any of them makes earlier rows and replies stale.
 */
export interface KobraFilePickerContext {
  farmId: string
  assignmentId: string
  agentId: string
  printerKey: string
  /** Selected farm key; a new key is a new authorization generation. */
  keyId: string
}

export interface KobraFileRow {
  name: string
  estimatedTime?: number
  layers?: number
}

export type KobraFilePickerStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface KobraFilePickerState {
  context: string | null
  generation: number
  status: KobraFilePickerStatus
  rows: readonly KobraFileRow[]
  selectedName: string
}

export const UNKNOWN_METADATA = 'Não informado'

export function contextKey(context: KobraFilePickerContext | null) {
  return context
    ? JSON.stringify([
        context.farmId,
        context.assignmentId,
        context.agentId,
        context.printerKey,
        context.keyId,
      ])
    : null
}

function identityKey(context: KobraFilePickerContext) {
  return JSON.stringify([
    context.farmId,
    context.assignmentId,
    context.agentId,
    context.printerKey,
  ])
}

/** `3723` → `1 h 2 min 3 s`; missing or invalid → `Não informado`. */
export function formatEstimatedTime(seconds: number | undefined) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0)
    return UNKNOWN_METADATA
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const parts = [
    hours ? `${hours} h` : '',
    minutes ? `${minutes} min` : '',
    rest || !total ? `${rest} s` : '',
  ].filter(Boolean)
  return parts.join(' ')
}

/** `218` → `218 camadas`; zero is a valid count. */
export function formatLayers(layers: number | undefined) {
  if (typeof layers !== 'number' || !Number.isSafeInteger(layers) || layers < 0)
    return UNKNOWN_METADATA
  return `${layers} ${layers === 1 ? 'camada' : 'camadas'}`
}

/**
 * Selectable rows from one listing: plain files only, source order kept,
 * names that appear more than once dropped as ambiguous. Metadata is copied
 * only when valid; nothing here grants permission to start a file.
 */
export function pickerRows(files: readonly PrinterFile[]): KobraFileRow[] {
  const counts = new Map<string, number>()
  for (const file of files)
    counts.set(file.name, (counts.get(file.name) ?? 0) + 1)
  return files
    .filter(
      (file) =>
        !file.directory &&
        !file.printUnsupported &&
        counts.get(file.name) === 1,
    )
    .map((file) => ({
      name: file.name,
      ...(typeof file.estimatedTime === 'number' &&
      Number.isFinite(file.estimatedTime) &&
      file.estimatedTime >= 0
        ? { estimatedTime: file.estimatedTime }
        : {}),
      ...(typeof file.layers === 'number' &&
      Number.isSafeInteger(file.layers) &&
      file.layers >= 0
        ? { layers: file.layers }
        : {}),
    }))
}

/** Metadata of the current selection, or nothing when no row is selected. */
export function selectedPreview(state: KobraFilePickerState) {
  if (!state.selectedName || state.status !== 'ready') return undefined
  const row = state.rows.find((item) => item.name === state.selectedName)
  return row
    ? {
        name: row.name,
        duration: formatEstimatedTime(row.estimatedTime),
        layers: formatLayers(row.layers),
      }
    : undefined
}

/**
 * Local file list for one printer. Each explicit refresh opens one fresh
 * session, sends exactly one list request and always closes it. Selecting a
 * row only changes local state; nothing here sends a printer command.
 */
export function createKobraFilePicker(input: {
  connect(
    context: KobraFilePickerContext,
    signal: AbortSignal,
  ): Promise<Session>
  changed(state: KobraFilePickerState): void
  /** A picker-derived file name disappeared from a newer listing. */
  pickerFileRemoved(name: string): void
}) {
  let context: KobraFilePickerContext | null = null
  let identity: string | null = null
  let active: AbortController | undefined
  let disposed = false
  let state: KobraFilePickerState = {
    context: null,
    generation: 0,
    status: 'idle',
    rows: [],
    selectedName: '',
  }
  function publish(next: Partial<KobraFilePickerState>) {
    state = { ...state, ...next }
    input.changed(state)
  }
  function invalidate() {
    active?.abort()
    active = undefined
  }
  function current(controller: AbortController, generation: number) {
    return (
      !disposed &&
      !controller.signal.aborted &&
      active === controller &&
      state.generation === generation
    )
  }
  return {
    get state() {
      return state
    },
    /**
     * Applies the page's current context. Returns true when the printer or
     * farm identity changed, so the caller clears its own manual inputs.
     * Availability is the existing list admission, not start authorization.
     */
    setContext(next: KobraFilePickerContext | null, available = true) {
      if (disposed) return false
      const nextIdentity = next ? identityKey(next) : identity
      const changed = identity !== null && nextIdentity !== identity
      identity = nextIdentity
      const key = available ? contextKey(next) : null
      if (key === state.context) return changed
      invalidate()
      context = available ? next : null
      publish({
        context: key,
        generation: state.generation + 1,
        status: 'idle',
        rows: [],
        selectedName: '',
      })
      return changed
    },
    async refresh() {
      const captured = context
      if (disposed || !captured) return
      invalidate()
      const controller = new AbortController()
      active = controller
      const generation = state.generation + 1
      const previous = state.selectedName
      publish({ generation, status: 'loading', rows: [] })
      let session: Session | undefined
      const close = () => session?.close()
      controller.signal.addEventListener('abort', close, { once: true })
      try {
        session = await input.connect(captured, controller.signal)
        controller.signal.throwIfAborted()
        const result = await session.listFiles(captured.printerKey)
        if (!current(controller, generation)) return
        if (!result.ok || result.printer_key !== captured.printerKey) {
          publish({ status: 'error', rows: [], selectedName: '' })
          return
        }
        const rows = pickerRows(result.files)
        const selected = state.selectedName
        const survives = rows.some((row) => row.name === selected)
        publish({
          status: 'ready',
          rows,
          selectedName: survives ? selected : '',
        })
        if (selected && !survives && selected === previous)
          input.pickerFileRemoved(selected)
      } catch {
        if (current(controller, generation))
          publish({ status: 'error', rows: [], selectedName: '' })
      } finally {
        controller.signal.removeEventListener('abort', close)
        if (active === controller) active = undefined
        session?.close()
        await session?.dispose()
      }
    },
    /** Returns a text box update, including clearing a picker-derived name. */
    select(name: string, currentFilename?: string) {
      if (disposed) return undefined
      if (!name) {
        const previous = state.selectedName
        publish({ selectedName: '' })
        return previous && currentFilename === previous ? '' : undefined
      }
      if (
        state.status !== 'ready' ||
        !state.rows.some((row) => row.name === name)
      )
        return undefined
      publish({ selectedName: name })
      return name
    },
    /** A text box edit keeps the selection only for the exact same name. */
    manualInput(value: string) {
      if (!disposed && state.selectedName && value !== state.selectedName)
        publish({ selectedName: '' })
    },
    dispose() {
      if (disposed) return
      invalidate()
      publish({
        generation: state.generation + 1,
        status: 'idle',
        rows: [],
        selectedName: '',
      })
      disposed = true
      context = null
    },
  }
}

export type KobraFilePicker = ReturnType<typeof createKobraFilePicker>

/** Bind the page's existing list admission to the controller's invalidation. */
export function watchKobraFilePickerContext(input: {
  picker: KobraFilePicker
  context(): KobraFilePickerContext | null
  available(): boolean
  identityChanged(): void
}) {
  return watch(
    () => [input.context(), input.available()] as const,
    ([context, available]) => {
      if (input.picker.setContext(context, available)) input.identityChanged()
    },
    // Invalidate even if admission is restored before Vue's next render.
    { immediate: true, flush: 'sync' },
  )
}
