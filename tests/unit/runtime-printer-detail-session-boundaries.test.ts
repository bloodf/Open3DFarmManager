// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { createPrinterDetailSession } from '../../packages/connector/src/runtime/printer-detail-session.ts'
import { decodePrinterDetailFrame } from '../../packages/farm-protocol/src/printer-detail.ts'

const KEY = 'printer-a'
const OTHER = 'printer-b'

/** The source shape the session drives, taken from the exported signature. */
type SessionSource = Exclude<
  ReturnType<Parameters<typeof createPrinterDetailSession>[0]>,
  undefined
>

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const encode = (value: object) => JSON.stringify(value)
const subscribe = (printerKey = KEY) =>
  encode({ v: 1, t: 'detail.subscribe', printerKey })
const leave = (printerKey = KEY) =>
  encode({ v: 1, t: 'detail.unsubscribe', printerKey })
const ask = (requestId: string, kind = 'totals', printerKey = KEY) =>
  encode({ v: 1, t: 'query.request', printerKey, requestId, kind })
const update = (printerKey = KEY) => ({
  v: 1,
  t: 'detail.update',
  printerKey,
  seq: 1,
  capabilities: ['heaters'],
  detail: { heaters: [{ name: 'bed', temperature: 54, target: 60 }] },
})
const decoded = (wires: string[]) => wires.map(decodePrinterDetailFrame)
const requestIds = (wires: string[]) =>
  wires.map((wire) => (JSON.parse(wire) as { requestId?: string }).requestId)

/** A source that records what the session asked of it. */
function recordingSource() {
  const listeners = new Set<(frame: unknown) => void>()
  const calls = { subscribes: 0, stops: 0, requests: [] as string[] }
  const source: SessionSource = {
    subscribe(listener) {
      calls.subscribes++
      listeners.add(listener)
      return () => {
        calls.stops++
        listeners.delete(listener)
      }
    },
    async request(method) {
      calls.requests.push(method)
      return { job_totals: { total_jobs: 1 } }
    },
    async readConfig() {
      return '[printer]'
    },
  }
  return {
    calls,
    push(value: unknown) {
      for (const listener of [...listeners]) listener(value)
    },
    source,
  }
}

function harness() {
  const wires: string[] = []
  const recorder = recordingSource()
  const session = createPrinterDetailSession(
    (key) => (key === KEY ? recorder.source : undefined),
    (key) => key === KEY,
    (batch) => wires.push(...batch),
  )
  return { session, wires, ...recorder }
}

/** A vendor source answers through its own query hook. */
function vendorSource(
  query: (kind: string, signal: AbortSignal) => Promise<unknown>,
) {
  const source = {
    subscribe: () => () => {},
    query,
  } as unknown as SessionSource
  const wires: string[] = []
  const session = createPrinterDetailSession(
    () => source,
    () => true,
    (batch) => wires.push(...batch),
  )
  return { session, wires }
}

