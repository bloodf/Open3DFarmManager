/**
 * Boundary regressions of the Connector API job lifecycle (#576, #668).
 *
 * The lifecycle owns three decisions: whether the run on the printer is still
 * the dispatched API job, which terminal outcome is reported for it, and
 * whether an uncertain result is ever sent again. The real callers are the
 * API command runner (run-targeted commands are refused unless the run is
 * matched), the collector (observations and finished jobs drive the outcome)
 * and the agent (a running job withdraws the pending dispatch).
 *
 * Every printer, transport and file here is an in-process double: no socket,
 * no simulator, no printer, no network and no operator data.
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { decodeApiEnvelopeResultFrame } from '../../packages/farm-protocol/src/api-envelope.ts'
import type { RawMoonrakerObservation } from '../../packages/connector/src/moonraker/subscription.ts'
import {
  openApiJobLifecycle,
  type ApiRunEvidence,
} from '../../packages/connector/src/runtime/api-job-lifecycle.ts'

const printerKey = 'printer-fixture'
const filename = 'part.gcode'
const sentAt = 100_000
/** The printer's own clock: source time of the duration sample, in seconds. */
const sourceTime = 1_000_000
/** The dispatch is 10s old and the printer has run for 5s when it is observed. */
const elapsed = 10_000
const duration = 5

type Frame = ReturnType<typeof decodeApiEnvelopeResultFrame>

const temporary: string[] = []

afterEach(async () => {
  while (temporary.length)
    await rm(temporary.pop()!, { recursive: true, force: true })
})

async function privateDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'api-job-lifecycle-'))
  temporary.push(directory)
  return directory
}

function observation(
  options: {
    state?: RawMoonrakerObservation['status']['print_stats']['state']
    observedAt?: number
    printStateMono?: number
    webhooks?: RawMoonrakerObservation['status']['webhooks']['state']
    file?: string
    jobId?: string
    duration?: number
    sourceTime?: number
  } = {},
): RawMoonrakerObservation {
  const {
    state = 'printing',
    observedAt = sentAt + elapsed,
    printStateMono = elapsed,
    webhooks = 'ready',
    file = filename,
    jobId,
    duration: runDuration = duration,
    sourceTime: sampleTime = sourceTime,
  } = options
  return {
    printerKey,
    epoch: 1,
    printer: { printerKey, state: 'idle', observedAt },
    status: {
      webhooks: { state: webhooks },
      print_stats: {
        state,
        filename: file,
        total_duration: runDuration,
        info: { job_id: jobId },
      },
      virtual_sdcard: { progress: 0 },
    },
    fieldObservedAtMonoMs: {
      webhooks: 0,
      printState: printStateMono,
      progress: 0,
    },
    receivedAtMonoMs: elapsed,
    durationSourceTime: sampleTime,
  }
}

/** Evidence as the pause driver hands it to the correlation gate. */
function evidence(over: Partial<ApiRunEvidence> = {}): ApiRunEvidence {
  return {
    filename: over.filename ?? filename,
    duration: over.duration ?? duration,
    info: 'info' in over ? over.info : { job_id: 'run-fixture' },
    sourceTime: over.sourceTime ?? sourceTime,
  }
}

function harness(options: { path?: string; attach?: boolean } = {}) {
  const frames: Frame[] = []
  const errors: unknown[] = []
  const lifecycle = openApiJobLifecycle({
    ...(options.path === undefined ? {} : { path: options.path }),
    onError: (error) => errors.push(error),
  })
  const send = vi.fn(async (wire: string) => {
    frames.push(decodeApiEnvelopeResultFrame(wire))
  })
  if (options.attach !== false) lifecycle.attach(send)
  return { lifecycle, frames, errors, send }
}

