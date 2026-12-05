import { expect, test } from 'vitest'
import fixture from '../fixtures/moonraker/printing.json'
import { MOONRAKER_CANCELLED_STATUS } from '../../packages/farm-protocol/src/control-actions.ts'
import {
  parseMoonrakerSnapshot,
  parseMoonrakerServerInfo,
  MoonrakerReadError,
} from '../../packages/connector/src/moonraker/parse.ts'
const context = { printerKey: 'sim-1', observedAt: 1_800_000_000_000 }
const wire = JSON.stringify(fixture)
function snapshot(overrides: Record<string, unknown>) {
  return JSON.stringify({
    result: {
      ...fixture.result,
      status: { ...fixture.result.status, ...overrides },
    },
  })
}

test('synthetic complete snapshot projects only supported fields with the local observation clock', () => {
  expect(parseMoonrakerSnapshot(wire, context)).toEqual({
    sourceEventtime: 42.5,
    printer: {
      ...context,
      state: 'printing',
      progress: 0.25,
      filename: 'synthetic-test.gcode',
      printDuration: 120,
      estimatedRemainingSeconds: 360,
    },
  })
  expect(JSON.stringify(parseMoonrakerSnapshot(wire, context))).toContain(
    '"filename":"synthetic-test.gcode"',
  )
  expect(fixture.result.status.print_stats.state).toBe('printing')
})
test.each([
  ['standby', 'idle'],
  ['printing', 'printing'],
  ['paused', 'paused'],
  ['error', 'error'],
  ['complete', 'idle'],
  ['cancelled', 'unknown'],
] as const)('maps print status %s to %s', (upstream, normalized) => {
  expect(
    parseMoonrakerSnapshot(
      snapshot({ print_stats: { state: upstream } }),
      context,
    ).printer.state,
  ).toBe(normalized)
})
test('Klippy availability takes precedence over a stale printing state', () => {
  for (const [upstream, normalized] of [
    ['startup', 'offline'],
    ['error', 'error'],
    ['shutdown', 'error'],
  ] as const)
    expect(
      parseMoonrakerSnapshot(
        snapshot({ webhooks: { state: upstream } }),
        context,
      ).printer.state,
    ).toBe(normalized)
})
test('missing, null and unknown object states do not fabricate an idle printer', () => {
  for (const replacement of [
    { webhooks: null },
    { print_stats: {} },
    { virtual_sdcard: null },
    { print_stats: { state: 'future-state' } },
    { webhooks: { state: 'future-state' } },
    { virtual_sdcard: { progress: '0.5' } },
  ])
    expect(() =>
      parseMoonrakerSnapshot(snapshot(replacement), context),
    ).toThrow(MoonrakerReadError)
  expect(() =>
    parseMoonrakerSnapshot('{"result":{"eventtime":1,"status":{}}}', context),
  ).toThrow('invalid-result')
})
test('progress and eventtime bounds reject rather than clamp invalid values', () => {
  for (const progress of [-0.1, 1.1, null, 'NaN'])
    expect(() =>
      parseMoonrakerSnapshot(
        snapshot({ virtual_sdcard: { progress } }),
        context,
      ),
    ).toThrow('invalid-result')
  for (const progress of [0, 1])
    expect(
      parseMoonrakerSnapshot(
        snapshot({ virtual_sdcard: { progress } }),
        context,
      ).printer.progress,
    ).toBe(progress)
  expect(() =>
    parseMoonrakerSnapshot(wire.replace('42.5', '1e309'), context),
  ).toThrow('invalid-frame')
  expect(() =>
    parseMoonrakerSnapshot(wire.replace('42.5', '-1'), context),
  ).toThrow('invalid-result')
})
test('HTTP framing rejects RPC, error/result mixtures and oversized multibyte data without echoing remote content', () => {
  for (const frame of [
    'null',
    '[]',
    '{}',
    '{',
    JSON.stringify({ jsonrpc: '2.0', id: 1, ...fixture }),
    JSON.stringify({ ...fixture, error: { message: 'REMOTE_PRIVATE_TEXT' } }),
  ]) {
    try {
      parseMoonrakerSnapshot(frame, context)
      throw new Error('Unexpected success')
    } catch (error) {
      expect(error).toBeInstanceOf(MoonrakerReadError)
      expect(String(error)).not.toContain('REMOTE_PRIVATE_TEXT')
    }
  }
  expect(() => parseMoonrakerSnapshot('é'.repeat(131073), context)).toThrow(
    'frame-too-large',
  )
  expect(() =>
    parseMoonrakerSnapshot(wire, { ...context, observedAt: -1 }),
  ).toThrow('invalid-context')
})
test('server readiness requires both a connection and ready state', () => {
  for (const state of [
    'startup',
    'shutdown',
    'error',
    'disconnected',
    'ready',
  ]) {
    for (const connected of [false, true]) {
      const info = parseMoonrakerServerInfo(
        JSON.stringify({
          result: {
            klippy_connected: connected,
            klippy_state: state,
            components: ['synthetic'],
          },
        }),
      )
      expect(info.ready).toBe(connected && state === 'ready')
    }
  }
  expect(() =>
    parseMoonrakerServerInfo('{"result":{"klippy_connected":true}}'),
  ).toThrow('invalid-result')
})

