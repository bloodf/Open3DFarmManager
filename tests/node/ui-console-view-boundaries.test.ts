// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CONSOLE_HISTORY_MAX,
  CONSOLE_SCROLLBACK_LINES,
  CONSOLE_SUGGESTION_MAX,
  appendEntries,
  isTemperatureChatter,
  lineProblem,
  loadHistory,
  saveHistory,
  suggestCommands,
  visibleEntries,
} from '../../apps/farm/app/components/printer-detail/console-view.ts'
import { renderFarmComponent } from '../helpers/render-farm-component.ts'

const NOT_SENDABLE =
  'Use uma única linha de até 256 caracteres ASCII imprimíveis.'

/** In-memory stand-in for the browser store, holding one raw value. */
const storedAs = (raw: string | null) => ({
  getItem: () => raw,
  setItem: () => {},
})

test('a line is sendable up to 256 characters and not one more', () => {
  assert.equal(lineProblem('G'.repeat(256)), undefined)
  assert.equal(lineProblem('G'.repeat(257)), NOT_SENDABLE)
  assert.equal(lineProblem('G'.repeat(1_000_000)), NOT_SENDABLE)
  // The limit applies to the line as typed, before any trimming.
  assert.equal(lineProblem(`G28${' '.repeat(254)}`), NOT_SENDABLE)
})

test('control and non-ASCII characters are refused wherever they appear', () => {
  const hostile = [
    '\0',
    '\t',
    '\n',
    '\r',
    '\x1b',
    '\x1f',
    '\x7f',
    ' ',
    ' ',
    '‮',
    'Ｇ',
    '\ud800',
  ]
  for (const character of hostile)
    for (const line of [
      `${character}G28`,
      `G28${character}M112`,
      `G28${character}`,
    ])
      assert.equal(lineProblem(line), NOT_SENDABLE, JSON.stringify(line))
  for (const blank of ['', ' ', '\t\r\n'])
    assert.equal(lineProblem(blank), 'Digite um comando.')
})

test('a damaged history of the wrong shape yields nothing', () => {
  for (const raw of [
    null,
    '',
    'null',
    'true',
    '42',
    '"G28"',
    '{"0":"G28","length":1}',
    '["G28"',
    '['.repeat(100_000),
  ])
    assert.deepEqual(
      loadHistory(storedAs(raw), 'printer-a'),
      [],
      String(raw).slice(0, 40),
    )
})

test('a tampered history restores only sendable lines, newest first to stay', () => {
  const valid = Array.from(
    { length: CONSOLE_HISTORY_MAX + 5 },
    (_, index) => `M117 ${index}`,
  )
  const invalid = [
    null,
    7,
    { line: 'M112' },
    ['M112'],
    '',
    '   ',
    'G28\nM112',
    'G28\u0000',
    'G'.repeat(257),
  ]
  const history = loadHistory(
    storedAs(JSON.stringify([...valid, ...invalid])),
    'printer-a',
  )
  // Rejected items are dropped before the bound, so they cost no valid slot.
  assert.deepEqual(history, valid.slice(5))
})

test('a full or blocked store never breaks the console', () => {
  let attempts = 0
  const full = {
    getItem: () => null,
    setItem: () => {
      attempts++
      throw new Error('QuotaExceededError')
    },
  }
  assert.doesNotThrow(() => saveHistory(full, 'printer-a', ['G28']))
  assert.equal(attempts, 1)
  assert.doesNotThrow(() => saveHistory(undefined, 'printer-a', ['G28']))
})