/** Lets the asynchronous result flush settle before the journal is inspected. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('run correlation gate', () => {
  test('a confirmed run is matched by the printer job id', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      true,
    )
  })

  test('a run without a job id is matched by the printer implied start', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation())
    expect(
      h.lifecycle.matchesActiveRun(
        printerKey,
        cmdId,
        evidence({ info: undefined }),
      ),
    ).toBe(true)
  })

  test.each([
    [
      'another printer job id',
      evidence({ info: { job_id: 'another-run' } }),
      randomUUID(),
    ],
    ['no printer job id', evidence({ info: undefined }), randomUUID()],
    ['another file name', evidence({ filename: 'other.gcode' }), randomUUID()],
  ] as const)(
    'evidence naming %s never matches the dispatched run',
    (_case, run, otherCmdId) => {
      const h = harness()
      const cmdId = randomUUID()
      h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
      h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
      expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, run)).toBe(false)
      expect(h.lifecycle.matchesActiveRun(printerKey, otherCmdId, run)).toBe(
        false,
      )
    },
  )

  test('another implied start never matches a run without a job id', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation())
    expect(
      h.lifecycle.matchesActiveRun(
        printerKey,
        cmdId,
        evidence({ info: undefined, sourceTime: sourceTime + 30 }),
      ),
    ).toBe(false)
  })

  test('a dispatch that was never confirmed never matches a run', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0)
    h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      false,
    )
  })

  test('a lost printer link matches a run only after the printer is seen again', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      true,
    )

    h.lifecycle.unavailable(printerKey)
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      false,
    )

    h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      true,
    )
  })
})

describe('terminal outcomes', () => {
  const started = (h: ReturnType<typeof harness>) => {
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    return cmdId
  }

  test.each(['completed', 'cancelled', 'failed'] as const)(
    'a finished run reports %s once',
    async (outcome) => {
      const h = harness()
      const cmdId = started(h)
      const endedAt = sentAt + 60_000
      h.lifecycle.record({
        printerKey,
        state: 'idle',
        observedAt: endedAt,
        lastJob: { filename, outcome, endedAt },
      })
      await expect.poll(() => h.frames.length).toBe(2)
      expect(h.frames[0]).toMatchObject({ cmd_id: cmdId, outcome: 'started' })
      expect(h.frames[1]).toMatchObject({ cmd_id: cmdId, outcome, at: endedAt })
      expect(h.frames[1]!.history_entry_id).toContain(String(endedAt))
    },
  )

  test('a finished run of another file reports an unknown outcome', async () => {
    const h = harness()
    const cmdId = started(h)
    const endedAt = sentAt + 60_000
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { filename: 'other.gcode', outcome: 'completed', endedAt },
    })
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
      at: endedAt,
    })
    expect(h.frames[1]!.history_entry_id).toBeUndefined()
  })

  test('a run that never started reports nothing', async () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    const endedAt = sentAt + 60_000
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { filename, outcome: 'completed', endedAt },
    })
    await settle()
    expect(h.frames.map(({ outcome }) => outcome)).toEqual(['started'])
    expect(h.lifecycle.hasRunning(printerKey)).toBe(false)
  })

  test('a job that ended before the dispatch reports nothing', async () => {
    const h = harness()
    started(h)
    const endedAt = sentAt - 1
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { filename, outcome: 'completed', endedAt },
    })
    await settle()
    expect(h.frames.map(({ outcome }) => outcome)).toEqual(['started'])
  })

  test('a last job that is not the current observation reports nothing', async () => {
    const h = harness()
    started(h)
    const endedAt = sentAt + 60_000
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt + 1,
      lastJob: { filename, outcome: 'completed', endedAt },
    })
    await settle()
    expect(h.frames.map(({ outcome }) => outcome)).toEqual(['started'])
  })

  test('a printer that returns to standby reports an unknown outcome', async () => {
    const h = harness()
    const cmdId = started(h)
    const endedAt = sentAt + 60_000
    h.lifecycle.observe(observation({ state: 'standby', observedAt: endedAt }))
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
      at: endedAt,
    })
  })

  test('a printing observation of another file reports an unknown outcome', async () => {
    const h = harness()
    const cmdId = started(h)
    const endedAt = sentAt + 60_000
    h.lifecycle.observe(
      observation({ file: 'other.gcode', observedAt: endedAt }),
    )
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
      at: endedAt,
    })
  })

  test('a print that starts after the dispatch window is uncertain', async () => {
    const inside = harness()
    const insideCmd = randomUUID()
    inside.lifecycle.watch(printerKey, filename, insideCmd, sentAt, 0).confirm()
    inside.lifecycle.observe(
      observation({ observedAt: sentAt + 60_000, printStateMono: 60_000 }),
    )
    expect(inside.lifecycle.hasRunning(printerKey)).toBe(true)

    const outside = harness()
    const outsideCmd = randomUUID()
    outside.lifecycle
      .watch(printerKey, filename, outsideCmd, sentAt, 0)
      .confirm()
    outside.lifecycle.observe(
      observation({ observedAt: sentAt + 60_001, printStateMono: 60_001 }),
    )
    await expect.poll(() => outside.frames.length).toBe(2)
    expect(outside.frames[1]).toMatchObject({
      cmd_id: outsideCmd,
      outcome: 'failed',
      detail: 'outcome-unknown',
    })
    expect(outside.lifecycle.hasRunning(printerKey)).toBe(false)
  })

  test('a run whose duration goes backwards is uncertain', async () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ duration: 10 }))
    h.lifecycle.observe(
      observation({ duration: 5, observedAt: sentAt + 20_000 }),
    )
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
    })
  })

  test('a paused run is still the dispatched run', () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ state: 'paused', jobId: 'run-fixture' }))
    expect(h.lifecycle.hasRunning(printerKey)).toBe(true)
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      true,
    )
  })

  test('a finished job without a file name is uncertain', async () => {
    const h = harness()
    const cmdId = started(h)
    const endedAt = sentAt + 60_000
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { outcome: 'completed', endedAt },
    })
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
    })
  })

  test('a slow inbox still receives exactly one terminal outcome', async () => {
    const frames: Frame[] = []
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const lifecycle = openApiJobLifecycle({ onError: () => {} })
    lifecycle.attach(async (wire) => {
      await gate
      frames.push(decodeApiEnvelopeResultFrame(wire))
    })
    const cmdId = randomUUID()
    lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    lifecycle.observe(observation({ jobId: 'run-fixture' }))
    const endedAt = sentAt + 60_000
    lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { filename, outcome: 'completed', endedAt },
    })
    release!()
    await expect.poll(() => frames.length).toBe(2)
    await settle()
    expect(frames.map(({ outcome }) => outcome)).toEqual([
      'started',
      'completed',
    ])
  })

  test.each([
    ['older than the dispatch', { observedAt: sentAt - 1 }],
    ['with a stale print state', { printStateMono: 0 }],
    ['before the webhooks are ready', { webhooks: 'startup' as const }],
  ] as const)('an observation %s is ignored', async (_case, options) => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation(options))
    await settle()
    expect(h.lifecycle.hasRunning(printerKey)).toBe(false)
    expect(h.lifecycle.matchesActiveRun(printerKey, cmdId, evidence())).toBe(
      false,
    )
  })
})

describe('no retry', () => {
  test('an unsent result is kept in the journal and never sent again', async () => {
    const directory = await privateDirectory()
    const journal = join(directory, 'api-jobs.json')
    const errors: unknown[] = []
    const attempts: string[] = []
    const lifecycle = openApiJobLifecycle({
      path: journal,
      onError: (error) => errors.push(error),
    })
    lifecycle.attach(async (wire) => {
      attempts.push(wire)
      throw new Error('inbox lost')
    })
    const cmdId = randomUUID()
    lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    await expect.poll(() => attempts.length).toBe(1)

    // Later lifecycle activity must not resend the uncertain result.
    lifecycle.observe(observation({ jobId: 'run-fixture' }))
    lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: sentAt + 60_000,
      lastJob: { filename, outcome: 'completed', endedAt: sentAt + 60_000 },
    })
    await settle()
    expect(attempts.length).toBe(1)
    expect(errors.length).toBe(1)

    // The result is still owed, so it stays in the journal for a later session.
    const stored = JSON.parse(await readFile(journal, 'utf8')) as {
      cmdId: string
      startedSent: boolean
    }[]
    expect(stored.map(({ cmdId: id }) => id)).toContain(cmdId)
  })

  test('an uncertain outcome is reported once and never upgraded', async () => {
    const h = harness()
    const cmdId = randomUUID()
    h.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    h.lifecycle.observe(observation({ file: 'other.gcode' }))
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'failed',
      detail: 'outcome-unknown',
    })

    // A later finished job of the dispatched file never revises the outcome.
    const endedAt = sentAt + 60_000
    h.lifecycle.record({
      printerKey,
      state: 'idle',
      observedAt: endedAt,
      lastJob: { filename, outcome: 'completed', endedAt },
    })
    await settle()
    expect(h.frames.length).toBe(2)
  })

  test('a pending result is reported once after a restart', async () => {
    const directory = await privateDirectory()
    const journal = join(directory, 'api-jobs.json')
    // Without a reporter the confirmed job stays owed in the journal.
    const first = harness({ path: journal, attach: false })
    const cmdId = randomUUID()
    first.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    expect(first.frames.length).toBe(0)

    const second = harness({ path: journal })
    await expect.poll(() => second.frames.length).toBe(1)
    expect(second.frames[0]).toMatchObject({
      cmd_id: cmdId,
      outcome: 'started',
    })
    await settle()
    expect(second.frames.length).toBe(1)
  })

  test('a result owed while no inbox is attached is delivered once one attaches', async () => {
    const frames: Frame[] = []
    const lifecycle = openApiJobLifecycle({ onError: () => {} })
    const cmdId = randomUUID()
    lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    await settle()
    expect(frames.length).toBe(0)

    lifecycle.attach(async (wire) => {
      frames.push(decodeApiEnvelopeResultFrame(wire))
    })
    await expect.poll(() => frames.length).toBe(1)
    expect(frames[0]).toMatchObject({ cmd_id: cmdId, outcome: 'started' })
    await settle()
    expect(frames.length).toBe(1)
  })
})

describe('journal boundaries', () => {
  test('a second dispatch on the same printer ends the first job as uncertain', async () => {
    const h = harness()
    const first = randomUUID()
    const second = randomUUID()
    h.lifecycle.watch(printerKey, filename, first, sentAt, 0).confirm()
    await expect.poll(() => h.frames.length).toBe(1)
    await settle()

    h.lifecycle.watch(printerKey, filename, second, sentAt + 1_000, 0)
    await expect.poll(() => h.frames.length).toBe(2)
    expect(h.frames[1]).toMatchObject({
      cmd_id: first,
      outcome: 'failed',
      detail: 'outcome-unknown',
      at: sentAt + 1_000,
    })
    expect(h.frames[1]!.history_entry_id).toBeUndefined()
  })

  test('a journal that cannot be read refuses a new dispatch', async () => {
    const directory = join(await privateDirectory(), 'missing')
    const errors: unknown[] = []
    const lifecycle = openApiJobLifecycle({
      path: join(directory, 'api-jobs.json'),
      onError: (error) => errors.push(error),
    })
    expect(errors.length).toBe(1)
    expect(() =>
      lifecycle.watch(printerKey, filename, randomUUID(), sentAt, 0),
    ).toThrow('API job journal unavailable')
  })

  test('a corrupt journal refuses a new dispatch', async () => {
    const directory = await privateDirectory()
    const journal = join(directory, 'api-jobs.json')
    await writeFile(journal, JSON.stringify([{ cmdId: 'not-a-uuid' }]))
    await chmod(journal, 0o600)
    const errors: unknown[] = []
    const lifecycle = openApiJobLifecycle({
      path: journal,
      onError: (error) => errors.push(error),
    })
    expect(errors.length).toBe(1)
    expect(() =>
      lifecycle.watch(printerKey, filename, randomUUID(), sentAt, 0),
    ).toThrow('API job journal unavailable')
  })

  test('an unfinished job survives a restart and matches its run again', async () => {
    const directory = await privateDirectory()
    const journal = join(directory, 'api-jobs.json')
    const cmdId = randomUUID()
    const first = harness({ path: journal })
    first.lifecycle.watch(printerKey, filename, cmdId, sentAt, 0).confirm()
    first.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    await expect.poll(() => first.frames.length).toBe(1)
    await settle()

    const second = harness({ path: journal })
    // The restored job keeps its identity, but the link must be seen again.
    expect(
      second.lifecycle.matchesActiveRun(printerKey, cmdId, evidence()),
    ).toBe(false)
    second.lifecycle.observe(observation({ jobId: 'run-fixture' }))
    expect(
      second.lifecycle.matchesActiveRun(printerKey, cmdId, evidence()),
    ).toBe(true)
  })

  test('a full journal refuses a new dispatch and keeps the accepted jobs', async () => {
    // The bound is a journal limit, so it is exercised without the disk cost
    // of one atomic write per accepted job.
    const h = harness()
    const accepted: string[] = []
    let refusal: unknown
    for (let index = 0; index < 256 && refusal === undefined; index++) {
      const cmdId = randomUUID()
      try {
        h.lifecycle
          .watch(`printer-${index}`, filename, cmdId, sentAt, 0)
          .confirm()
        accepted.push(cmdId)
      } catch (error) {
        refusal = error
      }
    }
    expect(refusal).toBeInstanceOf(Error)
    expect((refusal as Error).message).toBe('API job journal unavailable')
    expect(accepted.length).toBeGreaterThan(0)

    // The accepted jobs are untouched by the refusal.
    await expect.poll(() => h.frames.length).toBe(accepted.length)
    expect(h.frames.map(({ cmd_id }) => cmd_id)).toEqual(accepted)
    expect(h.frames.every(({ outcome }) => outcome === 'started')).toBe(true)
  })
})
