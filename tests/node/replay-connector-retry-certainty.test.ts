import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sendLibraryReplay } from '../../apps/farm/app/utils/replay-live.ts'
import { openFarmPauseControl } from '../../apps/farm/app/utils/webrtc/farm-pause-control.ts'
import {
  closeCommandJournal,
  openCommandJournal,
  readCommandOutcome,
} from '../../packages/connector/src/control/command-journal.ts'
import { createPauseCommandRelay } from '../../packages/connector/src/control/pause-command-relay.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import type { PreparedPauseDriver } from '../../packages/connector/src/control/pause-dispatcher.ts'
import { createPrinterBindingRegistry } from '../../packages/connector/src/control/printer-binding.ts'
import type {
  PauseCommandOutcome,
  PauseResultMessage,
} from '../../packages/connector/src/webrtc/pause-control-session.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import { decodeCommandV2 } from '../../packages/farm-protocol/src/command-v2.ts'
import {
  controlBindingHash,
  encodeControlProof,
  signControlSessionProof,
} from '../../packages/farm-protocol/src/control-session-binding.ts'
import { signPauseCapability } from '../../packages/farm-protocol/src/pause-capability.ts'

// Replay send, browser session, command client, Connector relay, dispatcher and
// a temporary command journal are the real ones. Signalling and issuer are local
// doubles and the printer driver is a counter: nothing reaches a network or a
// printer.

const args = { sha256: 'a'.repeat(64) }
const digest = () => randomBytes(32).toString('base64url')
const filename = 'replay.gcode'

function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

