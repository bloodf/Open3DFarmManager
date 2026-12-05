import test from 'node:test'
import assert from 'node:assert/strict'
import { createCrealityCollection } from '../../packages/connector/src/runtime/creality-collection.ts'
import { createCrealitySimulator } from '../../packages/sim-tools/src/creality-simulator.ts'

// Collection-level fidelity against docs/compatibility/status-reference-creality.md.
// Every frame travels through the real decoder and the real collection over a
// loopback simulator; no printer, service or command is involved.

type Observation = Parameters<
  Parameters<typeof createCrealityCollection>[0]['onObservation']
>[0]

async function collect(initialFrame: object) {
  const simulator = await createCrealitySimulator(initialFrame)
  const controller = new AbortController()
  let notify: ((value: Observation) => void) | undefined
  let pending = new Promise<Observation>((resolve) => {
    notify = resolve
  })
  const collection = createCrealityCollection({
    binding: {
      printerKey: 'creality',
      host: '127.0.0.1',
      port: simulator.port,
    },
    signal: controller.signal,
    onObservation(value) {
      notify?.(value)
    },
    onUnavailable() {},
  })
  return {
    emit(frame: object) {
      simulator.emitFrame(frame)
    },
    async next() {
      const value = await pending
      pending = new Promise<Observation>((resolve) => {
        notify = resolve
      })
      return value
    },
    async close() {
      controller.abort()
      await collection.done
      await simulator.close()
    },
  }
}

test(
  'the joint reference frame keeps every reported field it can carry',
  { timeout: 10000 },
  async () => {
    const session = await collect({
      state: 1,
      printProgress: 50,
      nozzleTemp: 201,
      bedTemp: 59,
      nozzleTemp2: 210,
      bedTemp2: 60,
      layer: 12,
      TotalLayer: 100,
      printJobTime: 120,
      printLeftTime: 240,
    })
    try {
      const { printer } = await session.next()
      assert.deepEqual(printer, {
        printerKey: 'creality',
        state: 'printing',
        progress: 0.5,
        toolTemperatureCelsius: 201,
        bedTemperatureCelsius: 59,
        toolTargetsCelsius: [{ tool: 0, target: 210 }],
        currentLayer: 12,
        totalLayer: 100,
        printDuration: 120,
        estimatedRemainingSeconds: 240,
        speedModes: ['silent', 'standard', 'sport'],
        observedAt: printer.observedAt,
      })
      // The shared schema has no bed target: it is not restated as a chamber one.
      assert.equal('chamberTargetCelsius' in printer, false)
    } finally {
      await session.close()
    }
  },
)

test(
  'absent targets and duration stay absent while a reported zero is kept',
  { timeout: 10000 },
  async () => {
    const session = await collect({ state: 1, printProgress: 10 })
    try {
      const absent = await session.next()
      assert.equal('printDuration' in absent.printer, false)
      assert.equal('toolTargetsCelsius' in absent.printer, false)
      session.emit({
        state: 1,
        printProgress: 10,
        nozzleTemp2: 0,
        printJobTime: 0,
      })
      const zeroed = await session.next()
      assert.deepEqual(zeroed.printer.toolTargetsCelsius, [
        { tool: 0, target: 0 },
      ])
      assert.equal(zeroed.printer.printDuration, 0)
    } finally {
      await session.close()
    }
  },
)

for (const [state, outcome] of [
  [2, 'completed'],
  [3, 'failed'],
  [4, 'cancelled'],
] as const) {
  test(
    `stock state ${state} reports the ${outcome} job outcome once`,
    { timeout: 10000 },
    async () => {
      const session = await collect({
        state: 1,
        printProgress: 40,
        print: 'part.gcode',
        printJobTime: 90,
      })
      try {
        const printing = await session.next()
        assert.equal(printing.printer.lastJob, undefined)
        session.emit({ state })
        const ended = await session.next()
        assert.equal(ended.printer.lastJob?.outcome, outcome)
        assert.equal(ended.printer.lastJob?.filename, 'part.gcode')
        assert.equal(ended.printer.lastJob?.printDuration, 90)
        assert.ok(Number.isSafeInteger(ended.printer.lastJob?.endedAt))
        // The same terminal phase repeats on every status push: it ends nothing new.
        session.emit({ state })
        const repeated = await session.next()
        assert.equal(repeated.printer.lastJob, undefined)
      } finally {
        await session.close()
      }
    },
  )
}

test(
  'a device error alone reports no job outcome',
  { timeout: 10000 },
  async () => {
    const session = await collect({
      state: 1,
      printProgress: 40,
      print: 'part.gcode',
    })
    try {
      await session.next()
      session.emit({
        state: 1,
        printProgress: 40,
        err: { errcode: 123, key: 456 },
      })
      const errored = await session.next()
      assert.equal(errored.printer.state, 'error')
      assert.equal(errored.printer.lastJob, undefined)
    } finally {
      await session.close()
    }
  },
)

test(
  'progress at 100% followed only by idle proves no completion',
  { timeout: 10000 },
  async () => {
    const session = await collect({
      state: 1,
      printProgress: 100,
      print: 'part.gcode',
    })
    try {
      const full = await session.next()
      assert.equal(full.printer.progress, 1)
      session.emit({ state: 0 })
      const idle = await session.next()
      assert.equal(idle.printer.state, 'idle')
      assert.equal(idle.printer.lastJob, undefined)
      // The job history survives the unproven end, so an explicit terminal
      // phase still concludes the job it belongs to.
      assert.equal(idle.printer.filename, 'part.gcode')
      session.emit({ state: 2 })
      const concluded = await session.next()
      assert.equal(concluded.printer.lastJob?.outcome, 'completed')
      assert.equal(concluded.printer.lastJob?.filename, 'part.gcode')
    } finally {
      await session.close()
    }
  },
)
