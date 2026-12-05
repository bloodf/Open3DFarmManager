import { describe, expect, it, vi } from 'vitest'
import type { FileListResult } from '../../packages/farm-protocol/src/file-list.ts'
import {
  createKobraFilePicker,
  formatEstimatedTime,
  formatLayers,
  pickerRows,
  selectedPreview,
  type KobraFilePickerContext,
  type KobraFilePickerState,
} from '../../apps/farm/app/utils/kobra-file-picker.ts'

const context: KobraFilePickerContext = {
  farmId: 'farm_1',
  assignmentId: 'assignment_1',
  agentId: 'agent_1',
  printerKey: 'printer_1',
  keyId: 'key_1',
}

// Literal generic result from the integration contract; the second row has no details.
const literal: FileListResult = {
  type: 'files.list.result',
  request_id: 'request_1',
  printer_key: 'printer_1',
  ok: true,
  files: [
    {
      name: 'sample.3mf',
      size: 1234,
      modified: 1700000,
      estimatedTime: 3723,
      layers: 218,
    },
    { name: 'sample.gcode', size: 500, modified: 1700000.001 },
  ],
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

function mockSession(result: Promise<FileListResult> | FileListResult) {
  return {
    listFiles: vi.fn(async (_key: string) => result),
    sendFile: vi.fn(),
    issueControlCommand: vi.fn(),
    close: vi.fn(),
    dispose: vi.fn(async () => {}),
  }
}

function setup(
  sessions: ReturnType<typeof mockSession>[],
  connect?: (signal: AbortSignal) => Promise<ReturnType<typeof mockSession>>,
) {
  const states: KobraFilePickerState[] = []
  const removed: string[] = []
  const contexts: KobraFilePickerContext[] = []
  let index = 0
  const picker = createKobraFilePicker({
    connect: vi.fn(async (ctx: KobraFilePickerContext, signal: AbortSignal) => {
      contexts.push(ctx)
      if (connect) return connect(signal)
      const session = sessions[index++]
      if (!session) throw Error('no session')
      return session
    }),
    changed: (state) => states.push(state),
    pickerFileRemoved: (name) => removed.push(name),
  })
  return { picker, states, removed, contexts }
}

describe('Kobra file picker formatting', () => {
  it('renders the literal duration and layer count', () => {
    expect(formatEstimatedTime(3723)).toBe('1 h 2 min 3 s')
    expect(formatLayers(218)).toBe('218 camadas')
  })

  it('treats zero as valid and missing or invalid as unknown', () => {
    expect(formatEstimatedTime(0)).toBe('0 s')
    expect(formatLayers(0)).toBe('0 camadas')
    expect(formatLayers(1)).toBe('1 camada')
    expect(formatEstimatedTime(undefined)).toBe('Não informado')
    expect(formatEstimatedTime(-1)).toBe('Não informado')
    expect(formatEstimatedTime(Number.NaN)).toBe('Não informado')
    expect(formatLayers(undefined)).toBe('Não informado')
    expect(formatLayers(2.5)).toBe('Não informado')
    expect(formatLayers(-3)).toBe('Não informado')
  })

  it('drops directories, unsupported and ambiguous duplicate names', () => {
    const rows = pickerRows([
      { name: 'a.3mf', size: 1, modified: 0 },
      { name: 'dir', size: 0, modified: 0, directory: true },
      { name: 'x.gcode', size: 0, modified: 0, printUnsupported: true },
      { name: 'dup.gcode', size: 1, modified: 0, layers: 5 },
      { name: 'dup.gcode', size: 2, modified: 0, layers: 6 },
      { name: 'b.gcode', size: 1, modified: 0 },
    ])
    expect(rows).toEqual([{ name: 'a.3mf' }, { name: 'b.gcode' }])
  })
})

describe('Kobra file picker controller', () => {
  it('lists once on an explicit refresh and closes the session', async () => {
    const session = mockSession(literal)
    const { picker, states } = setup([session])
    expect(picker.setContext(context)).toBe(false)
    expect(session.listFiles).not.toHaveBeenCalled()

    const pending = picker.refresh()
    expect(picker.state.status).toBe('loading')
    await pending

    expect(session.listFiles).toHaveBeenCalledTimes(1)
    expect(session.listFiles).toHaveBeenCalledWith('printer_1')
    expect(session.close).toHaveBeenCalled()
    expect(session.dispose).toHaveBeenCalledTimes(1)
    expect(session.issueControlCommand).not.toHaveBeenCalled()
    expect(session.sendFile).not.toHaveBeenCalled()
    expect(picker.state.status).toBe('ready')
    expect(picker.state.rows.map((row) => row.name)).toEqual([
      'sample.3mf',
      'sample.gcode',
    ])
    // No automatic selection of the first row.
    expect(picker.state.selectedName).toBe('')
    expect(selectedPreview(picker.state)).toBeUndefined()
    expect(states.at(-1)).toBe(picker.state)
  })

  it('selecting copies the exact name and preview without any command', async () => {
    const session = mockSession(literal)
    const { picker } = setup([session])
    picker.setContext(context)
    await picker.refresh()

    expect(picker.select('sample.3mf')).toBe('sample.3mf')
    expect(selectedPreview(picker.state)).toEqual({
      name: 'sample.3mf',
      duration: '1 h 2 min 3 s',
      layers: '218 camadas',
    })
    expect(picker.select('sample.gcode')).toBe('sample.gcode')
    expect(selectedPreview(picker.state)).toEqual({
      name: 'sample.gcode',
      duration: 'Não informado',
      layers: 'Não informado',
    })
    expect(picker.select('missing.3mf')).toBeUndefined()
    expect(picker.state.selectedName).toBe('sample.gcode')
    expect(session.listFiles).toHaveBeenCalledTimes(1)
    expect(session.issueControlCommand).not.toHaveBeenCalled()
    expect(session.sendFile).not.toHaveBeenCalled()
  })

  it('manual edits clear the preview unless the exact name still matches', async () => {
    const { picker } = setup([mockSession(literal)])
    picker.setContext(context)
    await picker.refresh()
    picker.select('sample.3mf')

    picker.manualInput('sample.3mf')
    expect(picker.state.selectedName).toBe('sample.3mf')
    picker.manualInput('sample.3m')
    expect(picker.state.selectedName).toBe('')
    expect(selectedPreview(picker.state)).toBeUndefined()

    picker.select('sample.3mf')
    picker.select('')
    expect(selectedPreview(picker.state)).toBeUndefined()
  })

  it('refresh keeps a surviving selection with only new metadata', async () => {
    const second = mockSession({
      ...literal,
      files: [{ name: 'sample.3mf', size: 1, modified: 0, layers: 0 }],
    })
    const gate = deferred<FileListResult>()
    const first = mockSession(literal)
    const { picker, removed } = setup([first, mockSession(gate.promise)])
    picker.setContext(context)
    await picker.refresh()
    picker.select('sample.3mf')

    const pending = picker.refresh()
    // Old metadata is cleared immediately while the new read runs.
    expect(picker.state.rows).toEqual([])
    expect(selectedPreview(picker.state)).toBeUndefined()
    gate.resolve(await second.listFiles('printer_1'))
    await pending

    expect(picker.state.selectedName).toBe('sample.3mf')
    expect(selectedPreview(picker.state)).toEqual({
      name: 'sample.3mf',
      duration: 'Não informado',
      layers: '0 camadas',
    })
    expect(removed).toEqual([])
  })

  it('refresh clears a disappeared picker name but not a manual value', async () => {
    const without = {
      ...literal,
      files: [{ name: 'other.gcode', size: 1, modified: 0 }],
    }
    const { picker, removed } = setup([
      mockSession(literal),
      mockSession(without),
      mockSession(literal),
      mockSession(without),
    ])
    picker.setContext(context)
    await picker.refresh()
    picker.select('sample.3mf')
    await picker.refresh()
    expect(picker.state.selectedName).toBe('')
    expect(removed).toEqual(['sample.3mf'])

    await picker.refresh()
    picker.select('sample.3mf')
    picker.manualInput('typed-by-hand.gcode')
    await picker.refresh()
    expect(removed).toEqual(['sample.3mf'])
    expect(picker.state.selectedName).toBe('')
  })

  it('a replacement read ignores the earlier late reply', async () => {
    const late = deferred<FileListResult>()
    const firstSession = mockSession(late.promise)
    const secondSession = mockSession({
      ...literal,
      files: [{ name: 'new.gcode', size: 1, modified: 0 }],
    })
    const { picker } = setup([firstSession, secondSession])
    picker.setContext(context)
    const first = picker.refresh()
    await Promise.resolve()
    await picker.refresh()
    late.resolve(literal)
    await first

    expect(firstSession.close).toHaveBeenCalled()
    expect(firstSession.dispose).toHaveBeenCalledTimes(1)
    expect(picker.state.rows.map((row) => row.name)).toEqual(['new.gcode'])
  })

  it('a context change invalidates rows and ignores the late reply', async () => {
    const late = deferred<FileListResult>()
    const session = mockSession(late.promise)
    const { picker, contexts } = setup([session])
    picker.setContext(context)
    const pending = picker.refresh()
    await Promise.resolve()
    const generation = picker.state.generation

    expect(picker.setContext({ ...context, printerKey: 'printer_2' })).toBe(
      true,
    )
    expect(picker.state.generation).toBeGreaterThan(generation)
    late.resolve(literal)
    await pending

    expect(contexts).toEqual([context])
    expect(session.close).toHaveBeenCalled()
    expect(session.dispose).toHaveBeenCalledTimes(1)
    expect(picker.state.status).toBe('idle')
    expect(picker.state.rows).toEqual([])
  })

  it('reports identity changes but not reconnects or new keys', async () => {
    const { picker } = setup([mockSession(literal)])
    expect(picker.setContext(context)).toBe(false)
    await picker.refresh()
    picker.select('sample.3mf')
    expect(picker.setContext(null)).toBe(false)
    expect(picker.state.rows).toEqual([])
    expect(picker.state.selectedName).toBe('')
    expect(picker.setContext(context)).toBe(false)
    expect(picker.setContext({ ...context, keyId: 'key_2' })).toBe(false)
    expect(picker.setContext({ ...context, farmId: 'farm_2' })).toBe(true)
    expect(picker.setContext({ ...context, farmId: 'farm_2' })).toBe(false)
    expect(picker.setContext({ ...context, assignmentId: 'other' })).toBe(true)
  })

  it('ignores a foreign printer reply and shows the manual fallback', async () => {
    const { picker } = setup([
      mockSession({ ...literal, printer_key: 'printer_9' }),
    ])
    picker.setContext(context)
    await picker.refresh()
    expect(picker.state.status).toBe('error')
    expect(picker.state.rows).toEqual([])
  })

  it('a refused or failed read leaves the selection-free manual fallback', async () => {
    const refused = mockSession({
      type: 'files.list.result',
      request_id: 'request_1',
      printer_key: 'printer_1',
      ok: false,
      reason: 'unauthorized',
    })
    const failing = mockSession(literal)
    failing.listFiles = vi.fn(async (_key: string): Promise<FileListResult> => {
      throw Error('channel closed')
    })
    const { picker, removed } = setup([mockSession(literal), refused, failing])
    picker.setContext(context)
    await picker.refresh()
    picker.select('sample.3mf')
    await picker.refresh()
    expect(picker.state.status).toBe('error')
    expect(picker.state.selectedName).toBe('')
    // A failure never asks the page to clear its text box.
    expect(removed).toEqual([])

    await picker.refresh()
    expect(picker.state.status).toBe('error')
    expect(failing.close).toHaveBeenCalled()
    expect(failing.dispose).toHaveBeenCalledTimes(1)
  })

  it('a connect failure is reported once and sends nothing', async () => {
    const { picker } = setup([])
    picker.setContext(context)
    await picker.refresh()
    expect(picker.state.status).toBe('error')
  })

  it('does nothing without a context and never retries by itself', async () => {
    const session = mockSession(literal)
    const { picker, contexts } = setup([session])
    await picker.refresh()
    expect(contexts).toEqual([])
    expect(picker.state.status).toBe('idle')
  })

  it('unmount aborts the in-flight read, closes it and ignores the reply', async () => {
    const late = deferred<FileListResult>()
    const session = mockSession(late.promise)
    let aborted: AbortSignal | undefined
    const { picker } = setup([], async (signal) => {
      aborted = signal
      return session
    })
    picker.setContext(context)
    const pending = picker.refresh()
    await vi.waitFor(() => expect(session.listFiles).toHaveBeenCalled())
    picker.dispose()
    expect(aborted?.aborted).toBe(true)
    expect(session.close).toHaveBeenCalled()
    late.resolve(literal)
    await pending

    expect(session.dispose).toHaveBeenCalledTimes(1)
    expect(picker.state.rows).toEqual([])
    expect(picker.state.status).toBe('idle')
    await picker.refresh()
    expect(session.listFiles).toHaveBeenCalledTimes(1)
  })

  it('an abort while connecting never lists and closes the late session', async () => {
    const connected = deferred<ReturnType<typeof mockSession>>()
    const session = mockSession(literal)
    const { picker } = setup([], () => connected.promise)
    picker.setContext(context)
    const pending = picker.refresh()
    picker.setContext({ ...context, keyId: 'key_2' })
    connected.resolve(session)
    await pending

    expect(session.listFiles).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalled()
    expect(session.dispose).toHaveBeenCalledTimes(1)
    expect(picker.state.status).toBe('idle')
  })
})