async function until(condition: () => boolean) {
  // Bounded by turns, not time: some tests mock `setTimeout`.
  for (let turn = 0; turn < 100_000; turn++) {
    if (condition()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('Timed out waiting for state')
}

type Printer = {
  /** Refuses with a typed pre-write error. */
  refuse?: boolean
  /** The printer starts another job between preparation and the write. */
  busyAtWrite?: boolean
  /** Holds the attempt before the write guard. */
  holdBeforeWrite?: ReturnType<typeof gate>
  /** Holds the attempt after the write. */
  holdAfterWrite?: ReturnType<typeof gate>
  failAfterWrite?: boolean
}

async function fixture(t: test.TestContext, printer: Printer = {}) {
  const cleanup: Array<() => unknown> = []
  t.after(async () => {
    for (const dispose of cleanup.reverse()) await dispose()
  })
  const keys = (algorithm: 'Ed25519') =>
    crypto.subtle.generateKey(algorithm, false, ['sign', 'verify'])
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const issuer = await keys('Ed25519')
  const connector = await keys('Ed25519')
  const jwk = await crypto.subtle.exportKey('jwk', browser.publicKey)
  const { publicKey, thumbprint } = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const spki = Buffer.from(
    await crypto.subtle.exportKey('spki', connector.publicKey),
  )
  const farmId = randomUUID()
  const agentId = randomUUID()
  const keyId = randomUUID()
  const assignmentId = randomUUID()
  const printerKey = 'replay-printer'
  const origin = 'https://farm.example'

  const directory = mkdtempSync(join(tmpdir(), 'replay-connector-certainty-'))
  cleanup.push(() => {
    rmSync(directory, { recursive: true, force: true })
    assert.equal(existsSync(directory), false)
  })
  const journal = openCommandJournal({ directory, clock: Date.now })
  cleanup.push(() => closeCommandJournal(journal))

  const printerBinding = createPrinterBindingRegistry({
    allowedOrigins: [origin],
  }).provision({
    assignment_id: assignmentId,
    farm_id: farmId,
    agent_id: agentId,
    printer_key: printerKey,
    moonraker_origin: origin,
  })
  const counts = { connects: 0, attempts: 0, writes: 0 }
  const commandIds: string[] = []
  const results: PauseResultMessage[] = []
  function observation(
    printState: 'idle' | 'printing',
    sequence: number,
    effect = false,
  ) {
    const now = performance.now()
    return {
      assignmentId,
      printerKey,
      connectionGeneration: 1,
      sequence,
      ready: true,
      printState,
      readyObservedMono: now,
      printStateObservedMono: now,
      receivedMono: now,
      ...(effect
        ? {
            effect: { kind: 'file' as const, filename, observedMono: now },
          }
        : {}),
    }
  }
  const driver: PreparedPauseDriver = {
    controls: () => ['start_library_print'],
    async prepare({ binding }) {
      relay.observe(binding, observation('idle', 1))
      return { connectionGeneration: 1 }
    },
    closeAttempt: async () => {},
    async execute(_action, _input, { binding, beforeSend }) {
      counts.attempts++
      if (printer.refuse)
        throw new DriverRefusalError('state', 'Refused before the write', {
          userMessage: 'A impressora não aceita o arquivo agora.',
        })
      if (printer.busyAtWrite)
        relay.observe(binding, observation('printing', 2))
      await printer.holdBeforeWrite?.opened
      if (!beforeSend()) return { acknowledged: false }
      counts.writes++
      if (printer.failAfterWrite) throw new Error('Connection lost')
      await printer.holdAfterWrite?.opened
      return { acknowledged: true }
    },
    pauseOnce: async () => {
      throw new Error('Unused')
    },
    waitForPaused: async () => observation('printing', 3, true),
  }
  const relay = createPauseCommandRelay({
    authority: {
      freshness: { freshAt: () => true },
      issuers: [
        { issuer: 'farm:issuer', kid: 'issuer-1', publicKey: issuer.publicKey },
      ],
    },
    clock: { wallNow: Date.now, monotonicNow: () => performance.now() },
    journal,
    driver,
    bindingFor: (id) => (id === assignmentId ? printerBinding : undefined),
  })
  cleanup.push(async () => {
    relay.close()
    printer.holdBeforeWrite?.open()
    printer.holdAfterWrite?.open()
    await relay.settled
  })

  const transports: Array<{ disconnect(): void }> = []
  /**
   * One new browser session over a new Connector peer. Resolving on `ready` and
   * rejecting on `failed` or `settled` follows `connectFiles`.
   */
  async function connect(
    onState: Parameters<Parameters<typeof sendLibraryReplay>[0]>[0],
    options: { dropBeforeReady?: boolean } = {},
  ) {
    counts.connects++
    const transportId = randomUUID()
    const now = Date.now()
    const binding = {
      v: 1 as const,
      purpose: 'pause-rtc' as const,
      transport_id: transportId,
      farm_id: farmId,
      agent_id: agentId,
      account_id: 'legacy_account',
      key_id: keyId,
      assignment_id: assignmentId,
      browser_public_key: publicKey,
      browser_thumbprint: thumbprint,
      connector_public_key_spki: spki.toString('base64url'),
      connector_fingerprint:
        'SHA256:' + createHash('sha256').update(spki).digest('base64url'),
      credential_jti: randomUUID(),
      origin,
      audience: 'open3dfarmmanager:pause',
      browser_nonce: digest(),
      connector_nonce: digest(),
      issued_at: now,
      expires_at: now + 30000,
      offer_sha256: digest(),
      answer_sha256: digest(),
      browser_dtls: Array(32).fill('AA').join(':'),
      connector_dtls: Array(32).fill('BB').join(':'),
    }
    const proof = async (role: 'browser' | 'connector', key: CryptoKey) =>
      encodeControlProof({
        v: 1,
        role,
        binding,
        signature: await signControlSessionProof(binding, role, key),
      })
    const browserProofWire = await proof('browser', browser.privateKey)
    const connectorProofWire = await proof('connector', connector.privateKey)
    const bindingHash = await controlBindingHash(binding)
    const envelope = { v: 1 as const, transport_id: transportId, seq: 1 }
    let nonce = ''
    let control!: ReturnType<typeof openFarmPauseControl>
    await new Promise<void>((resolve, reject) => {
      control = openFarmPauseControl({
        accountId: binding.account_id,
        farmId,
        keyId,
        agentId,
        assignmentId,
        resolveKey: async () => ({
          publicKey,
          privateKey: browser.privateKey,
          origin,
          audience: binding.audience,
        }),
        onState: (state) => {
          onState(state)
          if (state.kind === 'ready') resolve()
          if (state.kind === 'failed' || state.kind === 'settled')
            reject(new Error('File session closed'))
        },
        issuer: {
          async challenge({ admissionNonce }) {
            const issuedAt = Date.now()
            return {
              v: 1,
              purpose: 'pause-admission',
              challenge_id: randomUUID(),
              farm_id: farmId,
              agent_id: agentId,
              key_id: keyId,
              assignment_id: assignmentId,
              transport_id: transportId,
              account_id: binding.account_id,
              browser_thumbprint: thumbprint,
              origin,
              audience: binding.audience,
              control_binding_sha256: bindingHash,
              admission_nonce: admissionNonce,
              issued_at: issuedAt,
              expires_at: issuedAt + 8000,
            }
          },
          async capability() {
            const issuedAt = Date.now()
            return signPauseCapability(
              {
                v: 1,
                purpose: 'pause-authority',
                capability_id: randomUUID(),
                kid: 'issuer-1',
                issuer: 'farm:issuer',
                audience: binding.audience,
                origin,
                issued_at: issuedAt,
                expires_at: binding.expires_at,
                account_id: binding.account_id,
                role: 'operator',
                farm_id: farmId,
                agent_id: agentId,
                key_id: keyId,
                assignment_id: assignmentId,
                transport_id: transportId,
                browser_public_key: publicKey,
                browser_thumbprint: thumbprint,
                connector_fingerprint: binding.connector_fingerprint,
                credential_jti: binding.credential_jti,
                printer_key: printerKey,
                control_binding_sha256: bindingHash,
                admission_nonce: nonce,
                actions: ['start_library_print'],
              },
              issuer.privateKey,
            )
          },
        },
        // A U1 session waits past the Connector's 5 s deadline, so that answer
        // arrives first. With no answer the 8 s admission timer ends the wait.
        driverFamily: 'u1',
        createSignalling: (_scope, signalling) => {
          transports.push({
            disconnect() {
              relay.closePeer(transportId)
              signalling.onTerminal?.('socket-closed')
            },
          })
          return {
            async start() {
              if (options.dropBeforeReady) {
                signalling.onTerminal?.('socket-closed')
                return
              }
              signalling.onProofsReady?.({
                binding,
                deadlineMonoMs: performance.now() + 30000,
                browserProofWire,
                connectorProofWire,
              })
              assert.equal(
                relay.openPeer({
                  binding,
                  browserProofWire,
                  connectorProofWire,
                  sendPhase: (message) => {
                    assert.equal(message.t, 'control.admission-nonce')
                    if (message.t !== 'control.admission-nonce') return false
                    nonce = message.admission_nonce
                    signalling.onPhase?.({ ...envelope, ...message })
                    return true
                  },
                  sendResult: (message) => {
                    results.push(message)
                    signalling.onData?.({ ...envelope, ...message })
                    return true
                  },
                }),
                true,
              )
            },
            close: () => {},
            dispose: async () => {},
            sendPhase(message) {
              if (message.t === 'control.capability')
                void relay.admitPeer({
                  transportId,
                  capabilityWire: message.wire,
                })
              if (message.t === 'control.admission-proof')
                void relay.admitPeer({
                  transportId,
                  admissionProofWire: message.wire,
                })
              return true
            },
            sendCommand({ wire }) {
              commandIds.push(decodeCommandV2(wire).cmd_id)
              void relay.commandPeer({ transportId, wire })
              return true
            },
          }
        },
      })
      cleanup.push(() => control.dispose())
    })
    return control
  }
  const journalled = () =>
    commandIds.map((id) => readCommandOutcome(journal, id)?.status)
  return {
    connect,
    counts,
    commandIds,
    results,
    journalled,
    disconnect: () => transports.at(-1)!.disconnect(),
  }
}

function assertSingleResult(
  f: Awaited<ReturnType<typeof fixture>>,
  expected: {
    outcome: PauseCommandOutcome
    code?: string
    message?: string
  },
) {
  assert.deepEqual(f.results, [
    { t: 'control.result', command_id: f.commandIds[0], ...expected },
  ])
}

test('a pre-write refusal is framed with its reason and is not retried', async (t) => {
  const f = await fixture(t, { refuse: true })
  const expected = {
    outcome: 'not-sent' as const,
    code: 'state' as const,
    message: 'A impressora não aceita o arquivo agora.',
  }
  assert.deepEqual(await sendLibraryReplay(f.connect, args), expected)
  assertSingleResult(f, expected)
  assert.deepEqual(f.counts, { connects: 1, attempts: 1, writes: 0 })
  await until(() => f.journalled()[0] === 'not-sent')
})

test('a refusal by the write guard is coded not-sent and is not retried', async (t) => {
  const f = await fixture(t, { busyAtWrite: true })
  const expected = {
    outcome: 'not-sent' as const,
    code: 'guard-denied' as const,
  }
  assert.deepEqual(await sendLibraryReplay(f.connect, args), expected)
  assertSingleResult(f, expected)
  assert.deepEqual(f.counts, { connects: 1, attempts: 1, writes: 0 })
  await until(() => f.journalled()[0] === 'not-sent')
})

test('a failure after the write is framed unknown and written once', async (t) => {
  const f = await fixture(t, { failAfterWrite: true })
  assert.deepEqual(await sendLibraryReplay(f.connect, args), {
    outcome: 'outcome-unknown',
  })
  assertSingleResult(f, { outcome: 'outcome-unknown' })
  assert.deepEqual(f.counts, { connects: 1, attempts: 1, writes: 1 })
  await until(() => f.journalled()[0] === 'outcome-unknown')
})

test('the Connector deadline after the write is unknown and written once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hold = gate()
  const f = await fixture(t, { holdAfterWrite: hold })
  const result = sendLibraryReplay(f.connect, args)
  await until(() => f.counts.writes === 1)
  t.mock.timers.tick(5000)
  await until(() => f.results.length === 1)
  t.mock.timers.tick(60_000)
  assert.deepEqual(await result, { outcome: 'outcome-unknown' })
  assertSingleResult(f, { outcome: 'outcome-unknown' })
  hold.open()
  await until(() => f.journalled()[0] === 'outcome-unknown')
  assert.deepEqual(f.counts, { connects: 1, attempts: 1, writes: 1 })
})

for (const race of [
  { name: 'after the write', writes: 1, journal: 'outcome-unknown' },
  // Nothing was written, but the browser cannot know it.
  { name: 'just before the write guard', writes: 0, journal: 'not-sent' },
] as const) {
  test(`a disconnect ${race.name} leaves the browser unknown with no second command`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const hold = gate()
    const f = await fixture(
      t,
      race.writes ? { holdAfterWrite: hold } : { holdBeforeWrite: hold },
    )
    const result = sendLibraryReplay(f.connect, args)
    await until(
      () => f.counts.attempts === 1 && f.counts.writes === race.writes,
    )
    f.disconnect()
    hold.open()
    await until(() => f.journalled()[0] === race.journal)
    // Past every browser deadline and both replay retry delays.
    t.mock.timers.tick(60_000)
    for (let turn = 0; turn < 50; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.tick(60_000)
    assert.deepEqual(await result, { outcome: 'outcome-unknown' })
    assert.deepEqual(f.results, [])
    assert.equal(f.commandIds.length, 1)
    assert.deepEqual(f.counts, {
      connects: 1,
      attempts: 1,
      writes: race.writes,
    })
  })
}

// Control: the same harness does retry when no command was ever issued, so the
// single connection counted above is not an artifact of it.
test('a session lost before ready is retried and only the second one writes', async (t) => {
  const f = await fixture(t)
  let first = true
  const result = await sendLibraryReplay((onState) => {
    const dropBeforeReady = first
    first = false
    return f.connect(onState, { dropBeforeReady })
  }, args)
  assert.deepEqual(result, { outcome: 'applied' })
  assert.deepEqual(f.counts, { connects: 2, attempts: 1, writes: 1 })
  assert.equal(f.commandIds.length, 1)
  await until(() => f.journalled()[0] === 'applied')
})
