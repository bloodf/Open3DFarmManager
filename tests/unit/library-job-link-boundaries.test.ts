import { describe, expect, test } from 'vitest'
import type { PrinterState } from '@open3dfarmmanager/farm-protocol'
import { createLibraryJobLinks } from '../../packages/connector/src/runtime/library-job-links.ts'

const sha256 = 'a'.repeat(64)
const name = 'part.gcode'

type LastJob = NonNullable<PrinterState['lastJob']>

const ended = (endedAt: number, filename = name): LastJob => ({
  outcome: 'completed',
  filename,
  endedAt,
})

const idle = (
  observedAt: number,
  lastJob: LastJob,
  printerKey = 'p1',
): PrinterState => ({ printerKey, observedAt, state: 'idle', lastJob })

const printing = (
  observedAt: number,
  filename = name,
  printerKey = 'p1',
): PrinterState => ({ printerKey, observedAt, state: 'printing', filename })

/** One library start on `p1`, sent at 100, that ran and ended at 200. */
function linkedRun() {
  const links = createLibraryJobLinks()
  links.remember('p1', { name, sha256, plate: 2 }, 100)
  links.attach(printing(110))
  const first = links.attach(idle(210, ended(200)))
  return { links, first }
}

describe('post-send telemetry identity', () => {
  test('the matching run is linked across folder, case and extension spelling', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256, plate: 2 }, 100)
    links.attach(printing(110, 'gcodes/PART.GCODE'))
    expect(
      links.attach(idle(210, ended(200, 'gcodes\\Part.bgcode'))).lastJob,
    ).toEqual({ ...ended(200, 'gcodes\\Part.bgcode'), sha256, plate: 2 })
  })

  test('telemetry observed no later than the send is ignored and does not use up the start', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256 }, 100)
    // Neither an older run of another file nor an end at the send instant counts.
    links.attach(printing(99, 'manual.gcode'))
    expect(links.attach(idle(100, ended(101))).lastJob).toEqual(ended(101))
    expect(links.attach(idle(150, ended(140))).lastJob).toEqual({
      ...ended(140),
      sha256,
    })
  })

  test('a job that ended no later than the send is not linked', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256 }, 100)
    expect(links.attach(idle(110, ended(100))).lastJob).toEqual(ended(100))
    expect(links.attach(idle(120, ended(90))).lastJob).toEqual(ended(90))
  })

  test('an out-of-order observation neither links nor consumes the start', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256 }, 100)
    links.attach(printing(200))
    expect(links.attach(idle(190, ended(180))).lastJob).toEqual(ended(180))
    expect(links.attach(idle(220, ended(210))).lastJob?.sha256).toBe(sha256)
  })

  test('an unrelated finished job consumes the start', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256 }, 100)
    const manual = ended(150, 'manual.gcode')
    expect(links.attach(idle(160, manual)).lastJob).toEqual(manual)
    expect(links.attach(idle(180, ended(170))).lastJob).toEqual(ended(170))
  })

  test('a start never seen running expires, and a forgotten one links nothing', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256 }, 100)
    links.attach({ printerKey: 'p1', observedAt: 60_101, state: 'idle' })
    expect(links.attach(idle(60_200, ended(60_150))).lastJob?.sha256).toBe(
      undefined,
    )
    links.remember('p1', { name, sha256 }, 70_000)
    links.forget('p1')
    expect(links.attach(idle(70_200, ended(70_100))).lastJob?.sha256).toBe(
      undefined,
    )
  })
})

describe('repeated terminal evidence', () => {
  test('the linked job keeps its hash and plate on every repeat', () => {
    const { links, first } = linkedRun()
    expect(first.lastJob).toEqual({ ...ended(200), sha256, plate: 2 })
    expect(links.attach(idle(220, ended(200))).lastJob).toEqual(first.lastJob)
  })

  test.each<[string, LastJob]>([
    ['another file', ended(200, 'manual.gcode')],
    ['no file name', { outcome: 'completed', endedAt: 200 }],
  ])(
    'a job with %s sharing the end time acquires no hash or plate',
    (_, unrelated) => {
      const { links, first } = linkedRun()
      expect(links.attach(idle(220, unrelated)).lastJob).toEqual(unrelated)
      // The genuine job still repeats with its link.
      expect(links.attach(idle(230, ended(200))).lastJob).toEqual(first.lastJob)
    },
  )

  test('a previous end seen before the send never claims the newer start', () => {
    const links = createLibraryJobLinks()
    links.attach(idle(50, ended(40)))
    // The send time is unknown: only the observed run and end identify the job.
    links.remember('p1', { name, sha256 })
    links.attach(printing(110))
    expect(links.attach(idle(120, ended(40))).lastJob).toEqual(ended(40))
    expect(links.attach(idle(210, ended(200))).lastJob).toEqual({
      ...ended(200),
      sha256,
    })
  })
})

describe('printer isolation', () => {
  test('a pending start and its decided link stay on their own printer', () => {
    const links = createLibraryJobLinks()
    links.remember('p1', { name, sha256, plate: 2 }, 100)
    links.attach(printing(110))
    links.attach(printing(110, name, 'p2'))
    // Same file name and end time on a printer the library did not start.
    expect(links.attach(idle(210, ended(200), 'p2')).lastJob).toEqual(
      ended(200),
    )
    expect(links.attach(idle(210, ended(200))).lastJob?.sha256).toBe(sha256)
    expect(links.attach(idle(220, ended(200), 'p2')).lastJob).toEqual(
      ended(200),
    )
  })

  test('two printers with the same file name keep their own hash and plate', () => {
    const links = createLibraryJobLinks()
    const other = 'b'.repeat(64)
    links.remember('p1', { name, sha256, plate: 1 }, 100)
    links.remember('p2', { name, sha256: other }, 100)
    links.forget('p3')
    expect(links.attach(idle(210, ended(200), 'p2')).lastJob).toEqual({
      ...ended(200),
      sha256: other,
    })
    expect(links.attach(idle(210, ended(200))).lastJob).toEqual({
      ...ended(200),
      sha256,
      plate: 1,
    })
  })
})
