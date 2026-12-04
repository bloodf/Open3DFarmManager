import { describe, expect, it, vi } from 'vitest'
import { GCODE_LINE_MAX_BYTES } from '../../packages/farm-protocol/src/control-actions.ts'
import { PrinterDetailStreamQueryResponse } from '../../packages/farm-protocol/src/printer-detail.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  CONSOLE_RATE_PER_MINUTE,
  ConsoleRefusal,
  consoleAllowedWhenStopped,
  consoleQueryWire,
  consoleSupported,
  parseConsoleState,
  parseGcodeHelp,
  refuseConsole,
  takeConsoleRate,
  type ConsoleRefusalCode,
  type ConsoleState,
} from '../../packages/connector/src/moonraker/control-console.ts'

// Pure functions only: no socket is opened and no command is ever sent.

function refusalOf(run: () => unknown): ConsoleRefusal {
  try {
    run()
  } catch (error) {
    if (error instanceof ConsoleRefusal) return error
    throw error
  }
  throw new Error('Expected a console refusal')
}

const stopped: ConsoleState = { ready: true, printState: 'standby' }
const printing: ConsoleState = { ready: true, printState: 'printing' }

const reply = () => ({
  eventtime: 1,
  status: {
    webhooks: { state: 'ready' },
    print_stats: { state: 'standby' },
  },
})

describe('console state replies', () => {
  it('asks only for the two fields it decides on', () => {
    expect(JSON.parse(consoleQueryWire(11))).toEqual({
      jsonrpc: '2.0',
      id: 11,
      method: 'printer.objects.query',
      params: { objects: { webhooks: ['state'], print_stats: ['state'] } },
    })
  })

  it('returns an immutable state for a well-formed reply', () => {
    const state = parseConsoleState(reply())
    expect(state).toEqual(stopped)
    expect(Object.isFrozen(state)).toBe(true)
  })

  const { status } = reply()
  it.each<[string, unknown]>([
    ['a failed request', undefined],
    ['null', null],
    ['a string', 'ready'],
    ['an array', [reply()]],
    ['a Moonraker error body', { error: { code: 400, message: 'busy' } }],
    ['a JSON-RPC envelope', { jsonrpc: '2.0', id: 11, result: reply() }],
    ['a reply with an extra error', { ...reply(), error: { code: 1 } }],
    ['no eventtime', { status }],
    ['a negative eventtime', { eventtime: -1, status }],
    ['a non-finite eventtime', { eventtime: Number.NaN, status }],
    ['a text eventtime', { eventtime: '1', status }],
    ['no webhooks', { eventtime: 1, status: { ...status, webhooks: {} } }],
    ['no print_stats', { eventtime: 1, status: { webhooks: status.webhooks } }],
    [
      'an unknown webhooks state',
      { eventtime: 1, status: { ...status, webhooks: { state: 'READY' } } },
    ],
    [
      'an unknown print state',
      { eventtime: 1, status: { ...status, print_stats: { state: 'idle' } } },
    ],
    [
      'an unrequested object',
      { eventtime: 1, status: { ...status, toolhead: {} } },
    ],
  ])('treats %s as unknown state', (_name, result) => {
    const refusal = refusalOf(() => parseConsoleState(result))
    expect(refusal.code).toBe('unknown-state')
    expect(refusal.refusal).toBe('state')
  })
})

