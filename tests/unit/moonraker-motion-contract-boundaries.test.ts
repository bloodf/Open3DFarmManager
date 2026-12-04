import { describe, expect, it, vi } from 'vitest'
import {
  MotionRefusal,
  buildMotionScript,
  isMotionAction,
  motionNeedsState,
  motionQueryWire,
  moonrakerMotionCommand,
  parseMotionState,
  type MotionAction,
  type MotionRefusalCode,
  type MotionState,
} from '../../packages/connector/src/moonraker/control-motion.ts'

const jog = { axis: 'x', distance_mm: 10, feed: 3000 }
const factors = { speed_pct: 120, flow_pct: 95 }

const toolhead = () => ({
  homed_axes: 'xyz',
  position: [100, 100, 10, 0],
  axis_minimum: [0, 0, -5, 0],
  axis_maximum: [220, 220, 250, 0],
})
const reply = (head: object = toolhead()) => ({
  eventtime: 12.5,
  status: {
    webhooks: { state: 'ready' },
    print_stats: { state: 'standby' },
    toolhead: head,
  },
})
const idle: MotionState = parseMotionState(reply())

/** Runs the adapter in front of a fake command, as a driver would. */
function dispatch(
  action: MotionAction,
  args: Record<string, unknown>,
  state?: MotionState,
) {
  const send = vi.fn()
  try {
    send(moonrakerMotionCommand(action, args, state))
  } catch (error) {
    if (!(error instanceof MotionRefusal)) throw error
    return { code: error.code, refusal: error.refusal, send }
  }
  return { code: undefined, refusal: undefined, send }
}

function expectRefused(
  result: ReturnType<typeof dispatch>,
  code: MotionRefusalCode,
) {
  expect(result.code).toBe(code)
  expect(result.send).not.toHaveBeenCalled()
}

function parseRefusal(result: unknown) {
  try {
    parseMotionState(result)
  } catch (error) {
    if (!(error instanceof MotionRefusal)) throw error
    return error.code
  }
  return 'parsed'
}

describe('toolhead reply boundaries', () => {
  it.each(['homed_axes', 'position', 'axis_minimum', 'axis_maximum'] as const)(
    'refuses a reply without %s instead of assuming it',
    (field) => {
      const head: Partial<ReturnType<typeof toolhead>> = toolhead()
      delete head[field]
      expect(parseRefusal(reply(head))).toBe('unknown-state')
    },
  )

  it.each(['webhooks', 'print_stats', 'toolhead'] as const)(
    'refuses a reply without the %s object',
    (name) => {
      const { [name]: _omitted, ...status } = reply().status
      expect(parseRefusal({ eventtime: 1, status })).toBe('unknown-state')
    },
  )

  it.each(['position', 'axis_minimum', 'axis_maximum'] as const)(
    'refuses short, null or non-finite %s',
    (field) => {
      for (const value of [
        [],
        [0, 0],
        [0, 0, null],
        [0, Number.NaN, 0],
        [0, 0, Number.POSITIVE_INFINITY],
        [0, 0, 0, '0'],
        null,
      ])
        expect(parseRefusal(reply({ ...toolhead(), [field]: value }))).toBe(
          'unknown-state',
        )
      expect(parseRefusal(reply({ ...toolhead(), [field]: [0, 0, 0] }))).toBe(
        'parsed',
      )
    },
  )

  it('refuses unlisted axes, states and fields', () => {
    for (const homed_axes of ['e', 'X', 'xyze', 'x y', null])
      expect(parseRefusal(reply({ ...toolhead(), homed_axes }))).toBe(
        'unknown-state',
      )
    const base = reply()
    for (const result of [
      undefined,
      null,
      {},
      { ...base, eventtime: -1 },
      { ...base, extra: 1 },
      reply({ ...toolhead(), extra: 1 }),
      {
        ...base,
        status: { ...base.status, webhooks: { state: 'disconnected' } },
      },
      {
        ...base,
        status: { ...base.status, print_stats: { state: 'unknown' } },
      },
    ])
      expect(parseRefusal(result)).toBe('unknown-state')
  })

  it('keeps a frozen copy that later reply changes cannot alter', () => {
    const source = reply()
    const state = parseMotionState(source)
    ;(source.status.toolhead as ReturnType<typeof toolhead>).position[0] = 999
    expect(state.position[0]).toBe(100)
    for (const value of [
      state,
      state.position,
      state.axisMinimum,
      state.axisMaximum,
    ])
      expect(Object.isFrozen(value)).toBe(true)
  })

  it('queries exactly the fields the snapshot requires', () => {
    expect(JSON.parse(motionQueryWire(7))).toEqual({
      jsonrpc: '2.0',
      id: 7,
      method: 'printer.objects.query',
      params: {
        objects: {
          webhooks: ['state'],
          print_stats: ['state'],
          toolhead: ['homed_axes', 'position', 'axis_minimum', 'axis_maximum'],
        },
      },
    })
  })
})

