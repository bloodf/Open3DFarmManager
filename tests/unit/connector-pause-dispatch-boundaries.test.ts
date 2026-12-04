// Pause dispatch target and uncertainty boundaries with in-process doubles
// only: no SQLite journal, no capability admission, no printer or network.
// The command signature and the local printer binding registry are real.
import { randomBytes, randomUUID } from 'node:crypto'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  createPauseDispatcher,
  type ControlObservation,
  type PreparedPauseDriver,
} from '../../packages/connector/src/control/pause-dispatcher.ts'
import {
  createPrinterBindingRegistry,
  readPrinterBinding,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import {
  encodeCommandV2,
  signCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'

const journal = vi.hoisted(() => ({
  claimed: [] as { cmdId: string; printerKey: string }[],
  finished: [] as { outcome: string; reason: string }[],
}))
vi.mock('../../packages/connector/src/control/command-journal.ts', () => ({
  claimCommand: (
    _handle: unknown,
    input: { command: { cmd_id: string }; printerKey: string },
  ) => {
    const cmdId = input.command.cmd_id
    if (journal.claimed.some((row) => row.cmdId === cmdId))
      return { ok: false, reason: 'replay' }
    journal.claimed.push({ cmdId, printerKey: input.printerKey })
    return { ok: true, receipt: {} }
  },
  markWriteStarted: () => true,
  finishCommand: (
    _handle: unknown,
    _receipt: unknown,
    outcome: string,
    reason: string,
  ) => {
    journal.finished.push({ outcome, reason })
    return true
  },
  finishCommandAt: (
    _handle: unknown,
    _receipt: unknown,
    outcome: string,
    reason: string,
  ) => {
    journal.finished.push({ outcome, reason })
    return true
  },
  clearUncertainHolds: () => false,
  hasReadyReleasableHold: () => false,
  releaseHoldsOnReady: () => {},
}))

const authority = vi.hoisted(() => ({
  capabilities: new Map<unknown, unknown>(),
}))
vi.mock('../../packages/connector/src/auth/pause-capability.ts', () => ({
  createPauseCapabilityVerifier: () => {
    const policy = { commandMs: 5000, freshStateMs: 2000 }
    return {
      policy,
      inspectAt: (handle: unknown) => {
        const capability = authority.capabilities.get(handle)
        return capability
          ? { ok: true, capability, policy }
          : { ok: false, reason: 'expired-or-inactive' }
      },
      inspectLifecycle: (handle: unknown) => authority.capabilities.has(handle),
      beginAdmission: () => {
        throw new Error('not used')
      },
      createPeer: () => {
        throw new Error('not used')
      },
      revoke: (handle: unknown) => authority.capabilities.delete(handle),
      admit: async () => ({ ok: false, reason: 'expired-or-inactive' }),
    }
  },
}))

const NOW = 1000
let keys: CryptoKeyPair
let publicKey: unknown

beforeAll(async () => {
  keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    keys.publicKey,
  )
  publicKey = { kty, crv, x, y }
})
beforeEach(() => {
  journal.claimed.length = 0
  journal.finished.length = 0
  authority.capabilities.clear()
})
const dispatchers: { close(): void }[] = []
afterEach(() => {
  for (const dispatcher of dispatchers.splice(0)) dispatcher.close()
})

function observation(
  binding: PrinterBinding,
  patch: Partial<ControlObservation> = {},
): ControlObservation {
  const mapping = readPrinterBinding(binding)
  if (!mapping) throw new Error('inactive test binding')
  return {
    assignmentId: mapping.assignment_id,
    printerKey: mapping.printer_key,
    connectionGeneration: 1,
    sequence: 1,
    ready: true,
    printState: 'printing',
    readyObservedMono: NOW,
    printStateObservedMono: NOW,
    receivedMono: NOW,
    ...patch,
  }
}

/** Two printers of one farm and connector; the command targets only `a`. */
async function fixture() {
  const farm_id = randomUUID(),
    agent_id = randomUUID()
  const registry = createPrinterBindingRegistry({
    allowedOrigins: ['http://127.0.0.1:7125'],
  })
  function printer(printer_key: string) {
    const assignment_id = randomUUID()
    const binding = registry.provision({
      assignment_id,
      farm_id,
      agent_id,
      printer_key,
      moonraker_origin: 'http://127.0.0.1:7125',
    })
    return { assignment_id, printer_key, binding }
  }
  const a = printer('printer-a'),
    b = printer('printer-b')
  const ids = {
    farm_id,
    agent_id,
    account_id: 'account-test',
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: a.assignment_id,
  }
  const handle = Object.freeze({})
  authority.capabilities.set(handle, {
    ...ids,
    printer_key: a.printer_key,
    role: 'operator',
    actions: ['pause'],
    browser_public_key: publicKey,
    issued_at: NOW,
    expires_at: 30_000,
  })
  const wire = encodeCommandV2(
    await signCommandV2(
      {
        ...ids,
        v: 2,
        purpose: 'printer-pause',
        cmd_id: randomUUID(),
        action: 'pause',
        args: {},
        issued_at: NOW,
        expires_at: 6000,
        nonce: randomBytes(16).toString('base64url'),
      },
      keys.privateKey,
    ),
  )

  let mono = NOW
  const prepared: PrinterBinding[] = []
  /** Every pause the fake driver was asked to send, guard permitting. */
  const sent: PrinterBinding[] = []
  const hooks: {
    prepare?: () => void
    beforeGuard?: () => void
    afterSend?: () => void
    waitForPaused?: (signal: AbortSignal) => Promise<ControlObservation>
  } = {}
  const pausedNow = (binding: PrinterBinding) => {
    mono += 1
    return observation(binding, {
      sequence: 2,
      printState: 'paused',
      readyObservedMono: mono,
      printStateObservedMono: mono,
      receivedMono: mono,
    })
  }
  const driver = {
    prepare: vi.fn<PreparedPauseDriver['prepare']>(async ({ binding }) => {
      prepared.push(binding)
      dispatcher.observe(binding, observation(binding))
      hooks.prepare?.()
      return { connectionGeneration: 1 }
    }),
    closeAttempt: vi.fn<PreparedPauseDriver['closeAttempt']>(async () => {}),
    pauseOnce: vi.fn<PreparedPauseDriver['pauseOnce']>(
      async ({ binding, beforeSend }) => {
        hooks.beforeGuard?.()
        if (beforeSend()) sent.push(binding)
        hooks.afterSend?.()
        return { acknowledged: true }
      },
    ),
    waitForPaused: vi.fn<PreparedPauseDriver['waitForPaused']>(
      async ({ binding, signal }) =>
        hooks.waitForPaused ? hooks.waitForPaused(signal) : pausedNow(binding),
    ),
  }
  const dispatcher = createPauseDispatcher({
    authority: { issuers: [] },
    // The wall and monotonic clocks advance together; no skew is simulated.
    clock: { wallNow: () => mono, monotonicNow: () => mono },
    journal: {} as Parameters<typeof createPauseDispatcher>[0]['journal'],
    driver,
  })
  dispatchers.push(dispatcher)
  dispatcher.observe(a.binding, observation(a.binding))
  dispatcher.observe(b.binding, observation(b.binding))
  return {
    a,
    b,
    handle,
    wire,
    driver,
    dispatcher,
    prepared,
    sent,
    hooks,
    pausedNow,
    retire: () => registry.retire(a.binding),
    request: () => ({ wire, capability: handle, printerBinding: a.binding }),
  }
}

describe('pause dispatch target boundaries', () => {
  it('pauses only the signed target as the control case', async () => {
    const f = await fixture()
    await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
      kind: 'applied',
    })
    expect(f.sent).toEqual([f.a.binding])
    expect(journal.claimed).toEqual([
      expect.objectContaining({ printerKey: 'printer-a' }),
    ])
  })

  it("refuses another printer's binding before the journal or driver", async () => {
    const f = await fixture()
    await expect(
      f.dispatcher.dispatch({ ...f.request(), printerBinding: f.b.binding }),
    ).resolves.toEqual({ kind: 'rejected', reason: 'scope' })
    expect(journal.claimed).toEqual([])
    expect(f.driver.prepare).not.toHaveBeenCalled()
    expect(f.driver.pauseOnce).not.toHaveBeenCalled()
  })

  it('keeps the original target when the caller reuses the request object', async () => {
    const f = await fixture()
    const request = f.request()
    const pending = f.dispatcher.dispatch(request)
    request.printerBinding = f.b.binding
    request.capability = Object.freeze({})
    await expect(pending).resolves.toMatchObject({ kind: 'applied' })
    expect(f.prepared).toEqual([f.a.binding])
    expect(f.sent).toEqual([f.a.binding])
  })

  it('sends nothing when the target is retired during preparation', async () => {
    const f = await fixture()
    f.hooks.prepare = f.retire
    await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
      kind: 'not-sent',
    })
    expect(f.driver.pauseOnce).not.toHaveBeenCalled()
    expect(journal.finished).toEqual([
      expect.objectContaining({ outcome: 'not-sent' }),
    ])
  })

  it('denies the send guard when the target is retired just before it', async () => {
    const f = await fixture()
    f.hooks.beforeGuard = f.retire
    await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
      kind: 'not-sent',
      reason: 'guard-denied',
    })
    expect(f.driver.pauseOnce).toHaveBeenCalledTimes(1)
    expect(f.sent).toEqual([])
  })

  it("does not accept another printer's state as readiness of the target", async () => {
    const f = await fixture()
    f.hooks.prepare = () => {
      expect(f.dispatcher.observe(f.a.binding, observation(f.b.binding))).toBe(
        false,
      )
    }
    await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
      kind: 'not-sent',
      reason: 'state',
    })
    expect(f.driver.pauseOnce).not.toHaveBeenCalled()
  })

  it("does not accept another printer's paused state as proof of the send", async () => {
    const f = await fixture()
    f.hooks.waitForPaused = async () => f.pausedNow(f.b.binding)
    await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
      kind: 'outcome-unknown',
      reason: 'state-unconfirmed',
    })
    expect(f.sent).toEqual([f.a.binding])
    expect(f.driver.pauseOnce).toHaveBeenCalledTimes(1)
  })
})

