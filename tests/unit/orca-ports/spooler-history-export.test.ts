// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030:plugin/spooler/stats.py
// Synthetic literal fixtures for the source behaviour; modified 2026-12-04.
import { describe, expect, test } from 'vitest'
import {
  csv_cell,
  export_history,
  is_calibration,
  type LocalClock,
} from '../../../packages/shared/src/orca-spooler/spooler-history-export.ts'

/** A fixed UTC-3 wall clock, so no result depends on the machine's zone. */
const clock: LocalClock = {
  localtime(seconds) {
    const d = new Date((seconds - 3 * 3600) * 1000)
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    }
  },
  year_start: (year) => Date.UTC(year, 0, 1, 3) / 1000,
}

/** 2026-05-28 17:26:40 on that clock. */
const NOW = 1780000000

const HEADER =
  '\ufeffDate,Print,Printer,Result,Progress %,Spool ID,Spool,Material,Colour,' +
  'Grams,Cost,Waste Support g,Waste Purge g,Calibration\r\n'

function run(history: unknown, period: unknown = 'all', url: string = '') {
  return export_history(period, {
    history,
    spoolman_url: url,
    now: NOW,
    clock,
  })
}

/** The data lines of an export, after checking the header. */
function body(history: unknown, period?: unknown, url?: string): string {
  const { content } = run(history, period, url)
  expect(content.startsWith(HEADER)).toBe(true)
  return content.slice(HEADER.length)
}

/** The names that survive a period or origin filter. */
function names(history: unknown, period?: unknown, url?: string): string[] {
  return body(history, period, url)
    .split('\r\n')
    .filter(Boolean)
    .map((line) => line.split(',')[1]!)
}

const row = { spool: 1, grams: 2.5 }

describe('csv_cell', () => {
  test.each(['=', '+', '-', '@', '\t', '\r'])(
    'neutralises text starting with %j',
    (start) => {
      expect(csv_cell(`${start}1`)).toBe(`'${start}1`)
      expect(csv_cell(start)).toBe(`'${start}`)
    },
  )

  test('leaves other text and non-text values unchanged', () => {
    for (const value of ['', 'a=1', ' =1', '\n=1', "'=1", '＝1'])
      expect(csv_cell(value)).toBe(value)
    for (const value of [-5, 0, true, null, undefined])
      expect(csv_cell(value)).toBe(value)
    const list = ['=1']
    expect(csv_cell(list)).toBe(list)
  })
})

describe('is_calibration', () => {
  test.each([
    'Calibration cube',
    'RECALIBRATE',
    'flowrate',
    'Flow_-  Rate pass 1',
    'pressure advance',
    'PA line',
    'pa-pattern',
    'x PA_tower.gcode',
    'pa test',
    'temp tower',
    'Temperature_Tower_PLA',
    'retraction test',
    'retraction-tower',
    'Max Volumetric speed',
    'MVS',
    'my-vfa.3mf',
    'Input shaping',
    'junction deviation',
    'Cornering test',
    'CALİB', // Python's case-insensitive i also matches İ and ı
    'calıb',
    'flow\u001crate',
  ])('recognises %j', (name) => {
    expect(is_calibration(name)).toBe(true)
  })

  test.each([
    'Benchy',
    '',
    'flow.rate',
    'flow\ufeffrate',
    'spa test',
    'pa testing',
    'Épa test', // a Unicode letter is part of the word
    'pa testé',
    'mvs_2',
    'avfa',
    'temp',
    'retraction',
    'cornering',
  ])('rejects %j', (name) => {
    expect(is_calibration(name)).toBe(false)
  })

  test('is false for anything but text', () => {
    for (const value of [null, undefined, 1, ['calib'], { name: 'calib' }])
      expect(is_calibration(value)).toBe(false)
  })
})

