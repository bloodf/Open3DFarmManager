// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure view logic: rows arrive as JSON, so the declared types are not a guarantee.
import { describe, expect, test } from 'vitest'
import {
  jobHistoryRow,
  type JobHistoryItem,
} from '../../apps/farm/app/utils/job-history-view.ts'

const endedAt = Date.UTC(2026, 10, 19, 12)
const job = (extra: Record<string, unknown> = {}): JobHistoryItem => ({
  id: '1',
  printerKey: 'printer-a',
  outcome: 'completed',
  filename: 'peca.gcode',
  printDurationSeconds: 3660,
  endedAt,
  ...extra,
})
const row = (extra: Record<string, unknown> = {}) => jobHistoryRow(job(extra))

describe('outcome', () => {
  test('reported outcomes keep their labels', () => {
    expect(row().outcome).toBe('Concluído')
    expect(row({ outcome: 'cancelled' }).outcome).toBe('Cancelado')
    expect(row({ outcome: 'failed' }).outcome).toBe('Falhou')
  })

  test.each([
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    '__proto__',
    'prototype',
  ])('a state named %s inherits no label', (outcome) => {
    expect(row({ outcome }).outcome).toBe('Não informado')
  })

  test.each([
    undefined,
    null,
    '',
    '   ',
    'paused',
    'in_progress',
    'Completed',
    'completed ',
    7,
    Number.NaN,
    true,
    {},
    ['completed'],
  ])('a malformed outcome %j is unknown, never completed', (outcome) => {
    expect(row({ outcome }).outcome).toBe('Não informado')
  })

  test('full progress does not stand in for a missing outcome', () => {
    const shown = row({ outcome: undefined, progress: 1 })
    expect(shown.outcome).toBe('Não informado')
    expect(shown).not.toHaveProperty('progress')
  })
})

describe('end time', () => {
  test('a recorded end is shown', () => {
    expect(row().endedAt).toContain('19/11/2026')
  })

  test.each([
    undefined,
    null,
    Number.NaN,
    Infinity,
    -Infinity,
    -1,
    9e15,
    Number.MAX_SAFE_INTEGER,
    true,
    false,
    '',
    '5',
    '2026-11-19T12:00:00Z',
    [],
  ])('a malformed end %s is unknown, never a date', (value) => {
    expect(row({ endedAt: value }).endedAt).toBe('Não informada')
  })
})

describe('duration', () => {
  test.each([undefined, null, Number.NaN, Infinity, -Infinity, -1, '60'])(
    'a malformed duration %s is unknown',
    (value) => {
      expect(
        row({ printDurationSeconds: value, totalDurationSeconds: value })
          .duration,
      ).toBe('Não informada')
    },
  )

  test('a real zero is kept', () => {
    expect(row({ printDurationSeconds: 0 }).duration).toBe('0 h 0 min')
  })
})

test('a wholly malformed record renders only text', () => {
  const shown = row({
    outcome: '__proto__',
    endedAt: null,
    filename: null,
    printDurationSeconds: Number.NaN,
  })
  expect(shown).toEqual({
    id: '1',
    printerKey: 'printer-a',
    outcome: 'Não informado',
    filename: 'Arquivo desconhecido',
    endedAt: 'Não informada',
    duration: 'Não informada',
    library: 'Fora da biblioteca',
  })
})
