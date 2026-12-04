// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac

import { describe, expect, it, vi } from 'vitest'
import {
  OrganizerArrangementCancelled,
  OrganizerProgressJob,
} from '../../../packages/shared/src/orca-organizer/organizer-progress.ts'

function fixture() {
  const effects = {
    post: vi.fn(),
    dropSnapshot: vi.fn(),
    openCopy: vi.fn(() => true),
    projectDirty: vi.fn(() => false),
  }
  const job = new OrganizerProgressJob(
    {
      id: 'job-1',
      label: 'Plate 2',
      lang: 'pt-BR',
      stem: null,
      plate: 2,
      fill: true,
      destination: '/copies/result.3mf',
      spacing: 2,
      step: 90,
      copies: 1,
    },
    effects,
  )
  const result = {
    report: {
      placed: 1,
      added: 1,
      addedByObject: { 'Part A': 1 },
      primeTower: true,
      spacing: 4.125,
      unplaced: ['Part B'],
    },
    write: vi.fn<() => void | Promise<void>>(),
    close: vi.fn(),
  }
  return { job, effects, result }
}

describe('Orca Organizer arrangement progress', () => {
  it('exposes the initial snapshot and publishes counted progress with zero-based structured indices', () => {
    const { job, effects } = fixture()
    expect(job.snapshot()).toEqual({
      job: 'job-1',
      text: '',
      msg: null,
      busy: true,
      error: false,
      path: null,
    })

    job.progress(1, 3, {
      text: 'Placing Part A',
      code: 'place',
      subject: 'Part A',
    })

    expect(effects.post).toHaveBeenCalledExactlyOnceWith({
      job: 'job-1',
      text: 'Plate 2: Placing Part A (2/3)',
      msg: {
        stem: null,
        plate: 2,
        action: 'fill',
        code: 'progress',
        phase: 'place',
        subject: 'Part A',
        i: 1,
        n: 3,
        count: null,
      },
      busy: true,
      error: false,
      lang: 'pt-BR',
    })
  })

  it('keeps fill counts, unknown phases and indices when the total is hidden or unusable', () => {
    const { job } = fixture()
    job.progress(8, 10, {
      text: 'Filling: 8 copies added',
      code: 'fill',
      counted: false,
    })
    expect(job.snapshot()).toEqual({
      job: 'job-1',
      text: 'Plate 2: Filling: 8 copies added',
      msg: {
        stem: null,
        plate: 2,
        action: 'fill',
        code: 'progress',
        phase: 'fill',
        subject: '',
        i: 8,
        n: null,
        count: 8,
      },
      busy: true,
      error: false,
      path: null,
    })

    job.progress(-1, 0, 'Still arranging')
    expect(job.snapshot()).toMatchObject({
      text: 'Plate 2: Still arranging',
      msg: {
        code: 'progress',
        phase: 'other',
        subject: '',
        i: -1,
        n: null,
        count: null,
      },
    })

    job.progress(3, 2, { text: 'Future phase', code: 'future' })
    expect(job.snapshot()).toMatchObject({
      text: 'Plate 2: Future phase (4/2)',
      msg: {
        code: 'progress',
        phase: 'future',
        subject: '',
        i: 3,
        n: 2,
        count: null,
      },
    })
  })

  it('requests cancellation while running and ends it at the next worker checkpoint', async () => {
    const { job, effects, result } = fixture()
    await job.finish(true)
    job.cancel()
    expect(job.snapshot()).toEqual({
      job: 'job-1',
      text: 'Plate 2: cancelling…',
      msg: { stem: null, plate: 2, action: 'fill', code: 'cancelling' },
      busy: true,
      error: false,
      path: null,
    })
    expect(() => job.progress(0, 1, 'Reading project')).toThrow(
      OrganizerArrangementCancelled,
    )
    job.workerCancelled()
    expect(effects.post).toHaveBeenLastCalledWith({
      job: 'job-1',
      text: 'Plate 2: cancelled. Nothing was written or opened.',
      msg: { stem: null, plate: 2, action: 'fill', code: 'cancelled' },
      busy: false,
      error: false,
      lang: 'pt-BR',
      done: true,
    })
    await job.finish(true)
    job.cancel()
    expect(effects.dropSnapshot).toHaveBeenCalledTimes(1)
    expect(effects.post).toHaveBeenCalledTimes(2)
    expect(effects.openCopy).not.toHaveBeenCalled()
    expect(result.write).not.toHaveBeenCalled()
  })

  it('closes the prepared package when cancellation wins on either side of readiness', async () => {
    for (const cancelFirst of [true, false]) {
      const { job, effects, result } = fixture()
      if (cancelFirst) job.cancel()
      job.ready(result)
      if (!cancelFirst) {
        expect(effects.post).toHaveBeenLastCalledWith({
          job: 'job-1',
          text: 'Plate 2: saving the arranged copy…',
          msg: { stem: null, plate: 2, action: 'fill', code: 'saving' },
          busy: true,
          error: false,
          lang: 'pt-BR',
          relay: 'finish',
        })
        job.cancel()
      }
      await job.finish(true)
      expect(result.close).toHaveBeenCalledTimes(1)
      expect(effects.dropSnapshot).toHaveBeenCalledTimes(1)
      expect(result.write).not.toHaveBeenCalled()
      expect(job.snapshot()).toMatchObject({
        busy: false,
        error: false,
        path: null,
        msg: { code: 'cancelled' },
      })
    }
  })

  it('writes once without overwrite, disregards cancellation while writing and returns the saved result', async () => {
    const { job, effects, result } = fixture()
    job.ready(result)
    const finish = job.finish(false)
    expect(job.snapshot()).toMatchObject({
      busy: true,
      path: null,
      msg: { code: 'saving' },
    })
    job.cancel()
    await job.finish(true)
    await finish
    await job.finish(true)

    expect(result.write).toHaveBeenCalledExactlyOnceWith(
      '/copies/result.3mf',
      2,
      false,
    )
    expect(effects.dropSnapshot).toHaveBeenCalledTimes(1)
    expect(effects.openCopy).not.toHaveBeenCalled()
    expect(result.close).not.toHaveBeenCalled()
    expect(job.snapshot()).toEqual({
      job: 'job-1',
      text: [
        'Placed 1 object.',
        'Filled the plate with 1 extra copy (Part A ×1).',
        'Stopped at the 1-copy limit.',
        'Kept an estimated prime tower area free, brim included. Its real size is only known after slicing: check it in Orca.',
        'Print sequence is By object: kept 4.125 mm XY clearance between parts. Orca still checks height and print order.',
        'Rotation was limited to 90° steps.',
        'Did not fit (moved above the plate): Part B',
        'Saved as: /copies/result.3mf',
        'Finished while the panel was closed. The copy is not open yet.',
      ].join('\n'),
      msg: {
        stem: null,
        plate: 2,
        action: 'fill',
        code: 'done',
        placed: 1,
        added: 1,
        by_object: { 'Part A': 1 },
        limit: true,
        max: 1,
        tower: true,
        clearance: 4.125,
        keep: false,
        right: true,
        unplaced: ['Part B'],
        open: 'later',
      },
      busy: false,
      error: false,
      path: '/copies/result.3mf',
    })
    expect(effects.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        done: true,
        path: '/copies/result.3mf',
        busy: false,
        error: false,
      }),
    )
  })

  it('formats the clearance to six significant digits and keeps the unrounded value in the message', async () => {
    const { job, result } = fixture()
    result.report.spacing = 1234.125
    job.ready(result)
    await job.finish(false)
    expect(job.snapshot().text.split('\n')).toContain(
      'Print sequence is By object: kept 1234.12 mm XY clearance between parts. Orca still checks height and print order.',
    )
    expect(job.snapshot().msg).toMatchObject({
      code: 'done',
      clearance: 1234.125,
    })
  })

  it('keeps the source snapshot and reports a terminal error when the destination already exists', async () => {
    const { job, effects, result } = fixture()
    result.write.mockRejectedValue(
      new Error('/copies/result.3mf already exists; not overwriting it'),
    )
    job.ready(result)
    await job.finish(true)
    await job.finish(false)
    job.cancel()

    expect(result.write).toHaveBeenCalledTimes(1)
    expect(effects.dropSnapshot).not.toHaveBeenCalled()
    expect(effects.openCopy).not.toHaveBeenCalled()
    expect(job.snapshot()).toEqual({
      job: 'job-1',
      text: [
        'Plate 2: could not save the arranged copy.',
        'Nothing was opened; earlier copies are unchanged.',
        'Details: /copies/result.3mf already exists; not overwriting it',
      ].join('\n'),
      msg: {
        stem: null,
        plate: 2,
        action: 'fill',
        code: 'save_failed',
        detail: '/copies/result.3mf already exists; not overwriting it',
      },
      busy: false,
      error: true,
      path: null,
    })
  })

  it('reports open outcomes without changing the saved success state', async () => {
    const scenarios = [
      {
        opened: false,
        dirty: false,
        open: 'none',
        tail: 'Could not find OrcaSlicer to open it. Open the file by hand.',
      },
      {
        opened: true,
        dirty: false,
        open: 'asked',
        tail: 'OrcaSlicer was asked to open this copy.',
      },
      {
        opened: true,
        dirty: true,
        open: 'dirty',
        tail: 'OrcaSlicer has unsaved changes: save or discard them, then open the copy.',
      },
    ]
    for (const scenario of scenarios) {
      const { job, effects, result } = fixture()
      effects.openCopy.mockReturnValue(scenario.opened)
      effects.projectDirty.mockReturnValue(scenario.dirty)
      job.ready(result)
      await job.finish(true)
      expect(job.snapshot()).toMatchObject({
        msg: { code: 'done', open: scenario.open },
        busy: false,
        error: false,
        path: '/copies/result.3mf',
      })
      expect(job.snapshot().text.split('\n').at(-1)).toBe(scenario.tail)
    }

    const { job, effects, result } = fixture()
    effects.openCopy.mockImplementation(() => {
      throw new Error('Launcher unavailable')
    })
    job.ready(result)
    await job.finish(true)
    expect(job.snapshot()).toMatchObject({
      msg: { code: 'done', open: 'failed', detail: 'Launcher unavailable' },
      busy: false,
      error: false,
      path: '/copies/result.3mf',
    })
    expect(job.snapshot().text.split('\n').at(-1)).toBe(
      'Could not open it automatically. Open the file by hand.',
    )
  })
})