describe('export_history', () => {
  test('returns a write intent with a header-only file for no history', () => {
    for (const history of [[], null, undefined, {}, 'broken'])
      expect(run(history)).toEqual({
        kind: 'write_history_export',
        folder: 'exports',
        filename: 'history-20260528-1726.csv',
        content: HEADER,
      })
  })

  test('writes one line per row with local time, grams and waste', () => {
    const history = [
      {
        time: NOW - 3600,
        name: 'Benchy, "v2"',
        printer: 'U1',
        result: 'completed',
        pct: 0,
        rows: [
          {
            spool: 7,
            grams: 12.25,
            label: 'PLA Preto',
            material: 'PLA',
            colour: '000000',
            cost: 5,
            ws: 0.5,
            wp: 0,
          },
          { spool: 8, grams: 4.5, cost: null },
        ],
      },
    ]
    expect(body(history)).toBe(
      '2026-05-28T16:26:40,"Benchy, ""v2""",U1,completed,0,7,PLA Preto,PLA,000000,12.25,5.0,6.12,0.0,\r\n' +
        '2026-05-28T16:26:40,"Benchy, ""v2""",U1,completed,0,8,,,,4.5,,,,\r\n',
    )
  })

  test('neutralises every text column but not numbers', () => {
    const history = [
      {
        time: NOW,
        name: '=HYPERLINK("x")',
        printer: '+p',
        result: '@r',
        pct: '-1',
        rows: [
          {
            spool: '=2',
            grams: -1.5,
            label: '\tl',
            material: '\rm',
            colour: '-c',
            cost: -0.25,
            ws: 0.5,
            wp: 0.5,
          },
        ],
      },
    ]
    expect(body(history)).toBe(
      '2026-05-28T17:26:40,"\'=HYPERLINK(""x"")",\'+p,\'@r,\'-1,\'=2,\'\tl,"\'\rm",\'-c,-1.5,-0.25,-0.75,-0.75,\r\n',
    )
    expect(body([{ time: NOW, rows: [{ ...row, cost: '=c' }] }])).toContain(
      ",2.5,'=c,",
    )
  })

  test('never lets a list or object become a formula cell', () => {
    const history = [
      { time: NOW, name: ['=1'], printer: { a: '=1' }, rows: [row] },
    ]
    expect(body(history)).toBe(
      '2026-05-28T17:26:40,"[""=1""]","{""a"":""=1""}",,,1,,,,2.5,,,,\r\n',
    )
  })

  test('blanks Python-falsy text and keeps a zero or false number', () => {
    const history = [
      {
        time: NOW,
        name: [],
        printer: 0,
        result: false,
        pct: null,
        rows: [{ spool: null, grams: true, label: {}, cost: 0 }],
      },
    ]
    expect(body(history)).toBe('2026-05-28T17:26:40,,,,,,,,,True,0.0,,,\r\n')
  })

  test('rounds waste grams half to even and needs both fractions', () => {
    const waste = (r: object) =>
      body([{ time: NOW, rows: [{ spool: 1, ...r }] }])
        .trimEnd()
        .split(',')
        .slice(11, 13)
    expect(waste({ grams: 0.25, ws: 0.5, wp: 1.5 })).toEqual(['0.12', '0.38'])
    expect(waste({ grams: 2.675, ws: 1, wp: 2 })).toEqual(['2.67', '5.35'])
    expect(waste({ grams: 10, ws: 0.3 })).toEqual(['', ''])
    expect(waste({ grams: 10, ws: 0.3, wp: '0.1' })).toEqual(['', ''])
  })

  test('marks a calibration print and leaves its waste blank', () => {
    const history = [
      {
        time: NOW,
        name: 'PA tower',
        rows: [{ ...row, ws: 0.5, wp: 0.5 }],
      },
    ]
    expect(body(history)).toBe(
      '2026-05-28T17:26:40,PA tower,,,,1,,,,2.5,,,,yes\r\n',
    )
  })

  test('drops unreadable entries and rows as the source does', () => {
    const history = [
      null,
      'x',
      { name: 'no rows' },
      { time: NOW, name: 'bad rows', rows: 'x' },
      {
        time: NOW,
        name: 'kept',
        rows: [null, { grams: 1 }, { spool: 1 }, { spool: 1, grams: '3' }, row],
      },
    ]
    expect(body(history)).toBe('2026-05-28T17:26:40,kept,,,,1,,,,2.5,,,,\r\n')
  })

  test.each([
    ['30', 30],
    [30, 30],
    ['90', 90],
    ['week', 30],
    [null, 30],
    ['toString', 30],
  ])('period %j includes exactly the last %i days', (period, days) => {
    const start = NOW - days * 86400
    const history = [
      { time: start - 1, name: 'before', rows: [row] },
      { time: start, name: 'edge', rows: [row] },
    ]
    expect(names(history, period)).toEqual(['edge'])
  })

  test('year starts at local 1 January and all keeps untimed entries', () => {
    const history = [
      { time: 1767236399, name: 'last-year', rows: [row] },
      { time: 1767236400, name: 'new-year', rows: [row] },
      { name: 'untimed', rows: [row] },
      { time: -1, name: 'negative', rows: [row] },
    ]
    expect(names(history, 'year')).toEqual(['new-year'])
    expect(names(history, 'all')).toEqual(['last-year', 'new-year', 'untimed'])
    expect(body(history, 'all')).toContain('1969-12-31T21:00:00,untimed,')
  })

  test('keeps only this Spoolman and entries without an origin', () => {
    const history = [
      { time: NOW, name: 'same', origin: ' http://a.test// ', rows: [row] },
      { time: NOW, name: 'other', origin: 'http://b.test', rows: [row] },
      { time: NOW, name: 'unknown', rows: [row] },
      { time: NOW, name: 'blank', origin: '', rows: [row] },
    ]
    expect(names(history, 'all', 'http://a.test/')).toEqual([
      'same',
      'unknown',
      'blank',
    ])
    expect(names(history, 'all', '')).toEqual(['unknown', 'blank'])
  })

  test('fails instead of guessing at a non-numeric time or origin', () => {
    expect(() => run([{ time: 'yesterday', rows: [row] }])).toThrow(TypeError)
    expect(() => run([{ origin: 5, rows: [row] }])).toThrow(TypeError)
  })

  test('does not change the history it was given', () => {
    const history = [{ time: NOW, rows: [{ ...row, ws: 0.5 }] }]
    const before = structuredClone(history)
    run(history)
    expect(history).toEqual(before)
  })
})
