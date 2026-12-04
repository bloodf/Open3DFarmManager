// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic, reference-derived reports (nothing here was captured). Action
// list: bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
// src/slic3r/Utils/KobraX.cpp (`JOB_ACTIONS`, `State::on_print`). No socket
// is opened.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKobraXFacts } from '../../packages/connector/src/kobra-x/facts.ts'
import { isKobraXJobAction } from '../../packages/connector/src/kobra-x/job-actions.ts'
import { parseKobraXReport } from '../../packages/connector/src/kobra-x/requests.ts'
import { createKobraXStateEvidence } from '../../packages/connector/src/kobra-x/state-evidence.ts'
import { createKobraXStatus } from '../../packages/connector/src/kobra-x/status.ts'
import {
  createKobraXUsage,
  type KobraXJobUsage,
} from '../../packages/connector/src/kobra-x/usage.ts'

const jobActions = ['start', 'pause', 'resume', 'stop', 'finish', 'query', '']
// `getSliceParam` has its own earlier return; the others reach the filter.
const unknownActions = [
  'getSliceParam',
  'update',
  'report',
  'cancel',
  'monitor',
  'START',
]
const phases = ['printing', 'paused', 'checking', 'finished', 'stoped']

const job = {
  filename: 'part.gcode',
  taskid: 'job-1',
  progress: 40,
  curr_layer: 4,
  print_time: 120,
}
const other = {
  filename: 'other.gcode',
  taskid: 'job-2',
  progress: 90,
  curr_layer: 9,
  print_time: 999,
}

function fixture() {
  const status = createKobraXStatus('synthetic', '127.0.0.1')
  const facts = createKobraXFacts()
  function send(
    action: string,
    state: string,
    data: Record<string, unknown>,
    code = 200,
  ) {
    const message = { type: 'print', action, state, code, data }
    status.report('print', message)
    facts.report(parseKobraXReport('print', message)!)
  }
  function jobView() {
    const printer = status.snapshot()
    const known = facts.get()
    return {
      state: printer.state,
      filename: printer.filename,
      progress: printer.progress,
      currentLayer: printer.currentLayer,
      printDuration: printer.printDuration,
      statusMessage: printer.statusMessage,
      lastJob: printer.lastJob,
      jobActive: known.jobActive,
      jobPhase: known.jobPhase,
      taskId: known.taskId,
      factsFilename: known.filename,
    }
  }
  return { status, facts, send, jobView }
}

test('only the pinned job actions and an absent action qualify', () => {
  for (const action of [...jobActions, undefined])
    assert.equal(isKobraXJobAction(action), true, String(action))
  for (const action of [...unknownActions, null, 0, {}, ['start']])
    assert.equal(isKobraXJobAction(action), false, JSON.stringify(action))
})

test('unknown actions leave the job of both consumers unchanged', () => {
  for (const current of ['printing', 'paused', 'finished']) {
    const { send, jobView } = fixture()
    send('start', 'printing', job)
    if (current !== 'printing')
      send(current === 'paused' ? 'pause' : 'finish', current, job)
    const before = jobView()
    for (const action of unknownActions)
      for (const phase of phases) {
        send(action, phase, other)
        assert.deepEqual(jobView(), before, `${current} ${action} ${phase}`)
      }
    // A fault code on an unknown action is not a terminal outcome either.
    send('update', 'stoped', other, 10111)
    assert.deepEqual(jobView(), before, `${current} fault`)
  }
})

test('unknown actions cannot start a job before one is reported', () => {
  const { send, jobView } = fixture()
  for (const action of unknownActions)
    for (const phase of phases) send(action, phase, other)
  const view = jobView()
  assert.equal(view.state, 'offline')
  assert.equal(view.filename, undefined)
  assert.equal(view.progress, 0)
  assert.equal(view.lastJob, undefined)
  assert.equal(view.jobActive, false)
  assert.equal(view.jobPhase, undefined)
  assert.equal(view.taskId, undefined)
  assert.equal(view.factsFilename, undefined)
})

test('an unknown action still delivers its temperatures and fan', () => {
  const { status, send } = fixture()
  send('update', 'printing', {
    curr_nozzle_temp: 210,
    curr_hotbed_temp: 60,
    fan_speed_pct: 50,
  })
  assert.equal(status.snapshot().toolTemperatureCelsius, 210)
  assert.equal(status.snapshot().bedTemperatureCelsius, 60)
  assert.deepEqual(status.snapshot().fans, { part: 50 })
})

