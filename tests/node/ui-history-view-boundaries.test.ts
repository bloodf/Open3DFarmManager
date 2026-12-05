// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HISTORY_MAX_ROWS,
  durationText,
  mergeHistory,
  moonrakerOutcomeLabel,
  type HistoryRow,
  type PrinterHistoryJob,
} from '../../apps/farm/app/components/printer-detail/history-view.ts'
import type { JobHistoryItem } from '../../apps/farm/app/utils/job-history-view.ts'

const start = Date.UTC(2026, 10, 19, 12)
const end = start + 1_800_000
const printerJob = (
  extra: Record<string, unknown> = {},
): PrinterHistoryJob => ({
  id: 'p1',
  file: 'peca.gcode',
  state: 'completed',
  startedAtMs: start,
  durationSeconds: 1800,
  ...extra,
})
const openfarmJob = (extra: Record<string, unknown> = {}): JobHistoryItem => ({
  id: 'of-1',
  printerKey: 'printer-a',
  outcome: 'completed',
  filename: 'peca.gcode',
  printDurationSeconds: 1700,
  librarySha256: 'a'.repeat(64),
  endedAt: end,
  ...extra,
})
const only = (rows: HistoryRow[]): HistoryRow => {
  assert.equal(rows.length, 1)
  return rows[0]!
}
const assertUnknownEnd = (row: HistoryRow, label: string) => {
  assert.equal(row.ended, 'Não informada', label)
  assert.equal(row.endedAtMs, 0, label)
}
const assertNoNaN = (rows: HistoryRow[]) => {
  for (const row of rows)
    for (const value of Object.values(row)) {
      assert.ok(['string', 'number'].includes(typeof value), String(value))
      assert.doesNotMatch(String(value), /NaN|Invalid|undefined|null/)
    }
}

// The Connector sends 0 for a missing `start_time`.
const badStarts = [0, -1, Number.NaN, Infinity, undefined, null, '5', 9e15]
const badDurations = [-1, Number.NaN, Infinity, undefined, null, '60']
const badEnds = [0, -1, Number.NaN, Infinity, undefined, null, '5', 9e15]

test('a printer job without a usable start has no completion time', () => {
  for (const startedAtMs of badStarts) {
    const rows = mergeHistory([printerJob({ startedAtMs })], [])
    assertUnknownEnd(only(rows), String(startedAtMs))
    assert.equal(rows[0]?.duration, '30 min')
    assertNoNaN(rows)
  }
})

test('a printer job without a usable duration has no completion time', () => {
  for (const durationSeconds of badDurations) {
    const rows = mergeHistory([printerJob({ durationSeconds })], [])
    assertUnknownEnd(only(rows), String(durationSeconds))
    assert.equal(rows[0]?.duration, 'Não informada')
    assertNoNaN(rows)
  }
})

test('a printer job with an unknown end is not linked to an OpenFarm job', () => {
  const rows = mergeHistory(
    [printerJob({ startedAtMs: 0, durationSeconds: 60 })],
    [openfarmJob({ endedAt: 60_000 })],
  )
  assert.equal(rows.length, 2)
  const printer = rows.find((row) => row.key === 'moonraker:p1')!
  assert.equal(printer.source, 'moonraker')
  assert.equal(printer.librarySha256, undefined)
  assert.equal(printer.openfarmJobId, undefined)
})

test('a job in progress has no completion and takes no finished record', () => {
  const rows = mergeHistory(
    [printerJob({ state: 'in_progress' })],
    [openfarmJob()],
  )
  assert.equal(rows.length, 2)
  const running = rows.find((row) => row.key === 'moonraker:p1')!
  assert.equal(running.outcome, 'Em andamento')
  assert.equal(running.ended, 'Não informada')
  assert.equal(running.duration, '30 min')
  assert.equal(running.source, 'moonraker')
  assert.equal(running.librarySha256, undefined)
  assert.equal(running.openfarmJobId, undefined)
  const finished = rows.find((row) => row.key === 'openfarm:of-1')!
  assert.equal(finished.outcome, 'Concluído')
  assert.notEqual(finished.ended, 'Não informada')
})

test('a job in progress keeps its place among newer and older jobs', () => {
  const rows = mergeHistory(
    [
      printerJob({ id: 'old', startedAtMs: start - 86_400_000 }),
      printerJob({ id: 'run', state: 'in_progress' }),
    ],
    [],
  )
  assert.deepEqual(
    rows.map((row) => row.key),
    ['moonraker:run', 'moonraker:old'],
  )
})

test('a missing status is unknown, never a result', () => {
  for (const state of ['', '   ', undefined, null, 7]) {
    assert.equal(moonrakerOutcomeLabel(state as string), 'Não informado')
    const row = only(mergeHistory([printerJob({ state })], []))
    assert.equal(row.outcome, 'Não informado', String(state))
  }
})

test('statuses named like object members stay text and are not success', () => {
  for (const state of ['constructor', 'toString', '__proto__', 'valueOf'])
    assert.equal(moonrakerOutcomeLabel(state), 'Falhou', state)
})

