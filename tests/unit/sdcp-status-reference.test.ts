import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SdcpIdentity } from '../../packages/connector/src/discovery/sdcp.ts'
import { createSdcpCollection } from '../../packages/connector/src/runtime/sdcp-collection.ts'
import { connectSdcp } from '../../packages/connector/src/sdcp/index.ts'

/**
 * Spec-derived, not captured: SDCP V3.0.0
 * https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0/blob/f977215761ee2e8c6d02ab06a68dc4d2b710a255/SDCP%28Smart%20Device%20Control%20Protocol%29_V3.0.0_EN.md
 * "Machine Status Description": CurrentStatus 0 idle, 1 print task, 2 transfer,
 * 3 exposure test, 4 self-check; PrintInfo.Status 5 pausing, 6 suspended,
 * 7 stopping, 8 stopped, 9 complete. See docs/compatibility/status-reference-sdcp.md.
 *
 * The real adapter and the real collection run against an in-memory transport:
 * no socket is opened and no printer is reached.
 */
const { FakeWebSocket, sockets, identity } = vi.hoisted(() => {
  type Handler = (...args: any[]) => void
  class FakeWebSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    readyState = 0
    readonly sent: string[] = []
    readonly handlers = new Map<string, Handler[]>()
    constructor(
      readonly url: string,
      readonly options: unknown,
    ) {
      sockets.push(this)
    }
    on(event: string, handler: Handler) {
      const list = this.handlers.get(event) ?? []
      list.push(handler)
      this.handlers.set(event, list)
      return this
    }
    emit(event: string, ...args: any[]) {
      for (const handler of this.handlers.get(event) ?? []) handler(...args)
    }
    send(data: string) {
      this.sent.push(data)
    }
    close() {
      this.readyState = 3
      this.emit('close')
    }
    terminate() {
      this.readyState = 3
    }
  }
  const sockets: FakeWebSocket[] = []
  const identity = {
    host: '127.0.0.1',
    brandId: 'fixture',
    mainboardId: 'fixture01',
    model: 'Saturn 4 Ultra',
    protocolVersion: 'V3.0.0',
    firmwareVersion: 'V1.0.0',
    name: 'Test',
  }
  return { FakeWebSocket, sockets, identity }
})

vi.mock('ws', () => ({ default: FakeWebSocket }))
vi.mock(
  '../../packages/connector/src/discovery/sdcp.ts',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    discoverSdcp: async () => [identity],
  }),
)

const sdcpIdentity = identity as SdcpIdentity
const printInfo = (status: number, extra: Record<string, unknown> = {}) => ({
  Status: status,
  ErrorNumber: 0,
  CurrentLayer: 25,
  TotalLayer: 100,
  ...extra,
})
const statusFrame = (
  current: unknown,
  info: Record<string, unknown> | undefined,
) =>
  JSON.stringify({
    MainboardID: 'fixture01',
    Topic: 'sdcp/status/fixture01',
    Status: { CurrentStatus: current, PrintInfo: info },
  })

function openAdapter(staleAfterMs = 100) {
  let now = 1000
  const adapter = connectSdcp(sdcpIdentity, { now: () => now, staleAfterMs })
  const socket = sockets.at(-1)!
  socket.readyState = FakeWebSocket.OPEN
  socket.emit('open')
  return {
    adapter,
    socket,
    publish: (raw: string) => socket.emit('message', Buffer.from(raw)),
    advance: (ms: number) => {
      now += ms
    },
  }
}

function readSnapshot(
  current: unknown,
  info: Record<string, unknown> | undefined,
) {
  const { adapter, publish } = openAdapter()
  try {
    publish(statusFrame(current, info))
    return adapter.snapshot()
  } finally {
    adapter.close()
  }
}