test('a valid job sequence advances both consumers', () => {
  for (const [last, phase, outcome] of [
    ['finish', 'finished', 'completed'],
    ['stop', 'stoped', 'cancelled'],
  ] as const) {
    const { status, facts, send } = fixture()
    for (const [action, state] of [
      ['start', 'checking'],
      ['query', 'printing'],
      ['pause', 'paused'],
      ['resume', 'printing'],
    ] as const) {
      send(action, state, job)
      assert.equal(
        status.snapshot().state,
        state === 'paused' ? 'paused' : 'printing',
        action,
      )
      assert.equal(facts.get().jobActive, true, action)
      assert.equal(facts.get().jobPhase, state, action)
      assert.equal(facts.get().taskId, 'job-1', action)
      assert.equal(facts.get().filename, 'part.gcode', action)
    }
    assert.equal(status.snapshot().progress, 0.4)
    assert.equal(status.snapshot().currentLayer, 4)
    assert.equal(status.snapshot().printDuration, 120)
    send(last, phase, job)
    assert.equal(status.snapshot().state, 'idle')
    assert.equal(status.snapshot().lastJob?.outcome, outcome)
    assert.equal(status.snapshot().lastJob?.filename, 'part.gcode')
    assert.equal(facts.get().jobActive, false)
    assert.equal(facts.get().jobPhase, phase)
  }
})

test('an empty action describes the job', () => {
  const { status, facts, send } = fixture()
  send('', 'printing', job)
  assert.equal(status.snapshot().state, 'printing')
  assert.equal(status.snapshot().filename, 'part.gcode')
  assert.equal(status.snapshot().progress, 0.4)
  assert.equal(facts.get().jobActive, true)
  assert.equal(facts.get().jobPhase, 'printing')
  assert.equal(facts.get().taskId, 'job-1')
  send('', 'finished', job)
  assert.equal(status.snapshot().lastJob?.outcome, 'completed')
  assert.equal(facts.get().jobActive, false)
})

test('a refused job action still changes no facts', () => {
  const { facts, send } = fixture()
  send('start', 'printing', job)
  const before = facts.get()
  send('stop', 'failed', other, 500)
  assert.equal(facts.get(), before)
})

test('unknown print actions cannot grant or disturb control evidence', () => {
  const evidence = createKobraXStateEvidence()
  const report = (
    type: string,
    action: string,
    state: string,
    data: Record<string, unknown>,
    code = 200,
  ) => parseKobraXReport(type, { action, state, data, code })!
  evidence.report(report('info', 'query', 'done', { state: 'busy' }), true)
  for (const action of unknownActions) {
    assert.equal(
      evidence.report(report('print', action, 'printing', job), true),
      false,
    )
    assert.equal(evidence.get(), undefined)
    assert.equal(evidence.invalidated(), false)
  }
  evidence.report(report('print', '', 'printing', job), true)
  const before = evidence.get()
  assert.equal(before?.printState, 'printing')
  for (const action of unknownActions) {
    assert.equal(
      evidence.report(report('print', action, 'stoped', other, 10111), false),
      false,
    )
    assert.deepEqual(evidence.get(), before)
    assert.equal(evidence.invalidated(), false)
  }
  evidence.report(report('print', 'stop', 'failed', other, 500), true)
  assert.equal(evidence.get(), undefined)
  assert.equal(evidence.invalidated(), true)
})

test('unknown terminal actions do not consume the material usage baseline', () => {
  for (const [action, state, code, outcome] of [
    ['finish', 'finished', 200, 'completed'],
    ['stop', 'stoped', 200, 'cancelled'],
    ['', 'stoped', 10111, 'failed'],
  ] as const) {
    const facts = createKobraXFacts()
    const emitted: KobraXJobUsage[] = []
    const usage = createKobraXUsage({
      facts,
      onUsage: (value) => emitted.push(value),
      settleMs: 0,
      now: () => 123,
    })
    const report = (
      type: string,
      action: string,
      state: string,
      data: Record<string, unknown>,
      code = 200,
    ) => parseKobraXReport(type, { action, state, data, code })!
    const box = (percent: number) => ({
      multi_color_box: [
        {
          slots: [
            {
              index: 0,
              consumables_percent: percent,
              weight: 1000,
              type: 'PLA',
            },
          ],
        },
      ],
    })
    facts.report(report('multiColorBox', 'getInfo', '', box(80)))
    facts.report(report('print', 'start', 'printing', job))
    facts.report(report('multiColorBox', 'getInfo', '', box(70)))
    for (const unknown of unknownActions) {
      usage.report(report('print', unknown, 'finished', other))
      usage.report(report('print', unknown, 'stoped', other, 10111))
      assert.deepEqual(emitted, [])
    }
    usage.report(report('print', action, state, job, code))
    assert.deepEqual(emitted, [
      {
        jobKey: 'part.gcode:123',
        filename: 'part.gcode',
        outcome,
        endedAt: 123,
        slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
      },
    ])
    usage.close()
  }
})
