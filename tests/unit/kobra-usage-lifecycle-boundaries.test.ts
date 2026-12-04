// SPDX-License-Identifier: AGPL-3.0-or-later
// Lifecycle boundaries of the Kobra X per-job ACE usage tracker
// (packages/connector/src/kobra-x/usage.ts, issues #576 and #668).
// Synthetic reports only: no socket is opened, no printer is addressed and no
// network is used. The tracker only sees the reports the Connector hands it,
// so the facts are fed the same way the Connector feeds them: the facts first,
// then the usage tracker (packages/connector/src/kobra-x/index.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKobraXFacts } from '../../packages/connector/src/kobra-x/facts.ts'
import { parseKobraXReport } from '../../packages/connector/src/kobra-x/requests.ts'
import {
  createKobraXUsage,
  type KobraXJobUsage,
} from '../../packages/connector/src/kobra-x/usage.ts'

const START = 1_000

interface Slot {
  index: number
  /** Remaining percent as the printer reports it. */
  percent?: number
  /** Nominal spool weight in grams. */
  weight?: number
  type?: string
}

/** One ACE box with the given slots, as the printer reports it. */
function ace(slots: readonly Slot[]) {
  return {
    multi_color_box: [
      {
        id: 0,
        slots: slots.map((slot) => ({
          index: slot.index,
          consumables_percent: slot.percent,
          weight: slot.weight,
          type: slot.type ?? 'PLA',
        })),
      },
    ],
  }
}

interface Fixture {
  facts: ReturnType<typeof createKobraXFacts>
  usage: ReturnType<typeof createKobraXUsage>
  emitted: KobraXJobUsage[]
  /** Feeds a report to the facts and then to the usage tracker. */
  deliver(
    type: string,
    action: string,
    state: string,
    data?: Record<string, unknown>,
    code?: number,
  ): void
  /** Moves the clock without running any timer. */
  at(ms: number): void
}

const fixtures: Fixture[] = []

function fixture(options: { settleMs?: number } = {}): Fixture {
  const facts = createKobraXFacts()
  const emitted: KobraXJobUsage[] = []
  const usage = createKobraXUsage({
    facts,
    onUsage: (value) => emitted.push(value),
    settleMs: options.settleMs ?? 0,
    now: () => Date.now(),
  })
  const result: Fixture = {
    facts,
    usage,
    emitted,
    deliver(type, action, state, data = {}, code = 200) {
      const parsed = parseKobraXReport(type, { action, state, data, code })
      expect(parsed).toBeDefined()
      facts.report(parsed!)
      usage.report(parsed!)
    },
    at(ms) {
      vi.setSystemTime(ms)
    },
  }
  fixtures.push(result)
  return result
}

afterEach(() => {
  for (const item of fixtures.splice(0)) item.usage.close()
  vi.useRealTimers()
})

describe('baseline and settlement', () => {
  it('charges a slot only for the drop between the start and the end of the job', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    // The spool was already half used before the job started.
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 50, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 500)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 40, weight: 1000 }]),
    )
    at(START + 900)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toEqual([
      {
        jobKey: 'a.gcode:1000',
        filename: 'a.gcode',
        outcome: 'completed',
        endedAt: START + 900,
        slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
      },
    ])
  })

  it('keeps the material the job did not use out of the report', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    // Only a tenth of the spool was used.
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('waits for the final material report before it settles', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture({ settleMs: 1000 })
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    // The final material report has not arrived yet.
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(999)
    expect(emitted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('reports a cancelled and a failed job with their own outcome', () => {
    vi.useFakeTimers()
    for (const [state, code, outcome] of [
      ['stoped', 200, 'cancelled'],
      ['stoped', 10111, 'failed'],
    ] as const) {
      const { deliver, emitted, at } = fixture()
      at(START)
      deliver(
        'multiColorBox',
        'getInfo',
        '',
        ace([{ index: 0, percent: 80, weight: 1000 }]),
      )
      deliver('print', 'start', 'printing', {
        filename: 'a.gcode',
        taskid: 't1',
      })
      at(START + 100)
      deliver(
        'multiColorBox',
        'getInfo',
        '',
        ace([{ index: 0, percent: 70, weight: 1000 }]),
      )
      at(START + 200)
      deliver(
        'print',
        'stop',
        state,
        { filename: 'a.gcode', taskid: 't1' },
        code,
      )

      expect(emitted).toHaveLength(1)
      expect(emitted[0]?.outcome).toBe(outcome)
    }
  })

  it('settles a job only once', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    // The same completion, and a second one, must not book the job twice.
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    at(START + 300)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
  })

  it('reports nothing for a job that was never seen to start', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    at(START + 100)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toEqual([])
  })
})

describe('teardown', () => {
  it('cancels the pending settlement when the tracker is closed', () => {
    vi.useFakeTimers()
    const { deliver, emitted, usage, at } = fixture({ settleMs: 1000 })
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    usage.close()
    vi.advanceTimersByTime(5000)

    expect(emitted).toEqual([])
  })

  it('cancels every pending settlement when the tracker is closed', () => {
    vi.useFakeTimers()
    const { deliver, emitted, usage, at } = fixture({ settleMs: 1000 })
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    // A second job settles while the first settlement is still waiting.
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 65, weight: 1000 }]),
    )
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })
    usage.close()
    vi.advanceTimersByTime(5000)

    expect(emitted).toEqual([])
  })

  it('reports nothing for a report that arrives after the tracker was closed', () => {
    vi.useFakeTimers()
    const { deliver, emitted, usage, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    usage.close()
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toEqual([])
  })
})