test('projects the complete webhook and print-state matrix at progress boundaries', () => {
  const rows = [
    ['ready', ['idle', 'printing', 'paused', 'error', 'idle', 'unknown']],
    [
      'startup',
      ['offline', 'offline', 'offline', 'offline', 'offline', 'offline'],
    ],
    ['shutdown', ['error', 'error', 'error', 'error', 'error', 'error']],
    ['error', ['error', 'error', 'error', 'error', 'error', 'error']],
  ] as const
  const printStates = [
    'standby',
    'printing',
    'paused',
    'error',
    'complete',
    'cancelled',
  ] as const
  for (const [webhook, expected] of rows) {
    for (const [index, printState] of printStates.entries()) {
      for (const progress of [0, 1]) {
        expect(
          parseMoonrakerSnapshot(
            snapshot({
              webhooks: { state: webhook, secret: 'remote' },
              print_stats: { state: printState, filename: 'remote' },
              virtual_sdcard: { progress, extra: 'remote' },
            }),
            context,
          ),
        ).toEqual({
          sourceEventtime: 42.5,
          printer: {
            printerKey: 'sim-1',
            observedAt: 1_800_000_000_000,
            state: expected[index],
            ...(webhook === 'ready' && printState === 'cancelled'
              ? { statusMessage: MOONRAKER_CANCELLED_STATUS }
              : {}),
            progress,
            filename: 'remote',
          },
        })
      }
    }
  }
})

test('device supplied diagnostics cannot forge the reserved cancellation evidence', () => {
  const result = parseMoonrakerSnapshot(
    snapshot({
      webhooks: { state: 'ready', statusMessage: MOONRAKER_CANCELLED_STATUS },
      print_stats: {
        state: 'printing',
        statusMessage: MOONRAKER_CANCELLED_STATUS,
      },
    }),
    context,
  )
  expect(result.printer.statusMessage).toBeUndefined()
})

test('preserves error codes and context precedence without mutating inputs', () => {
  const beforeFixture = structuredClone(fixture)
  const beforeContext = structuredClone(context)
  for (const [frame, input, code] of [
    ['{', context, 'invalid-frame'],
    [JSON.stringify({ error: {} }), context, 'remote-error'],
    [snapshot({ webhooks: null }), context, 'invalid-result'],
    ['{', { ...context, observedAt: -1 }, 'invalid-context'],
  ] as const) {
    try {
      parseMoonrakerSnapshot(frame, input)
      throw new Error('Unexpected success')
    } catch (error) {
      expect(error).toBeInstanceOf(MoonrakerReadError)
      expect((error as MoonrakerReadError).code).toBe(code)
    }
  }
  parseMoonrakerSnapshot(wire, context)
  expect(fixture).toEqual(beforeFixture)
  expect(context).toEqual(beforeContext)
})

test('derives remaining print time only for ready active jobs', () => {
  const rows = [
    ['ready', 'printing', 'printing', 360],
    ['ready', 'paused', 'paused', 360],
    ['ready', 'standby', 'idle', undefined],
    ['ready', 'complete', 'idle', undefined],
    ['ready', 'cancelled', 'unknown', undefined],
    ['ready', 'error', 'error', undefined],
    ['startup', 'printing', 'offline', undefined],
    ['shutdown', 'printing', 'error', undefined],
    ['error', 'printing', 'error', undefined],
  ] as const

  for (const [webhookState, printState, state, remaining] of rows) {
    const { printer } = parseMoonrakerSnapshot(
      snapshot({
        webhooks: { state: webhookState, state_message: 'synthetic fixture' },
        print_stats: {
          ...fixture.result.status.print_stats,
          state: printState,
        },
      }),
      context,
    )
    expect(printer).toMatchObject({
      state,
      progress: 0.25,
      printDuration: 120,
    })
    if (remaining === undefined) {
      expect(printer).not.toHaveProperty('estimatedRemainingSeconds')
    } else {
      expect(printer.estimatedRemainingSeconds).toBe(remaining)
    }
  }
})

test('does not derive remaining print time without usable duration and progress', () => {
  for (const printState of ['printing', 'paused']) {
    for (const progress of [0, 1]) {
      const { printer } = parseMoonrakerSnapshot(
        snapshot({
          print_stats: { state: printState, print_duration: 120 },
          virtual_sdcard: { progress },
        }),
        context,
      )
      expect(printer).not.toHaveProperty('estimatedRemainingSeconds')
    }
    for (const duration of [undefined, 0, -1, '120', null]) {
      const { printer } = parseMoonrakerSnapshot(
        snapshot({
          print_stats: { state: printState, print_duration: duration },
        }),
        context,
      )
      expect(printer).not.toHaveProperty('estimatedRemainingSeconds')
    }
  }
})