describe('printer detail session boundaries', () => {
  it('claims only the frames the browser sends and leaves the rest to the application channel', () => {
    const { session } = harness()
    // Not the detail protocol at all.
    expect(session.receive('{')).toBe(false)
    expect(session.receive(encode({ v: 1, t: 'status.frame' }))).toBe(false)
    // Detail frames the Connector sends, echoed back by the browser.
    expect(session.receive(encode(update()))).toBe(false)
    expect(
      session.receive(
        encode({
          v: 1,
          t: 'query.response',
          printerKey: KEY,
          requestId: 'r',
          kind: 'totals',
          data: { jobs: 0, printSeconds: 0, filamentMm: 0 },
        }),
      ),
    ).toBe(false)
    // The frames the browser sends are the session's own.
    expect(session.receive(subscribe())).toBe(true)
    expect(session.receive(leave())).toBe(true)
    expect(session.receive(ask('r'))).toBe(true)
  })

  it('never asks a source about a printer the session may not read', async () => {
    const { session, wires, calls } = harness()
    session.receive(subscribe())
    session.receive(ask('other', 'totals', OTHER))
    await tick()
    expect(calls.requests).toEqual([])
    expect(wires).toEqual([])
  })

  it('keeps one subscription and one update per frame when the page subscribes twice', () => {
    const { session, wires, calls, push } = harness()
    session.receive(subscribe())
    session.receive(subscribe())
    expect(calls.subscribes).toBe(1)
    push(update())
    expect(decoded(wires)).toEqual([update()])
  })

  it('releases the source on leave and refuses the queries that follow', async () => {
    const { session, wires, calls } = harness()
    session.receive(subscribe())
    session.receive(leave())
    expect(calls.stops).toBe(1)
    wires.length = 0
    session.receive(ask('after-leave'))
    await tick()
    expect(calls.requests).toEqual([])
    expect(wires).toEqual([])
  })

  it('answers again once the page subscribes a second time', async () => {
    const { session, wires, calls } = harness()
    session.receive(subscribe())
    session.receive(leave())
    session.receive(subscribe())
    expect(calls.subscribes).toBe(2)
    wires.length = 0
    session.receive(ask('again'))
    await tick()
    expect(decoded(wires)).toEqual([
      {
        v: 1,
        t: 'query.response',
        printerKey: KEY,
        requestId: 'again',
        kind: 'totals',
        data: { jobs: 1, printSeconds: 0, filamentMm: 0 },
      },
    ])
  })

  it('aborts the query in flight when the session closes and answers nothing after it', async () => {
    const signals: AbortSignal[] = []
    const release: Array<() => void> = []
    const { session, wires } = vendorSource((_kind, signal) => {
      signals.push(signal)
      return new Promise((resolve) => release.push(() => resolve({ data: [] })))
    })
    session.receive(subscribe())
    session.receive(ask('in-flight', 'files'))
    await tick()
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(false)
    session.close()
    expect(signals[0]!.aborted).toBe(true)
    release[0]!()
    await tick()
    expect(wires).toEqual([])
  })

  it('closes once and starts nothing after the session is closed', () => {
    const { session, calls } = harness()
    session.receive(subscribe())
    session.close()
    session.close()
    expect(calls.stops).toBe(1)
    session.receive(subscribe())
    expect(calls.subscribes).toBe(1)
  })

  it('drops a frame the protocol rejects and keeps the stream alive', () => {
    const { session, wires, push } = harness()
    session.receive(subscribe())
    push({ v: 1, t: 'detail.update', printerKey: KEY })
    expect(wires).toEqual([])
    push(update())
    expect(decoded(wires)).toEqual([update()])
  })

  it('answers a failed vendor query with an error instead of silence', async () => {
    const { session, wires } = vendorSource(() =>
      Promise.reject(new Error('Invalid Bambu credentials')),
    )
    session.receive(subscribe())
    session.receive(ask('failed', 'files'))
    await tick()
    expect(decoded(wires)).toEqual([
      {
        v: 1,
        t: 'query.response',
        printerKey: KEY,
        requestId: 'failed',
        kind: 'files',
        error: 'unavailable',
      },
    ])
  })

  it('drops the queries beyond the per-session bound and frees a slot when one settles', async () => {
    const release: Array<() => void> = []
    const calls: string[] = []
    const source: SessionSource = {
      subscribe: () => () => {},
      async request(method) {
        calls.push(method)
        return new Promise((resolve) =>
          release.push(() => resolve({ job_totals: { total_jobs: 1 } })),
        )
      },
      async readConfig() {
        return '[printer]'
      },
    }
    const wires: string[] = []
    const session = createPrinterDetailSession(
      () => source,
      () => true,
      (batch) => wires.push(...batch),
    )
    session.receive(subscribe())
    // Twelve queries at once: the session keeps four in flight and drops the
    // rest, which is the bound the browser page relies on.
    for (let index = 0; index < 12; index++) session.receive(ask(`q${index}`))
    expect(calls).toHaveLength(4)
    for (const settle of release) settle()
    await tick()
    expect(requestIds(wires)).toEqual(['q0', 'q1', 'q2', 'q3'])
    // A settled query gives its slot back.
    wires.length = 0
    session.receive(ask('after'))
    await tick()
    expect(calls).toHaveLength(5)
    release.at(-1)!()
    await tick()
    expect(requestIds(wires)).toEqual(['after'])
  })
})