describe('missing and invalid material observations', () => {
  it('leaves a slot unknown when the final observation does not report it', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 80, weight: 1000 },
        { index: 1, percent: 60, weight: 500 },
      ]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    // The printer stopped reporting the second slot before the job ended.
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    // The second slot is unknown, not charged as zero and not guessed.
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('leaves the consumption unknown when no material was ever observed', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    // The job starts before the printer reported any material.
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([])
  })

  it('ignores a slot whose remaining percent is out of range', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 80, weight: 1000 },
        { index: 1, percent: 120, weight: 500 },
      ]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 70, weight: 1000 },
        { index: 1, percent: 110, weight: 500 },
      ]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('ignores a slot whose weight is not known', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 80, weight: 1000 },
        { index: 1, percent: 60 },
      ]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 70, weight: 1000 },
        { index: 1, percent: 50 },
      ]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('does not charge a slot whose remaining did not drop', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 80, weight: 1000 },
        { index: 1, percent: 60, weight: 500 },
      ]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([
        { index: 0, percent: 70, weight: 1000 },
        { index: 1, percent: 60, weight: 500 },
      ]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })
})

describe('a completion that overlaps the next job', () => {
  it("does not settle the new job with the previous job's completion report", () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    // The next job starts and uses material.
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    // The previous job's completion report arrives late.
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    // The late report belongs to the previous job and may not settle the new
    // one. The previous job keeps its own single report.
    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.jobKey).toBe('a.gcode:1000')
    expect(emitted[0]?.filename).toBe('a.gcode')
    expect(emitted[0]?.outcome).toBe('completed')
    expect(emitted[0]?.endedAt).toBe(START + 200)
  })

  it('still settles the new job with its own completion report', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    at(START + 500)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })

    expect(emitted).toHaveLength(2)
    expect(emitted[1]).toEqual({
      jobKey: 'b.gcode:1300',
      filename: 'b.gcode',
      outcome: 'completed',
      endedAt: START + 500,
      slots: [{ slot: 0, grams: 100, materialType: 'PLA' }],
    })
  })

  it('does not lose the consumption of the new job when the late report comes first', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    // The late report of the previous job arrives before the new job used
    // any material.
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    at(START + 500)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })

    expect(emitted).toHaveLength(2)
    expect(emitted[1]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('does not charge the material of the next job to the job before it', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture({ settleMs: 1000 })
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    // The next job starts before the first one settled and uses material.
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })
    vi.advanceTimersByTime(5000)

    expect(emitted).toHaveLength(2)
    // The first job used a tenth of the spool. The second job used the next
    // tenth, and that material is not charged to the first job as well.
    expect(emitted[0]?.jobKey).toBe('a.gcode:1000')
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
    expect(emitted[1]?.jobKey).toBe('b.gcode:1300')
    expect(emitted[1]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('keeps the name of the running job when a late report names another one', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })
    at(START + 300)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    // A late report of the previous job that is not a completion.
    deliver('print', 'query', 'printing', { filename: 'a.gcode', taskid: 't1' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    at(START + 400)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })

    expect(emitted).toHaveLength(2)
    expect(emitted[1]?.filename).toBe('b.gcode')
    expect(emitted[1]?.jobKey).toBe('b.gcode:1300')
  })

  it('settles the running job when the completion report names no job', () => {
    vi.useFakeTimers()
    const { deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    at(START + 200)
    deliver('print', 'finish', 'finished', {})

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.filename).toBe('a.gcode')
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })
})

describe('a reset of the facts', () => {
  it('takes a new baseline for the job that follows the reset', () => {
    vi.useFakeTimers()
    const { facts, deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    // The connection dropped and the facts forgot the job.
    facts.reset()
    at(START + 200)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    at(START + 300)
    deliver('print', 'finish', 'finished', {
      filename: 'b.gcode',
      taskid: 't2',
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]?.jobKey).toBe('b.gcode:1200')
    expect(emitted[0]?.slots).toEqual([
      { slot: 0, grams: 100, materialType: 'PLA' },
    ])
  })

  it('does not settle the job after the reset with the report of the job before it', () => {
    vi.useFakeTimers()
    const { facts, deliver, emitted, at } = fixture()
    at(START)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 80, weight: 1000 }]),
    )
    deliver('print', 'start', 'printing', { filename: 'a.gcode', taskid: 't1' })
    at(START + 100)
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 70, weight: 1000 }]),
    )
    facts.reset()
    at(START + 200)
    deliver('print', 'start', 'printing', { filename: 'b.gcode', taskid: 't2' })
    deliver(
      'multiColorBox',
      'getInfo',
      '',
      ace([{ index: 0, percent: 60, weight: 1000 }]),
    )
    // The report of the job before the reset arrives late.
    at(START + 300)
    deliver('print', 'finish', 'finished', {
      filename: 'a.gcode',
      taskid: 't1',
    })

    expect(emitted).toEqual([])
  })
})
