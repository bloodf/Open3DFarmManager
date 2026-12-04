import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { provisionHalotPrinter } from '../../packages/connector/src/control/printer-binding.ts'
import type { HalotModel } from '../../packages/connector/src/halot/models.ts'
import { openFixedHalotControl } from '../../packages/connector/src/halot/control-driver.ts'
import {
  HALOT_SIMULATOR_PASSWORD,
  startHalotSimulator,
} from '../../packages/sim-tools/src/halot-simulator.ts'

async function fixture(
  t: TestContext,
  simulated = true,
  model: HalotModel = 'HALOT-MAGE PRO',
  pauseWord: 'PRINT_PAUSE' | 'PRINT_STOP' = 'PRINT_PAUSE',
) {
  const sim = await startHalotSimulator({ pauseWord })
  t.after(sim.close)
  sim.beginPrint('bracket.cxdlpv4')
  const directory = await mkdtemp(join(tmpdir(), 'halot-967-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const origin = `ws://127.0.0.1:${sim.port}`
  const passwordFile = join(directory, 'password.json')
  await writeFile(
    passwordFile,
    JSON.stringify({ origin, password: HALOT_SIMULATOR_PASSWORD }),
    { mode: 0o600 },
  )
  const binding = provisionHalotPrinter(
    {
      assignment_id: randomUUID(),
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: 'halot',
    },
    {
      family: 'halot',
      printerKey: 'halot',
      origin,
      passwordFile,
      simulated,
      expect: { model },
    },
  )
  const signal = new AbortController().signal
  const control = openFixedHalotControl({
    binding,
    connectionGeneration: 1,
    clock: { monotonicNow: () => performance.now() },
    publish: () => {},
    signal,
    pollMs: 5,
    confirmTimeoutMs: 20,
    halotQualifiedWrites: [
      { model, operation: 'pause' },
      { model, operation: 'resume', resumeFrom: ['PRINT_PAUSE', 'PRINT_STOP'] },
    ],
  })
  t.after(control.close)
  const request = { binding, signal, beforeSend: () => true }
  return { sim, control, request }
}

for (const filename of ['', 'unknown', 'job.ctb']) {
  test(`rejects ambiguous prepared job ${JSON.stringify(filename)}`, async (t) => {
    const { sim, control, request } = await fixture(t)
    sim.machine.filename = filename
    await control.prepare()
    await assert.rejects(
      control.driver.execute!('pause', {}, request),
      /does not apply/,
    )
    assert.deepEqual(sim.writes(), [])
  })
}

test('refuses hardware identity even with a synthetic qualification', async (t) => {
  const { sim, control, request } = await fixture(t, false)
  await control.prepare()
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /identity cannot be verified/,
  )
  assert.deepEqual(sim.writes(), [])
})

test('refuses a changed job before sending', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  sim.machine.filename = 'other.cxdlpv4'
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /does not apply/,
  )
  assert.deepEqual(sim.writes(), [])
})

test('an uncertain attempt cannot send twice', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  sim.setFault('ignore')
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /uncertain/,
  )
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /unavailable/,
  )
  assert.deepEqual(sim.writes(), ['PRINT_PAUSE'])
})

test('a different job cannot confirm a pause', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  request.beforeSend = () => {
    sim.machine.filename = 'other.cxdlpv4'
    return true
  }
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /uncertain/,
  )
  assert.deepEqual(sim.writes(), ['PRINT_PAUSE'])
})

test('a closed connection withdraws control and never reconnects to retry', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  sim.setFault('timeout')
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /unavailable/,
  )
  sim.setFault('ignore')
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /unavailable/,
  )
  assert.deepEqual(sim.writes(), [])
})

test('closing an attempt has no binding-wide hold after journal release', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  sim.setFault('ignore')
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /uncertain/,
  )
  await control.close()
  // A fresh local attempt is possible; the dispatcher owns authorization and
  // durable hold release, so this layer must not keep a second binding hold.
  const next = openFixedHalotControl({
    binding: request.binding,
    connectionGeneration: 2,
    clock: { monotonicNow: () => performance.now() },
    publish: () => {},
    signal: request.signal,
    halotQualifiedWrites: [{ model: 'HALOT-MAGE PRO', operation: 'pause' }],
    pollMs: 5,
    confirmTimeoutMs: 20,
  })
  t.after(next.close)
  await next.prepare()
  let guarded = false
  await assert.rejects(
    next.driver.execute!(
      'pause',
      {},
      {
        ...request,
        beforeSend: () => {
          guarded = true
          return false
        },
      },
    ),
  )
  assert.equal(guarded, true)
  assert.deepEqual(sim.writes(), ['PRINT_PAUSE'])
})

for (const model of ['HALOT-MAGE PRO', 'HALOT-MAGE S'] as const) {
  test(`${model} PRINT_STOP confirms pause only with documented model meaning`, async (t) => {
    const { sim, control, request } = await fixture(
      t,
      true,
      model,
      'PRINT_STOP',
    )
    await control.prepare()
    const result = control.driver.execute!('pause', {}, request)
    if (model === 'HALOT-MAGE PRO')
      assert.deepEqual(await result, { acknowledged: true })
    else await assert.rejects(result, /uncertain/)
    assert.deepEqual(sim.writes(), ['PRINT_PAUSE'])
  })
}

test('a stopped word on an undocumented model never authorizes the resume toggle', async (t) => {
  const { sim, control, request } = await fixture(t, true, 'HALOT-MAGE S')
  sim.machine.printStatus = 'PRINT_STOP'
  await control.prepare()
  await assert.rejects(
    control.driver.execute!('resume', {}, request),
    /does not apply/,
  )
  assert.deepEqual(sim.writes(), [])
})

test('a disconnect after transmission remains uncertain and cannot retry', async (t) => {
  const { sim, control, request } = await fixture(t)
  await control.prepare()
  sim.setFault('drop-after-command')
  await assert.rejects(control.driver.execute!('pause', {}, request))
  await assert.rejects(
    control.driver.execute!('pause', {}, request),
    /unavailable/,
  )
  assert.deepEqual(sim.writes(), ['PRINT_PAUSE'])
})
