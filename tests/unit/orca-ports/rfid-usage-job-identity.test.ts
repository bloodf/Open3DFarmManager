// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  rfidEnded,
  rfidJobIdent,
  rfidSameJob,
} from '../../../packages/shared/src/orca-spooler/rfid-usage-job-identity'

describe('Spooler RFID usage identity', () => {
  it('extracts the source fields and converts missing and false values', () => {
    expect(
      rfidJobIdent({
        task_id: 12,
        subtask_id: 0,
        gcode_start_time: 1234,
        subtask_name: 'cube',
        gcode_file: 'prints/cube.gcode',
      }),
    ).toEqual({
      kind: 'ok',
      value: {
        task_id: '12',
        subtask_id: '',
        gcode_start_time: '1234',
        name: 'cube',
        file: 'prints/cube.gcode',
      },
    })
    expect(rfidJobIdent({ subtask_name: false, gcode_file: null })).toEqual({
      kind: 'ok',
      value: {
        task_id: '',
        subtask_id: '',
        gcode_start_time: '',
        name: '',
        file: '',
      },
    })
  })
  it('compares filenames and mutually known IDs without treating repeated names as enough', () => {
    const a = {
      task_id: '1',
      subtask_id: '2',
      gcode_start_time: '3',
      name: 'cube',
      file: 'cube.gcode',
    }
    expect(
      rfidSameJob(a, {
        task_id: '1',
        subtask_id: '2',
        gcode_start_time: '3',
        name: 'cube',
        file: 'cube.gcode',
      }),
    ).toEqual({ kind: 'ok', value: true })
    expect(
      rfidSameJob(a, {
        task_id: '4',
        subtask_id: '2',
        gcode_start_time: '3',
        name: 'cube',
        file: 'cube.gcode',
      }),
    ).toEqual({ kind: 'ok', value: false })
    expect(
      rfidSameJob(a, {
        task_id: '',
        subtask_id: '0',
        gcode_start_time: '3',
        name: 'cube',
        file: 'cube.gcode',
      }),
    ).toEqual({ kind: 'ok', value: true })
    expect(
      rfidSameJob(a, {
        task_id: '1',
        subtask_id: '2',
        gcode_start_time: '3',
        name: 'cube',
        file: 'other/cube.gcode',
      }),
    ).toEqual({ kind: 'ok', value: false })
    expect(rfidSameJob(null, a)).toEqual({ kind: 'ok', value: false })
  })
  it('leaves printer and source context to the caller and preserves the supplied end fields', () => {
    const ident = {
      task_id: '',
      subtask_id: '',
      gcode_start_time: '',
      name: 'cube',
      file: 'cube.gcode',
    }
    expect(rfidSameJob(ident, { ...ident })).toEqual({
      kind: 'ok',
      value: true,
    })
    expect(
      rfidEnded(
        {
          job: ident,
          printer: 'old',
          printer_id: 'old-id',
          source: 'old-source',
          pct: 40,
        },
        'new',
        'unknown',
        40,
        'new-id',
      ),
    ).toEqual({
      kind: 'ok',
      value: {
        job: {
          task_id: '',
          subtask_id: '',
          gcode_start_time: '',
          name: 'cube',
          file: 'cube.gcode',
        },
        printer: 'new',
        printer_id: 'new-id',
        source: 'old-source',
        result: 'unknown',
        pct: 40,
      },
    })
    expect(
      rfidEnded({ source: 'spoolman', pct: 20 }, 'printer', 'finished', 20),
    ).toEqual({
      kind: 'ok',
      value: {
        source: 'spoolman',
        printer: 'printer',
        printer_id: '',
        result: 'finished',
        pct: 100,
      },
    })
    expect(rfidEnded({}, 'printer', 'cancelled', 25)).toEqual({
      kind: 'ok',
      value: {
        printer: 'printer',
        printer_id: '',
        result: 'cancelled',
        pct: 25,
      },
    })
  })
  it('refuses malformed inputs and bounded input excess', () => {
    expect(rfidJobIdent(null)).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(rfidJobIdent({ task_id: [] })).toEqual({
      kind: 'refused',
      reason: 'invalid',
    })
    expect(rfidSameJob({}, {})).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(rfidEnded({}, 'printer', 'unknown', Infinity)).toEqual({
      kind: 'refused',
      reason: 'invalid',
    })
    expect(rfidJobIdent({ gcode_file: 'x'.repeat(4097) })).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
    expect(
      rfidSameJob(
        {
          task_id: '',
          subtask_id: '',
          gcode_start_time: '',
          name: 'x'.repeat(4096),
          file: '',
        },
        {
          task_id: '',
          subtask_id: '',
          gcode_start_time: '',
          name: 'x'.repeat(4096),
          file: '',
        },
      ),
    ).toEqual({ kind: 'ok', value: true })
  })
})
