import { describe, expect, it, vi } from 'vitest'
import {
  checkExtrudeProbe,
  EXTRUDE_MAX_TEMPERATURE_C,
  extrudeProbeWire,
  extruderName,
  ExtrudeRefused,
  parseExtrude,
} from '../../packages/connector/src/moonraker/control-extrusion.ts'

// Pure builders only: no socket, server, simulator or printer. `send` is an
// in-process fake standing where the Connector would write the command.
const OBJECTS = ['extruder', 'extruder1', 'heater_bed']
const ARGS = { tool: 0, length_mm: 10, feed: 300 }
const HOT = { temperature: 210, can_extrude: true }

function attempt(
  args: unknown,
  report: unknown = { status: { extruder: HOT } },
  objects: readonly string[] = OBJECTS,
) {
  const send = vi.fn<(script: string) => void>()
  let refusal: string | undefined
  try {
    const { name, script } = parseExtrude(args, objects)
    checkExtrudeProbe(report, name)
    send(script)
  } catch (error) {
    if (!(error instanceof ExtrudeRefused)) throw error
    refusal = error.refusal
  }
  return { send, refusal }
}

const refuses = (result: ReturnType<typeof attempt>, reason: string) => {
  expect(result.refusal).toBe(reason)
  expect(result.send).not.toHaveBeenCalled()
}

describe('extrusion: cold or unknown temperature', () => {
  it.each([
    ['cold tool', { extruder: { temperature: 20, can_extrude: false } }],
    [
      'hot reading Klipper rejects',
      { extruder: { ...HOT, can_extrude: false } },
    ],
    ['no report', {}],
    ['missing temperature', { extruder: { can_extrude: true } }],
    ['null temperature', { extruder: { ...HOT, temperature: null } }],
    ['text temperature', { extruder: { ...HOT, temperature: '210' } }],
    ['NaN temperature', { extruder: { ...HOT, temperature: NaN } }],
    ['infinite temperature', { extruder: { ...HOT, temperature: Infinity } }],
    ['missing cold check', { extruder: { temperature: 210 } }],
    ['text cold check', { extruder: { ...HOT, can_extrude: 'true' } }],
    ['above the limit', { extruder: { ...HOT, temperature: 300.1 } }],
  ])('refuses before any write: %s', (_label, status) => {
    refuses(attempt(ARGS, { status }), 'state')
  })

  it.each([undefined, null, 'ready', {}, { status: null }])(
    'refuses a malformed probe result %j',
    (result) => {
      expect(() => checkExtrudeProbe(result, 'extruder')).toThrow(
        ExtrudeRefused,
      )
    },
  )

  it('accepts a hot tool up to the limit', () => {
    const temperature = EXTRUDE_MAX_TEMPERATURE_C
    const result = attempt(ARGS, {
      status: { extruder: { temperature, can_extrude: true } },
    })
    expect(result.refusal).toBeUndefined()
    expect(result.send).toHaveBeenCalledTimes(1)
  })
})

describe('extrusion: tool identity', () => {
  it('does not accept another hot tool as proof for the requested one', () => {
    refuses(attempt({ ...ARGS, tool: 1 }), 'state')
  })

  it.each([
    ['unlisted tool', { ...ARGS, tool: 2 }, OBJECTS],
    ['no extruder listed', ARGS, ['heater_bed']],
    ['macro without its extruder', ARGS, ['gcode_macro T0']],
  ])('refuses %s', (_label, args, objects) => {
    refuses(attempt(args, undefined, objects), 'unsupported-action')
  })

  it('names only listed tools within range', () => {
    const objects = ['extruder', 'extruder0', 'extruder15', 'extruder16']
    expect(extruderName(0, objects)).toBe('extruder')
    expect(extruderName(15, objects)).toBe('extruder15')
    for (const tool of [-1, 1.5, 16, NaN])
      expect(extruderName(tool, objects)).toBeUndefined()
  })

  it('queries only the requested tool, read-only', () => {
    expect(JSON.parse(extrudeProbeWire(7, 'extruder1'))).toEqual({
      jsonrpc: '2.0',
      id: 7,
      method: 'printer.objects.query',
      params: { objects: { extruder1: ['temperature', 'can_extrude'] } },
    })
  })
})

describe('extrusion: distance and rate', () => {
  it.each([
    { length_mm: 0 },
    { length_mm: -50.001 },
    { length_mm: 100.001 },
    { length_mm: NaN },
    { length_mm: -Infinity },
    { length_mm: '10' },
    { length_mm: undefined },
    { feed: 0 },
    { feed: 0.999 },
    { feed: -300 },
    { feed: 6000.001 },
    { feed: Infinity },
    { feed: '300\nM112' },
    { feed: undefined },
    { tool: '0' },
    { extra: 1 },
  ])('refuses %o before any write', (patch) => {
    refuses(attempt({ ...ARGS, ...patch }), 'invalid-command')
  })

  // The schema refuses a zero length; so must a length that would be written
  // as zero at the wire's three decimals (tool select plus an empty move).
  it.each([0.0004, -0.0004, 1e-9, -Number.MIN_VALUE])(
    'refuses %d mm, which would be sent as a zero-length move',
    (length_mm) => {
      refuses(attempt({ ...ARGS, length_mm }), 'invalid-command')
    },
  )

  it.each([
    [{ length_mm: 0.001 }, 'G1 E0.001 F300'],
    [{ length_mm: -0.001 }, 'G1 E-0.001 F300'],
    [{ length_mm: 100, feed: 6000 }, 'G1 E100 F6000'],
    [{ length_mm: -50, feed: 1 }, 'G1 E-50 F1'],
  ])('keeps the accepted boundary %o', (patch, move) => {
    const result = attempt({ ...ARGS, ...patch })
    expect(result.send).toHaveBeenCalledTimes(1)
    expect(result.send.mock.calls[0]![0].split('\n')).toContain(move)
  })
})
