import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { parseQidiBinding } from '../../packages/connector/src/qidi/config.ts'
import {
  createQidiCollection,
  type QidiObservation,
} from '../../packages/connector/src/runtime/qidi-collection.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import { startQidiSimulator } from '../../packages/sim-tools/src/qidi-simulator.ts'
import fixture from '../fixtures/qidi/moonraker.json'
import { qidiVariant } from '../fixtures/qidi/variants.ts'

test('collects, withdraws failed sources, and recovers in new read-only epochs', async () => {
  const info = structuredClone(fixture.info)
  const state = structuredClone(fixture.state)
  const simulator = await startQidiSimulator({
    ...fixture,
    info,
    state,
    snapshot: new Uint8Array(),
  })
  const directory = await mkdtemp(join(tmpdir(), 'qidi-collection-'))
  const controller = new AbortController()
  let done: Promise<void> | undefined
  try {
    const { origin } = simulator
    const credentialFile = join(directory, 'qidi-fixture-credential.json')
    const writeCredential = (secret: string) =>
      writeFile(credentialFile, JSON.stringify({ origin, secret }), {
        mode: 0o600,
      })
    await writeCredential('fixture-key')
    const binding = {
      family: 'qidi',
      printerKey: 'sim-qidi',
      origin,
      simulated: true,
      expect: {
        model: 'Q1 Pro',
        firmware: '4.4.24',
        moonrakerVersion: 'v0.8.0',
      },
      auth: { kind: 'api-key', credentialFile },
    }
    const observations: QidiObservation[] = []
    const withdrawn: number[] = []
    const wait = (assertion: () => void) =>
      vi.waitFor(assertion, { timeout: 5500 })
    done = createQidiCollection({
      binding,
      allowedOrigins: [origin],
      signal: controller.signal,
      timeoutMs: 500,
      onObservation: (value) => observations.push(value),
      onUnavailable: (epoch) => withdrawn.push(epoch),
    }).done
    await wait(() =>
      expect(observations.at(-1)).toMatchObject({
        epoch: 1,
        printer: {
          state: 'printing',
          progress: 0.25,
          statusReason: 'qidi-simulated',
          identity: { vendor: 'Qidi' },
        },
      }),
    )

    expect(observations[0]?.printer.identity).toEqual({ vendor: 'Qidi' })
    info.result.moonraker_version = 'wrong-version'
    await wait(() => expect(withdrawn).toEqual([1]))
    expect(observations).toHaveLength(1)

    info.result.moonraker_version = 'v0.8.0'
    await writeCredential('wrong-key')
    await wait(() => expect(simulator.requests).toHaveLength(4))
    expect(withdrawn).toEqual([1])
    expect(observations).toHaveLength(1)

    await writeCredential('fixture-key')
    state.result.status.print_stats.state = 'paused'
    await wait(() =>
      expect(observations.at(-1)).toMatchObject({
        epoch: 2,
        printer: { state: 'paused' },
      }),
    )

    simulator.setFault('timeout')
    await wait(() => expect(withdrawn).toEqual([1, 2]))
    simulator.setFault(undefined)
    state.result.status.print_stats.state = 'complete'
    await wait(() =>
      expect(observations.at(-1)).toMatchObject({
        epoch: 3,
        printer: { state: 'idle' },
      }),
    )
    expect(simulator.uploads).toEqual([])
    expect(
      simulator.requests.filter(
        (request) =>
          request.startsWith('POST ') ||
          request.includes('/printer/gcode/script'),
      ),
    ).toEqual([])
    expect(
      simulator.requests.every(
        (request) =>
          request === 'GET /server/info' ||
          request === `GET ${qidiVariant('Q1 Pro').query}`,
      ),
    ).toBe(true)
  } finally {
    controller.abort()
    await done
    await simulator.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 20_000)

test('projects the qualified print error message and keeps it absent otherwise', async () => {
  const info = structuredClone(fixture.info)
  const state = structuredClone(fixture.state)
  const printStats: { state: string; message?: unknown } = {
    ...state.result.status.print_stats,
  }
  const messageState = {
    ...state,
    result: {
      ...state.result,
      status: { ...state.result.status, print_stats: printStats },
    },
  }
  // The literal case from the committed evidence: an error state, the
  // printer's own text and SD progress 0.25.
  printStats.state = 'error'
  const simulator = await startQidiSimulator({
    ...fixture,
    info,
    state: messageState,
    snapshot: new Uint8Array(),
  })
  const directory = await mkdtemp(join(tmpdir(), 'qidi-message-'))
  const controller = new AbortController()
  let done: Promise<void> | undefined
  try {
    const { origin } = simulator
    const credentialFile = join(directory, 'qidi-fixture-credential.json')
    await writeFile(
      credentialFile,
      JSON.stringify({ origin, secret: 'fixture-key' }),
      { mode: 0o600 },
    )
    const binding = {
      family: 'qidi',
      printerKey: 'sim-qidi',
      origin,
      simulated: false,
      expect: {
        model: 'Q1 Pro',
        firmware: '4.4.24',
        moonrakerVersion: 'v0.8.0',
      },
      auth: { kind: 'api-key', credentialFile },
    }
    // One message per poll: the literal error first, then every input that
    // must leave the field absent, then the lengths the protocol accepts.
    const cases: readonly { message: unknown; statusMessage?: string }[] = [
      { message: 'literal error', statusMessage: 'literal error' },
      { message: undefined },
      { message: null },
      { message: { detail: 'must not serialize' } },
      { message: 'x'.repeat(257) },
      { message: 'x'.repeat(256), statusMessage: 'x'.repeat(256) },
      { message: 'x'.repeat(129), statusMessage: 'x'.repeat(129) },
    ]
    const setMessage = (value: unknown) => {
      if (value === undefined) {
        delete printStats.message
      } else {
        printStats.message = value
      }
    }
    const observations: QidiObservation[] = []
    const withdrawn: number[] = []
    const firstCase = cases[0]
    if (firstCase === undefined) throw new Error('Missing first message case')
    setMessage(firstCase.message)
    done = createQidiCollection({
      binding,
      allowedOrigins: [origin],
      signal: controller.signal,
      timeoutMs: 500,
      onObservation: (value) => {
        observations.push(value)
        // The next poll reads the next message. Setting it here keeps every
        // poll bound to its own message.
        setMessage(cases[observations.length]?.message)
      },
      onUnavailable: (epoch) => withdrawn.push(epoch),
    }).done
    await vi.waitFor(
      () => expect(observations.length).toBeGreaterThanOrEqual(cases.length),
      { timeout: 20_000 },
    )
    // An unusable message never withdraws the source.
    expect(withdrawn).toEqual([])
    for (const [index, testCase] of cases.entries()) {
      const observation = observations[index]
      if (observation === undefined) throw new Error('Missing observation')
      const printer = observation.printer
      expect(printer).toMatchObject({
        printerKey: 'sim-qidi',
        state: 'error',
        progress: 0.25,
        identity: { vendor: 'Qidi' },
        statusReason: 'qidi-unqualified',
      })
      // The message rides the state observation, so it claims no freshness
      // stamp of its own and never invalidates the observation.
      expect(observation.fieldObservedAtMonoMs.qidi).not.toHaveProperty(
        'statusMessage',
      )
      // The snapshot provider parses the printer with this schema before it
      // publishes the message, so the collector must not widen it.
      const parsed = PrinterState.safeParse(printer)
      expect(parsed.success).toBe(true)
      if (!parsed.success) throw new Error('Invalid printer observation')
      const published = parsed.data.statusMessage
      if (testCase.statusMessage === undefined) {
        expect(printer).not.toHaveProperty('statusMessage')
        expect(published).toBeUndefined()
      } else {
        expect(printer.statusMessage).toBe(testCase.statusMessage)
        expect(published).toBe(testCase.statusMessage)
      }
    }
    // The next snapshot without a message does not revive the historical one.
    expect(observations[0]?.printer.statusMessage).toBe('literal error')
    expect(observations[1]?.printer).not.toHaveProperty('statusMessage')
  } finally {
    controller.abort()
    await done
    await simulator.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

test('requires an explicitly allowed canonical local IP origin', () => {
  const origin = 'http://127.0.0.1:7125'
  const binding = {
    family: 'qidi',
    printerKey: 'qidi',
    origin,
    simulated: false,
    expect: { model: 'Q2', firmware: '1.1.1', moonrakerVersion: 'v0.8.0' },
    auth: { kind: 'trusted-lan' },
  }
  expect(parseQidiBinding(binding, [origin]).origin).toBe(origin)
  expect(
    parseQidiBinding({ ...binding, expect: { moonrakerVersion: 'v0.8.0' } }, [
      origin,
    ]).expect,
  ).toEqual({ moonrakerVersion: 'v0.8.0' })
  expect(() => parseQidiBinding(binding, [])).toThrow('not allowlisted')
  for (const target of [
    'http://8.8.8.8',
    'http://qidi.local',
    origin + '/',
    'http://user@127.0.0.1:7125',
  ]) {
    expect(() =>
      parseQidiBinding({ ...binding, origin: target }, [target]),
    ).toThrow()
  }
  expect(() =>
    parseQidiBinding(
      { ...binding, expect: { ...binding.expect, model: 'unknown' } },
      [origin],
    ),
  ).toThrow()
})
