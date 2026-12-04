import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PauseCapabilityHandle } from '../../packages/connector/src/auth/pause-capability.ts'
import {
  FILE_ADMISSION_GRACE_MS,
  awaitAdmittedHandle,
} from '../../packages/connector/src/files/admission-grace.ts'
import { createFileList } from '../../packages/connector/src/runtime/file-list.ts'
import { createFileUpload } from '../../packages/connector/src/runtime/file-upload.ts'
import { FileListResponse } from '../../packages/farm-protocol/src/file-list.ts'

// The wait treats a handle as opaque; only its identity matters here.
const opaque = () => Object.freeze({}) as unknown as PauseCapabilityHandle

let monotonic = 0
async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 25) {
    monotonic += 25
    await vi.advanceTimersByTimeAsync(25)
  }
}
function observe<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T } = { done: false }
  void promise.then((value) => Object.assign(state, { done: true, value }))
  return state
}

beforeEach(() => {
  monotonic = 1_000
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('file admission grace', () => {
  it('returns the exact handle admitted within the grace', async () => {
    const admitted = opaque()
    let current: PauseCapabilityHandle | undefined
    const wait = observe(
      awaitAdmittedHandle(() => current, new AbortController().signal),
    )
    await advance(FILE_ADMISSION_GRACE_MS - 50)
    expect(wait.done).toBe(false)
    current = admitted
    await advance(25)
    expect(wait.done).toBe(true)
    expect(wait.value).toBe(admitted)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays expired when admission arrives after the grace', async () => {
    let current: PauseCapabilityHandle | undefined
    const read = vi.fn(() => current)
    const wait = observe(
      awaitAdmittedHandle(read, new AbortController().signal),
    )
    await advance(FILE_ADMISSION_GRACE_MS - 25)
    expect(wait.done).toBe(false)
    await advance(25)
    expect(wait).toEqual({ done: true, value: undefined })

    const reads = read.mock.calls.length
    current = opaque()
    await advance(100)
    expect(wait.value).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(reads)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not reuse a handle from an earlier wait', async () => {
    let current: PauseCapabilityHandle | undefined = opaque()
    const read = () => current
    const signal = new AbortController().signal
    await expect(awaitAdmittedHandle(read, signal, 50)).resolves.toBe(current)
    current = undefined
    const wait = observe(awaitAdmittedHandle(read, signal, 50))
    await advance(50)
    expect(wait).toEqual({ done: true, value: undefined })
  })

  it('measures the grace on the monotonic clock, not the wall clock', async () => {
    const wait = observe(
      awaitAdmittedHandle(() => undefined, new AbortController().signal, 100),
    )
    vi.setSystemTime(Date.now() + 3_600_000)
    await advance(50)
    expect(wait.done).toBe(false)
    vi.setSystemTime(0)
    await advance(50)
    expect(wait.done).toBe(true)
  })

  it('yields no handle once aborted, even if one was admitted meanwhile', async () => {
    const controller = new AbortController()
    let current: PauseCapabilityHandle | undefined
    const wait = observe(awaitAdmittedHandle(() => current, controller.signal))
    await advance(25)
    controller.abort()
    current = opaque()
    await advance(25)
    expect(wait).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('yields no handle to a caller that is already aborted', async () => {
    await expect(
      awaitAdmittedHandle(opaque, AbortSignal.abort()),
    ).resolves.toBeUndefined()
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'does not wait on a %s grace',
    async (graceMs) => {
      const wait = observe(
        awaitAdmittedHandle(
          () => undefined,
          new AbortController().signal,
          graceMs,
        ),
      )
      await advance(25)
      expect(wait).toEqual({ done: true, value: undefined })
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'ends the wait when the clock turns %s',
    async (reading) => {
      const wait = observe(
        awaitAdmittedHandle(() => undefined, new AbortController().signal),
      )
      await advance(25)
      monotonic = reading
      await vi.advanceTimersByTimeAsync(25)
      expect(wait).toEqual({ done: true, value: undefined })
      expect(vi.getTimerCount()).toBe(0)
    },
  )
})

describe('file listing behind the admission grace', () => {
  function session() {
    let current: PauseCapabilityHandle | undefined
    const send = vi.fn<(wire: string) => void>()
    const targetFor = vi.fn(() => undefined)
    const files = createFileList({
      admittedHandle: () => current,
      send,
      targetFor,
    })
    files.receive(
      JSON.stringify({
        type: 'files.list',
        printer_key: 'printer-a',
        request_id: 'request-a',
      }),
    )
    return {
      files,
      send,
      targetFor,
      admit(printerKey: string) {
        const capability = {
          printer_key: printerKey,
          role: 'owner',
          actions: ['start_print'],
        }
        current = { current: capability } as unknown as PauseCapabilityHandle
      },
    }
  }

  it('refuses a capability admitted for another printer', async () => {
    const { files, send, targetFor, admit } = session()
    await advance(25)
    admit('printer-b')
    await advance(25)
    await files.settled()
    expect(targetFor).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledOnce()
    expect(
      FileListResponse.parse(JSON.parse(send.mock.lastCall![0])),
    ).toMatchObject({ ok: false, reason: 'unauthorized' })
    await files.close()
  })
})

describe('file upload behind the admission grace', () => {
  it('never reaches the printer for an offer closed during the grace', async () => {
    let current: PauseCapabilityHandle | undefined
    const send = vi.fn<(wire: string) => void>()
    const targetFor = vi.fn(() => undefined)
    const upload = createFileUpload({
      // Never created: the offer is refused before any file is staged.
      directory: join(tmpdir(), `admission-grace-${randomUUID()}`),
      admittedHandle: () => current,
      send,
      targetFor,
    })
    upload.receive(
      JSON.stringify({
        type: 'offer',
        transfer_id: 'transfer-a',
        name: 'part.gcode',
        size: 1,
        sha256: 'a'.repeat(64),
        printer_key: 'printer-a',
      }),
    )
    await advance(25)
    await upload.close()
    const capability = {
      printer_key: 'printer-a',
      role: 'owner',
      actions: ['start_print'],
    }
    current = { current: capability } as unknown as PauseCapabilityHandle
    await advance(25)
    await upload.settled()
    expect(targetFor).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})
