import { onTestFinished, describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import type { FileListResult } from '../../packages/farm-protocol/src/file-list.ts'
import {
  createKobraFilePicker,
  selectedPreview,
  watchKobraFilePickerContext,
  type KobraFilePickerContext,
} from '../../apps/farm/app/utils/kobra-file-picker.ts'

const initial: KobraFilePickerContext = {
  farmId: 'farm_1',
  assignmentId: 'assignment_1',
  agentId: 'agent_1',
  printerKey: 'printer_1',
  keyId: 'key_1',
}

function listing(name = 'part.gcode'): FileListResult {
  return {
    type: 'files.list.result',
    request_id: 'list_1',
    printer_key: 'printer_1',
    ok: true,
    files: [{ name, size: 123, modified: 1, estimatedTime: 90, layers: 12 }],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// Read-only RTC sessions deliberately have no printer command methods.
function session(result: FileListResult | Promise<FileListResult>) {
  return {
    listFiles: vi.fn(async (_printerKey: string) => result),
    close: vi.fn(),
    dispose: vi.fn(async () => {}),
  }
}

function setup(sessions: ReturnType<typeof session>[], admitted = true) {
  const context = shallowRef<KobraFilePickerContext | null>(initial)
  const available = ref(admitted)
  const identityChanged = vi.fn()
  const signals: AbortSignal[] = []
  const connect = vi.fn(
    async (_context: KobraFilePickerContext, signal: AbortSignal) => {
      signals.push(signal)
      const next = sessions.shift()
      if (!next) throw Error('Unexpected RTC connection')
      return next
    },
  )
  const picker = createKobraFilePicker({
    connect,
    changed: vi.fn(),
    pickerFileRemoved: vi.fn(),
  })
  // This is the binding consumed by the page, including synchronous admission
  // invalidation, rather than a second implementation of the page's watcher.
  const stop = watchKobraFilePickerContext({
    picker,
    context: () => context.value,
    available: () => available.value,
    identityChanged,
  })
  onTestFinished(() => {
    stop()
    picker.dispose()
  })
  return { picker, context, available, identityChanged, connect, signals }
}

describe('live picker admission and selection', () => {
  it.each(['part.3mf', 'part.gcode'])(
    'rejects a late %s listing after admission loss and requires explicit refresh',
    async (name) => {
      const pending = deferred<FileListResult>()
      const first = session(listing(name))
      const stale = session(pending.promise)
      const fresh = session(listing(name))
      const { picker, available, connect, signals } = setup([
        first,
        stale,
        fresh,
      ])
      await picker.refresh()
      expect(picker.select(name, '')).toBe(name)
      expect(selectedPreview(picker.state)).toEqual({
        name,
        duration: '1 min 30 s',
        layers: '12 camadas',
      })

      const refresh = picker.refresh()
      await vi.waitFor(() => expect(stale.listFiles).toHaveBeenCalledOnce())
      const generation = picker.state.generation
      available.value = false
      expect(signals[1]?.aborted).toBe(true)
      expect(stale.close).toHaveBeenCalledOnce()
      expect(picker.state).toMatchObject({
        context: null,
        status: 'idle',
        rows: [],
        selectedName: '',
      })
      expect(picker.state.generation).toBeGreaterThan(generation)
      expect(selectedPreview(picker.state)).toBeUndefined()

      // Restoration in the same tick must not hide the intervening loss.
      available.value = true
      pending.resolve(listing(name))
      await refresh
      expect(picker.state.status).toBe('idle')
      expect(picker.state.rows).toEqual([])
      expect(picker.state.selectedName).toBe('')
      expect(selectedPreview(picker.state)).toBeUndefined()
      expect(connect).toHaveBeenCalledTimes(2)
      expect(stale.dispose).toHaveBeenCalledOnce()

      await picker.refresh()
      expect(connect).toHaveBeenCalledTimes(3)
      expect(fresh.listFiles).toHaveBeenCalledExactlyOnceWith('printer_1')
      expect(picker.state.status).toBe('ready')
      expect(picker.state.selectedName).toBe('')
      expect(selectedPreview(picker.state)).toBeUndefined()
      expect(fresh.close).toHaveBeenCalledOnce()
      expect(fresh.dispose).toHaveBeenCalledOnce()
    },
  )

  it('does not list while unavailable or automatically list when re-enabled', async () => {
    const { picker, available, connect } = setup([session(listing())], false)
    await picker.refresh()
    expect(connect).not.toHaveBeenCalled()
    available.value = true
    expect(connect).not.toHaveBeenCalled()
    expect(picker.state.status).toBe('idle')
    await picker.refresh()
    expect(connect).toHaveBeenCalledOnce()
    expect(picker.state.selectedName).toBe('')
  })

  it('keeps a valid selection in the same context without another request', async () => {
    const { picker, context, connect, identityChanged } = setup([
      session(listing()),
    ])
    await picker.refresh()
    expect(picker.state.selectedName).toBe('')
    expect(picker.select('part.gcode', '')).toBe('part.gcode')
    const generation = picker.state.generation
    context.value = { ...initial }
    expect(picker.state.generation).toBe(generation)
    expect(picker.state.selectedName).toBe('part.gcode')
    expect(selectedPreview(picker.state)).toEqual({
      name: 'part.gcode',
      duration: '1 min 30 s',
      layers: '12 camadas',
    })
    expect(connect).toHaveBeenCalledOnce()
    expect(identityChanged).not.toHaveBeenCalled()
  })

  it.each([
    ['farmId', true],
    ['assignmentId', true],
    ['agentId', true],
    ['printerKey', true],
    ['keyId', false],
  ] as const)(
    'invalidates a pending reply on %s change and preserves identity-reset semantics',
    async (field, clearsInputs) => {
      const pending = deferred<FileListResult>()
      const stale = session(pending.promise)
      const { picker, context, signals, identityChanged, connect } = setup([
        session(listing()),
        stale,
      ])
      await picker.refresh()
      picker.select('part.gcode', '')
      const refresh = picker.refresh()
      await vi.waitFor(() => expect(stale.listFiles).toHaveBeenCalledOnce())
      context.value = { ...initial, [field]: 'changed' }
      expect(signals[1]?.aborted).toBe(true)
      expect(picker.state.status).toBe('idle')
      expect(picker.state.rows).toEqual([])
      expect(picker.state.selectedName).toBe('')
      expect(selectedPreview(picker.state)).toBeUndefined()
      expect(identityChanged).toHaveBeenCalledTimes(clearsInputs ? 1 : 0)
      pending.resolve(listing())
      await refresh
      expect(picker.state.status).toBe('idle')
      expect(picker.state.rows).toEqual([])
      expect(selectedPreview(picker.state)).toBeUndefined()
      expect(connect).toHaveBeenCalledTimes(2)
      expect(stale.close).toHaveBeenCalled()
      expect(stale.dispose).toHaveBeenCalledOnce()
    },
  )

  it('clears the picker-filled filename and metadata for the empty option', async () => {
    const { picker, connect } = setup([session(listing())])
    await picker.refresh()
    const filename = picker.select('part.gcode', '')
    expect(filename).toBe('part.gcode')
    expect(picker.select('', filename)).toBe('')
    expect(picker.state.selectedName).toBe('')
    expect(selectedPreview(picker.state)).toBeUndefined()
    expect(connect).toHaveBeenCalledOnce()
  })

  it.each([true, false])(
    'preserves unrelated manual text when its input watcher has run: %s',
    async (watcherRan) => {
      const { picker, connect } = setup([session(listing())])
      await picker.refresh()
      picker.select('part.gcode', '')
      if (watcherRan) picker.manualInput('operator.gcode')
      // Undefined means the page leaves the operator's text box unchanged.
      expect(picker.select('', 'operator.gcode')).toBeUndefined()
      expect(picker.state.selectedName).toBe('')
      expect(selectedPreview(picker.state)).toBeUndefined()
      expect(connect).toHaveBeenCalledOnce()
    },
  )

  it('keeps explicit manual entry when no picker row was selected', async () => {
    const { picker, connect } = setup([session(listing())])
    await picker.refresh()
    expect(picker.select('', 'operator.gcode')).toBeUndefined()
    expect(picker.select('missing.gcode', 'operator.gcode')).toBeUndefined()
    expect(connect).toHaveBeenCalledOnce()
  })

  it.each([true, false])(
    'still resets inputs on a farm change while unavailable, initially admitted: %s',
    (initiallyAdmitted) => {
      const { context, available, identityChanged } = setup(
        [],
        initiallyAdmitted,
      )
      available.value = false
      context.value = { ...initial, farmId: 'farm_2' }
      expect(identityChanged).toHaveBeenCalledOnce()
      available.value = true
      expect(identityChanged).toHaveBeenCalledOnce()
    },
  )
})