describe('refusals reaching the dispatcher', () => {
  it('lets the console only where the printer advertises webhooks', () => {
    expect(consoleSupported(['webhooks'])).toBe(true)
    for (const objects of [undefined, [], ['print_stats'], ['Webhooks']])
      expect(consoleSupported(objects)).toBe(false)
  })

  it.each<[ConsoleRefusalCode, DriverRefusalError['refusal'], string]>([
    ['invalid', 'invalid-command', 'Linha de G-code inválida.'],
    ['disabled', 'unsupported-action', 'Console de G-code desativado.'],
    [
      'unsupported',
      'unsupported-action',
      'Console de G-code indisponível para esta impressora.',
    ],
    [
      'unknown-state',
      'state',
      'Não foi possível confirmar o estado da impressora.',
    ],
    [
      'not-allowed',
      'invalid-command',
      'Comando de G-code não permitido ou não reconhecido.',
    ],
    ['rate', 'state', 'Limite de comandos do console atingido.'],
    ['unhomed', 'state', 'Eixo não referenciado.'],
    ['limit', 'invalid-command', 'Comando excede os limites de segurança.'],
  ])('types %s as a not-sent %s refusal', (code, reason, message) => {
    const error = new ConsoleRefusal(code)
    expect(error).toBeInstanceOf(DriverRefusalError)
    expect(error).toMatchObject({
      name: 'ConsoleRefusal',
      code,
      refusal: reason,
      message,
    })
  })

  it('judges the arguments before the printer state', () => {
    for (const args of [
      null,
      undefined,
      'G28',
      ['G28'],
      {},
      { line: 'G28', force: true },
      { line: 'x'.repeat(GCODE_LINE_MAX_BYTES + 1) },
    ]) {
      const run = () =>
        refuseConsole(args as Record<string, unknown>, undefined)
      expect(refusalOf(run).code).toBe('invalid')
    }
    for (const state of [undefined, { ...stopped, ready: false }])
      expect(refusalOf(() => refuseConsole({ line: 'M105' }, state)).code).toBe(
        'unknown-state',
      )
  })

  it('admits a caller-classified line only on a literal true', () => {
    expect(refuseConsole({ line: 'T1' }, stopped, undefined, () => true)).toBe(
      'T1',
    )
    for (const answer of [false, undefined, 1, 'yes', Promise.resolve(true)]) {
      const classified = vi.fn(() => answer as boolean)
      expect(consoleAllowedWhenStopped('T1', undefined, classified)).toBe(false)
      expect(classified).toHaveBeenCalledTimes(1)
    }
  })

  it('never consults the classifier for an active or refused line', () => {
    const classified = vi.fn(() => true)
    expect(
      refusalOf(() =>
        refuseConsole({ line: 'T1' }, printing, undefined, classified),
      ).code,
    ).toBe('not-allowed')
    expect(
      refusalOf(() =>
        refuseConsole({ line: 'T1' }, stopped, ['T1'], classified),
      ).code,
    ).toBe('not-allowed')
    expect(
      consoleAllowedWhenStopped('SAVE_CONFIG', undefined, classified),
    ).toBe(false)
    expect(consoleAllowedWhenStopped('T1;M112', undefined, classified)).toBe(
      false,
    )
    expect(classified).not.toHaveBeenCalled()
  })

  it('propagates a classifier failure unchanged, without a second try', () => {
    const failure = new Error('classifier failed')
    const classified = vi.fn(() => {
      throw failure
    })
    expect(() =>
      refuseConsole({ line: 'T1' }, stopped, undefined, classified),
    ).toThrow(failure)
    expect(classified).toHaveBeenCalledTimes(1)
  })
})

describe('console rate window', () => {
  const fill = (binding: object, atMs: number) => {
    for (let i = 0; i < CONSOLE_RATE_PER_MINUTE; i++)
      takeConsoleRate(binding, atMs)
  }

  it('frees a slot exactly one minute later and not before', () => {
    const binding = {}
    fill(binding, 1_000)
    expect(refusalOf(() => takeConsoleRate(binding, 60_999)).code).toBe('rate')
    expect(() => takeConsoleRate(binding, 61_000)).not.toThrow()
  })

  it('does not count refused attempts against the window', () => {
    const binding = {}
    fill(binding, 0)
    for (let at = 1; at < 100; at++)
      expect(refusalOf(() => takeConsoleRate(binding, at * 100)).code).toBe(
        'rate',
      )
    expect(() => fill(binding, 60_000)).not.toThrow()
  })

  it.each([Number.NaN, Infinity, -Infinity])(
    'refuses a %s clock without forgetting accepted sends',
    (nowMs) => {
      const binding = {}
      fill(binding, 1_000)
      for (const at of [nowMs, 1_001])
        expect(refusalOf(() => takeConsoleRate(binding, at)).code).toBe('rate')
    },
  )

  it('fails closed when the clock steps backwards', () => {
    const binding = {}
    fill(binding, 100_000)
    expect(refusalOf(() => takeConsoleRate(binding, 50_000)).code).toBe('rate')
    // The step back must not have discarded the sends still in the window.
    expect(refusalOf(() => takeConsoleRate(binding, 100_001)).code).toBe('rate')
    expect(() => takeConsoleRate(binding, 160_000)).not.toThrow()
  })
})

describe('gcode help replies', () => {
  it.each<[string, unknown]>([
    ['a failed request', undefined],
    ['null', null],
    ['text', 'G28'],
    ['a number', 28],
    ['a list', ['G28']],
    ['an empty object', {}],
  ])('suggests nothing for %s', (_name, result) => {
    expect(parseGcodeHelp(result)).toEqual([])
  })

  it('stays inside the detail stream bounds for an oversized reply', () => {
    const longest = `A${'a'.repeat(63)}`
    const names = parseGcodeHelp(
      Object.fromEntries([
        ...Array.from({ length: 600 }, (_, i) => [`CMD_${1000 + i}`, 'help']),
        [longest, 'help'],
        [`${longest}a`, 'help'],
        ['1BAD', 'help'],
        ['_BAD', 'help'],
        ['G28\n', 'help'],
      ]),
    )
    expect(names).toHaveLength(512)
    expect(names[0]).toBe(longest)
    expect(names.slice(1, 3)).toEqual(['CMD_1000', 'CMD_1001'])
    expect(
      PrinterDetailStreamQueryResponse.safeParse({
        v: 1,
        t: 'query.response',
        printerKey: 'printer-a',
        requestId: 'q1',
        kind: 'gcode-help',
        data: names,
      }).success,
    ).toBe(true)
  })
})