describe('invalid arguments never reach the command', () => {
  it.each<[MotionAction, Record<string, unknown>]>([
    ['jog', {}],
    ['jog', { distance_mm: 10, feed: 3000 }],
    ['jog', { axis: 'x', feed: 3000 }],
    ['jog', { axis: 'x', distance_mm: 10 }],
    ['jog', { ...jog, axis: 'X' }],
    ['jog', { ...jog, axis: 'xy' }],
    ['jog', { ...jog, feed: Number.POSITIVE_INFINITY }],
    ['motors_off', { axis: 'x' }],
    ['z_babystep', {}],
    ['z_babystep', { delta_mm: '0.01' }],
    ['set_factor', {}],
    // A missing factor is never filled with 100 % or any other default.
    ['set_factor', { speed_pct: 120 }],
    ['set_factor', { flow_pct: 95 }],
    ['set_factor', { speed_pct: undefined, flow_pct: 95 }],
    ['set_factor', { speed_pct: null, flow_pct: 95 }],
    ['set_factor', { speed_pct: 120, flow_pct: Number.NaN }],
    ['set_factor', { speed_pct: '120', flow_pct: 95 }],
    ['set_factor', { ...factors, extra: 1 }],
  ])('refuses %s %j as invalid', (action, args) => {
    const result = dispatch(action, args, idle)
    expectRefused(result, 'invalid')
    expect(result.refusal).toBe('invalid-command')
  })

  it('refuses an action outside the motion set', () => {
    for (const action of ['home', 'pause', 'emergency_stop', 'gcode']) {
      expect(isMotionAction(action)).toBe(false)
      expectRefused(dispatch(action as MotionAction, {}, idle), 'invalid')
    }
  })
})

describe('state admission before the command', () => {
  it('requires a read only for jog and motors off', () => {
    expect(motionNeedsState('jog')).toBe(true)
    expect(motionNeedsState('motors_off')).toBe(true)
    expect(motionNeedsState('z_babystep')).toBe(false)
    expect(motionNeedsState('set_factor')).toBe(false)
  })

  it.each<[string, MotionState | undefined, MotionRefusalCode]>([
    ['no read', undefined, 'unknown-state'],
    ['Klipper not ready', { ...idle, ready: false }, 'unknown-state'],
    ['print error', { ...idle, printState: 'error' }, 'unknown-state'],
    ['printing', { ...idle, printState: 'printing' }, 'printing'],
    ['paused', { ...idle, printState: 'paused' }, 'printing'],
  ])('sends nothing with %s', (_name, state, code) => {
    for (const [action, args] of [
      ['jog', jog],
      ['motors_off', {}],
    ] as const) {
      const result = dispatch(action, args, state)
      expectRefused(result, code)
      expect(result.refusal).toBe('state')
    }
  })

  it.each(['standby', 'complete', 'cancelled'] as const)(
    'admits one command while %s',
    (printState) => {
      const state = { ...idle, printState }
      expect(dispatch('jog', jog, state).send).toHaveBeenCalledExactlyOnceWith({
        method: 'printer.gcode.script',
        params: { script: 'G91\nG1 X10 F3000\nG90' },
      })
      expect(
        dispatch('motors_off', {}, state).send,
      ).toHaveBeenCalledExactlyOnceWith({
        method: 'printer.gcode.script',
        params: { script: 'M84' },
      })
    },
  )

  it('sends only the requested adjustment without a state read', () => {
    expect(
      dispatch('set_factor', factors).send,
    ).toHaveBeenCalledExactlyOnceWith({
      method: 'printer.gcode.script',
      params: { script: 'M220 S120\nM221 S95' },
    })
    expect(buildMotionScript('z_babystep', { delta_mm: -0.1 })).toBe(
      'SET_GCODE_OFFSET Z_ADJUST=-0.1 MOVE=1',
    )
  })

  describe.each([
    ['x', 0, 0, 220],
    ['y', 1, 0, 220],
    ['z', 2, -5, 250],
  ] as const)('%s limits', (axis, index, minimum, maximum) => {
    const at = (value: number): MotionState => ({
      ...idle,
      position: idle.position.map((p, i) => (i === index ? value : p)),
    })
    const move = (distance_mm: number, state: MotionState) =>
      dispatch('jog', { axis, distance_mm, feed: 600 }, state)

    it('admits a target on either limit and refuses one step past it', () => {
      expect(move(-1, at(minimum + 1)).send).toHaveBeenCalledOnce()
      expect(move(1, at(maximum - 1)).send).toHaveBeenCalledOnce()
      expectRefused(move(-1.01, at(minimum + 1)), 'out-of-range')
      expectRefused(move(1.01, at(maximum - 1)), 'out-of-range')
    })

    it('tolerates rounding noise only', () => {
      expect(move(1, at(maximum - 1 + 5e-7)).send).toHaveBeenCalledOnce()
      expect(move(-1, at(minimum + 1 - 5e-7)).send).toHaveBeenCalledOnce()
      expectRefused(move(1, at(maximum - 1 + 1e-5)), 'out-of-range')
      expectRefused(move(-1, at(minimum + 1 - 1e-5)), 'out-of-range')
    })

    it('needs that axis homed, whatever the others report', () => {
      const homedAxes = 'xyz'.replace(axis, '')
      expectRefused(move(1, { ...idle, homedAxes }), 'unhomed')
      expect(move(1, { ...idle, homedAxes: axis }).send).toHaveBeenCalledOnce()
    })

    it.each(['position', 'axisMinimum', 'axisMaximum'] as const)(
      'refuses a state without its %s value',
      (field) => {
        const state = { ...idle, [field]: idle[field].slice(0, index) }
        expectRefused(move(1, state), 'out-of-range')
      },
    )
  })

  it('refuses every move when the reported limits are inverted', () => {
    const state = parseMotionState(
      reply({
        ...toolhead(),
        axis_minimum: [220, 0, 0],
        axis_maximum: [0, 220, 250],
      }),
    )
    for (const distance_mm of [-10, 10])
      expectRefused(
        dispatch('jog', { ...jog, distance_mm }, state),
        'out-of-range',
      )
  })
})