test('an oversized batch keeps the newest lines with unique, ordered ids', () => {
  const before = appendEntries([], 'command', ['G28'])
  const flood = Array.from({ length: 50_000 }, (_, index) => `line ${index}`)
  const after = appendEntries(before, 'response', flood)

  assert.equal(after.length, CONSOLE_SCROLLBACK_LINES)
  assert.deepEqual(
    after.map(({ text }) => text),
    flood.slice(-CONSOLE_SCROLLBACK_LINES),
  )
  assert.ok(
    after.every(
      (entry, index) => index === 0 || entry.id === after[index - 1]!.id + 1,
    ),
  )
  assert.deepEqual(before, [{ id: 1, kind: 'command', text: 'G28' }])

  const next = appendEntries(after, 'response', ['one more'])
  assert.equal(next.at(-1)!.id, after.at(-1)!.id + 1)
  assert.equal(next[0]!.text, after[1]!.text)
})

const COMMAND_LOOKING = [
  'M112',
  '> FIRMWARE_RESTART',
  'SET_PIN PIN=beeper VALUE=1',
  '!! M112 shutdown',
  '\x1b[2J\x1b[31mG28',
  'G28\u0000M112',
  '{"method":"printer.emergency_stop"}',
  '<button type="submit">M112</button>',
  '<img src=x onerror="alert(1)">',
  '{{ constructor }}',
]

test('command-looking output stays a verbatim response', () => {
  const entries = appendEntries([], 'response', COMMAND_LOOKING)
  assert.deepEqual(
    entries.map(({ kind, text }) => ({ kind, text })),
    COMMAND_LOOKING.map((text) => ({ kind: 'response', text })),
  )
  assert.deepEqual(visibleEntries(entries, true), entries)
})

test('only the entry kind exempts a line from the temperature filter', () => {
  const text = '> M105 T:25.0 /0.0'
  const entries = appendEntries(
    appendEntries([], 'response', [text]),
    'command',
    [text],
  )
  assert.deepEqual(
    visibleEntries(entries, true).map(({ kind }) => kind),
    ['command'],
  )
})

test('oversized lines are classified without being altered', () => {
  const noise = [
    'T'.repeat(100_000),
    `T:${' '.repeat(100_000)}`,
    `T:${'9'.repeat(100_000)}`,
    ' T0:1'.repeat(20_000),
  ]
  for (const text of noise) assert.equal(isTemperatureChatter(text), false)
  const entries = appendEntries([], 'response', noise)
  assert.deepEqual(visibleEntries(entries, true), entries)
  assert.equal(isTemperatureChatter(`${'x '.repeat(50_000)}T:1 /2`), true)
})

test('an oversized command list yields a bounded set of suggestions', () => {
  const commands = Array.from({ length: 10_000 }, (_, index) => `M${index}`)
  assert.deepEqual(
    suggestCommands('m', commands),
    commands.slice(0, CONSOLE_SUGGESTION_MAX),
  )
  assert.deepEqual(suggestCommands('M'.repeat(100_000), commands), [])
})

test('the console renders hostile output as text and sends nothing', async () => {
  const sent: string[] = []
  const props = {
    advertised: true,
    canCommand: true,
    printerKey: 'printer-a',
    onSendLine: (line: string) => sent.push(line),
  }
  const file = '../printer-detail/ConsolePanel.vue'
  const empty = await renderFarmComponent(file, props)
  const html = await renderFarmComponent(file, {
    ...props,
    responses: [{ seq: 1, lines: COMMAND_LOOKING }],
  })
  const count = (source: string, pattern: RegExp) =>
    source.match(pattern)?.length ?? 0

  assert.deepEqual(sent, [])
  // Output adds no control, image or command entry to the page.
  for (const element of [/<button\b/g, /<img\b/g, /<input\b/g, /<form\b/g])
    assert.equal(count(html, element), count(empty, element), String(element))
  assert.equal(count(html, /class="console__command"/g), 0)
  assert.equal(
    count(html, /class="console__response"/g),
    COMMAND_LOOKING.length,
  )
  assert.ok(
    html.includes('&lt;button type=&quot;submit&quot;&gt;M112&lt;/button&gt;'),
  )
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'))
  assert.ok(html.includes('{{ constructor }}'))
})