async function collect(raw: string) {
  const abort = new AbortController()
  const observations: { printer: { state: string; progress?: number } }[] = []
  const baseline = sockets.length
  const sub = createSdcpCollection({
    binding: {
      printerKey: 'resin',
      host: '127.0.0.1',
      mainboardId: 'fixture01',
      model: 'Saturn 4 Ultra',
    },
    signal: abort.signal,
    endpoints: { pollMs: 5, staleAfterMs: 5000, retryMs: 5000 },
    onObservation: (value) => observations.push(value as never),
    onUnavailable: () => {},
  })
  try {
    for (let i = 0; i < 400 && sockets.length <= baseline; i++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    const socket = sockets.at(-1)!
    socket.readyState = FakeWebSocket.OPEN
    socket.emit('open')
    socket.emit('message', Buffer.from(raw))
    for (let i = 0; i < 400 && !observations.length; i++)
      await new Promise((resolve) => setTimeout(resolve, 5))
  } finally {
    abort.abort()
    await sub.done
  }
  return observations
}

beforeEach(() => {
  sockets.length = 0
})

describe('SDCP resin status reference', () => {
  it.each([
    { label: 'transfer [2]', current: [2], expected: 'unknown' },
    { label: 'exposure test [3]', current: [3], expected: 'unknown' },
    { label: 'self-check [4]', current: [4], expected: 'unknown' },
  ])(
    'never publishes idle for $label with a retained complete phase',
    ({ current, expected }) => {
      const snapshot = readSnapshot(current, printInfo(9))
      expect(snapshot?.state).not.toBe('idle')
      expect(snapshot?.state).toBe(expected)
    },
  )

  it.each([
    { label: 'idle [0]/9', current: [0], info: printInfo(9), expected: 'idle' },
    {
      label: 'stopped [0]/8',
      current: [0],
      info: printInfo(8),
      expected: 'idle',
    },
    {
      label: 'exposing [1]/3',
      current: [1],
      info: printInfo(3),
      expected: 'printing',
    },
    {
      label: 'pausing [1]/5',
      current: [1],
      info: printInfo(5),
      expected: 'printing',
    },
    {
      label: 'paused [1]/6',
      current: [1],
      info: printInfo(6),
      expected: 'paused',
    },
    {
      label: 'stopping [1]/7',
      current: [1],
      info: printInfo(7),
      expected: 'printing',
    },
    {
      label: 'retained complete phase during a task [1]/9',
      current: [1],
      info: printInfo(9),
      expected: 'printing',
    },
    {
      label: 'retained paused phase without a task [2]/6',
      current: [2],
      info: printInfo(6),
      expected: 'unknown',
    },
  ])('keeps $label', ({ current, info, expected }) => {
    expect(readSnapshot(current, info)?.state).toBe(expected)
  })

  it.each([1, 2, 3, 4, 5])('publishes error for ErrorNumber %i', (code) => {
    expect(readSnapshot([0], printInfo(9, { ErrorNumber: code }))?.state).toBe(
      'error',
    )
  })

  it('keeps a reported fault ahead of a non-job activity', () => {
    expect(readSnapshot([2], printInfo(9, { ErrorNumber: 1 }))?.state).toBe(
      'error',
    )
  })

  it('preserves layers and derived progress for a non-job activity', () => {
    expect(readSnapshot([2], printInfo(9))).toMatchObject({
      state: 'unknown',
      currentLayer: 25,
      totalLayer: 100,
      progress: 0.25,
    })
  })

  it('omits progress instead of reporting zero for invalid layers', () => {
    const snapshot = readSnapshot([2], printInfo(9, { CurrentLayer: 101 }))
    expect(snapshot?.state).toBe('unknown')
    expect(snapshot?.progress).toBeUndefined()
    expect(snapshot?.currentLayer).toBeUndefined()
  })

  it('observes nothing when ErrorNumber is absent', () => {
    expect(
      readSnapshot([2], { Status: 9, CurrentLayer: 25, TotalLayer: 100 }),
    ).toBeUndefined()
  })

  it('observes nothing for an unrecognized CurrentStatus', () => {
    expect(readSnapshot([99], printInfo(9))).toBeUndefined()
  })

  it('keeps the previous busy observation when a later frame is invalid', () => {
    const { adapter, publish, advance } = openAdapter(100)
    try {
      publish(statusFrame([2], printInfo(9)))
      expect(adapter.snapshot()?.state).toBe('unknown')
      publish('not json')
      expect(adapter.snapshot()?.state).toBe('unknown')
      advance(100)
      expect(adapter.snapshot()).toBeUndefined()
    } finally {
      adapter.close()
    }
  })

  it('advertises no start, dispatch or control for a non-job activity', () => {
    const { adapter, publish } = openAdapter()
    try {
      publish(statusFrame([2], printInfo(9)))
      expect(adapter.capabilities).toEqual({
        status: true,
        dispatch: false,
        control: false,
      })
      expect(adapter.command('start')).toEqual({
        ok: false,
        reason: 'unsupported',
      })
      for (const socket of sockets)
        for (const raw of socket.sent) expect(JSON.parse(raw).Data.Cmd).toBe(0)
    } finally {
      adapter.close()
    }
  })
})

describe('SDCP resin status reference in the collection', () => {
  it.each([
    { label: 'transfer [2]', current: [2] },
    { label: 'exposure test [3]', current: [3] },
    { label: 'self-check [4]', current: [4] },
  ])('never observes idle for $label', async ({ current }) => {
    const observations = await collect(statusFrame(current, printInfo(9)))
    expect(observations).toHaveLength(1)
    expect(observations[0]!.printer.state).not.toBe('idle')
    expect(observations[0]!.printer.state).toBe('unknown')
  })

  it('still observes idle, printing and progress', async () => {
    expect(
      (await collect(statusFrame([0], printInfo(9))))[0]!.printer,
    ).toMatchObject({ state: 'idle' })
    expect(
      (await collect(statusFrame([1], printInfo(3))))[0]!.printer,
    ).toMatchObject({ state: 'printing', progress: 0.25 })
  })
})