test('reported statuses keep their labels', () => {
  assert.equal(moonrakerOutcomeLabel('completed'), 'Concluído')
  assert.equal(moonrakerOutcomeLabel('cancelled'), 'Cancelado')
  assert.equal(moonrakerOutcomeLabel('in_progress'), 'Em andamento')
  for (const state of ['error', 'klippy_shutdown', 'interrupted'])
    assert.equal(moonrakerOutcomeLabel(state), 'Falhou', state)
})

test('an OpenFarm job with a malformed outcome renders unknown', () => {
  for (const outcome of [undefined, null, '', 'paused', 'toString', 7]) {
    const rows = mergeHistory([], [openfarmJob({ outcome })])
    assert.equal(only(rows).outcome, 'Não informado', String(outcome))
    assertNoNaN(rows)
  }
})

test('an OpenFarm job with a malformed end has no completion time', () => {
  for (const endedAt of badEnds) {
    const rows = mergeHistory([], [openfarmJob({ endedAt })])
    assertUnknownEnd(only(rows), String(endedAt))
    assertNoNaN(rows)
  }
})

test('rows with unknown ends sort last and do not disturb known order', () => {
  const rows = mergeHistory(
    [
      printerJob({ id: 'older', startedAtMs: start - 86_400_000 }),
      printerJob({ id: 'nan', startedAtMs: Number.NaN }),
      printerJob({ id: 'newer', file: 'outra.gcode' }),
    ],
    [
      openfarmJob({ id: 'huge', filename: 'a.gcode', endedAt: 9e15 }),
      openfarmJob({ id: 'mid', filename: 'b.gcode', endedAt: start }),
    ],
  )
  assert.deepEqual(
    rows.map((row) => row.key),
    [
      'moonraker:newer',
      'openfarm:mid',
      'moonraker:older',
      'moonraker:nan',
      'openfarm:huge',
    ],
  )
})

test('unusable ends cannot push dated jobs past the row ceiling', () => {
  const undated = Array.from({ length: HISTORY_MAX_ROWS }, (_, i) =>
    openfarmJob({ id: `u${i}`, endedAt: 9e15 }),
  )
  const rows = mergeHistory([printerJob({ file: 'datada.gcode' })], undated)
  assert.equal(rows.length, HISTORY_MAX_ROWS)
  assert.equal(rows[0]?.key, 'moonraker:p1')
})

test('missing or empty file names are named unknown', () => {
  for (const filename of [undefined, null, '']) {
    const row = only(mergeHistory([], [openfarmJob({ filename })]))
    assert.equal(row.filename, 'Arquivo desconhecido', String(filename))
  }
  const rows = mergeHistory(
    [printerJob({ file: '' })],
    [openfarmJob({ filename: '' })],
  )
  assert.deepEqual(
    rows.map((row) => [row.filename, row.source]),
    [
      ['Arquivo desconhecido', 'moonraker'],
      ['Arquivo desconhecido', 'openfarm'],
    ],
  )
})

test('missing OpenFarm durations are unknown and a real zero is kept', () => {
  const missing = only(
    mergeHistory([], [openfarmJob({ printDurationSeconds: undefined })]),
  )
  assert.equal(missing.duration, 'Não informada')
  const total = only(
    mergeHistory(
      [],
      [openfarmJob({ printDurationSeconds: null, totalDurationSeconds: 90 })],
    ),
  )
  assert.equal(total.duration, '1 min')
  assert.equal(durationText(0), '0 s')
  assert.equal(durationText(null as unknown as number), 'Não informada')
})

test('a cancelled job that ran for zero seconds still has its end', () => {
  const row = only(
    mergeHistory(
      [printerJob({ state: 'cancelled', durationSeconds: 0 })],
      [openfarmJob({ outcome: 'cancelled', endedAt: start })],
    ),
  )
  assert.equal(row.endedAtMs, start)
  assert.notEqual(row.ended, 'Não informada')
  assert.equal(row.source, 'both')
})

test('filament belongs to the reported OpenFarm record for each history source', () => {
  for (const outcome of ['failed', 'cancelled']) {
    const reported = openfarmJob({
      outcome,
      filamentUsage: [
        { tool: 'unknown', millimetres: 1234.5 },
        { tool: 't1', grams: 3.5 },
      ],
    })
    assert.equal(
      only(mergeHistory([printerJob()], [reported])).filament,
      'Filamento registrado: 1,2 m · 3,5 g',
    )
    assert.equal(
      only(mergeHistory([], [reported])).filament,
      'Filamento registrado: 1,2 m · 3,5 g',
    )
  }
  assert.equal(
    only(mergeHistory([printerJob()], [])).filament,
    'Sem registro no OpenFarm',
  )
  assert.equal(
    only(
      mergeHistory(
        [],
        [
          openfarmJob({
            filamentUsage: [{ tool: 'unknown', millimetres: 0, grams: 0 }],
          }),
        ],
      ),
    ).filament,
    'Filamento registrado: 0 m · 0 g',
  )
  assert.equal(
    only(
      mergeHistory(
        [],
        [openfarmJob({ filamentUsage: [{ tool: 'unknown', grams: 3.5 }] })],
      ),
    ).filament,
    'Filamento registrado: 3,5 g',
  )
  assert.equal(
    only(
      mergeHistory(
        [],
        [
          openfarmJob({
            filamentUsage: [
              { tool: 'unknown', grams: -1, millimetres: Infinity },
            ],
          }),
        ],
      ),
    ).filament,
    'Não informado',
  )
})