describe('pause dispatch uncertain outcomes', () => {
  it.each([
    ['after the guarded send', 'afterSend', 1],
    ['without consulting the send guard', 'beforeGuard', 0],
  ] as const)(
    'reports unknown and never resends when the driver throws %s',
    async (_name, hook, writes) => {
      const f = await fixture()
      f.hooks[hook] = () => {
        throw new Error('synthetic transport failure')
      }
      await expect(f.dispatcher.dispatch(f.request())).resolves.toMatchObject({
        kind: 'outcome-unknown',
        reason: 'rpc-unknown',
      })
      // The same signed command is refused, even once the driver recovers.
      delete f.hooks[hook]
      await vi.waitFor(() => expect(journal.finished).toHaveLength(1))
      await expect(f.dispatcher.dispatch(f.request())).resolves.toEqual({
        kind: 'rejected',
        reason: 'replay',
      })
      expect(journal.finished[0]?.outcome).toBe('outcome-unknown')
      expect(f.driver.pauseOnce).toHaveBeenCalledTimes(1)
      expect(f.driver.waitForPaused).not.toHaveBeenCalled()
      expect(f.sent).toHaveLength(writes)
    },
  )

  it('keeps an abort after the send unknown despite a late paused result', async () => {
    const f = await fixture()
    const abort = new AbortController()
    let waiting: AbortSignal | undefined
    let release: (value: ControlObservation) => void = () => {}
    f.hooks.waitForPaused = (signal) => {
      waiting = signal
      return new Promise((resolve) => {
        release = resolve
      })
    }
    const pending = f.dispatcher.dispatch({
      ...f.request(),
      signal: abort.signal,
    })
    await vi.waitFor(() => expect(waiting).toBeDefined())
    abort.abort()
    await expect(pending).resolves.toMatchObject({
      kind: 'outcome-unknown',
      reason: 'aborted',
    })
    expect(waiting?.aborted).toBe(true)
    release(f.pausedNow(f.a.binding))
    await vi.waitFor(() => expect(journal.finished).toHaveLength(1))
    expect(journal.finished).toEqual([
      { outcome: 'outcome-unknown', reason: 'aborted' },
    ])
    expect(f.driver.pauseOnce).toHaveBeenCalledTimes(1)
    expect(f.sent).toEqual([f.a.binding])
  })
})
