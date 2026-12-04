import { describe, expect, it, vi } from 'vitest'
import {
  BambuDetailRefused,
  buildBambuExtrude,
} from '../../packages/connector/src/bambu/printer-detail.ts'
import { buildBambuCommand } from '../../packages/connector/src/bambu/commands.ts'

/*
 * The wire format keeps three decimals, so a length the schema accepts as
 * nonzero can still print as `G1 E0`. Such a command is refused before any
 * payload is built; nothing reaches the (fake) printer.
 */

const HOT = 210
const ok = { tool: 0, feed: 300 }
const SUB_RESOLUTION = [0.0004, -0.0004, 1e-9, -1e-9, 0.00049, -0.00049]

/** Fake dispatch: builds the payload and only then hands it to the sink. */
function dispatch(args: object, nozzle: unknown) {
  const sink = vi.fn()
  let refusal: unknown
  try {
    sink(buildBambuExtrude(args, nozzle))
  } catch (error) {
    refusal = error
  }
  return { sink, refusal }
}

describe('Bambu extrusion lengths that round to zero', () => {
  it('refuses sub-resolution lengths as invalid without emitting a payload', () => {
    for (const length_mm of SUB_RESOLUTION) {
      const { sink, refusal } = dispatch({ ...ok, length_mm }, HOT)
      expect(refusal, `length ${length_mm}`).toBeInstanceOf(BambuDetailRefused)
      expect((refusal as BambuDetailRefused).refusal).toBe('invalid-command')
      expect(sink).not.toHaveBeenCalled()
    }
  })

  it('refuses them through the command builder too, with the live nozzle reading', () => {
    for (const length_mm of SUB_RESOLUTION)
      expect(() =>
        buildBambuCommand('extrude', { ...ok, length_mm, nozzle_c: HOT }),
      ).toThrow('invalid-command')
  })

  it('never emits G1 E0 or E-0 for any accepted length', () => {
    for (const length_mm of [...SUB_RESOLUTION, 0.001, -0.001, 0.0006, 10]) {
      let param: string | undefined
      try {
        param = buildBambuExtrude({ ...ok, length_mm }, HOT).print.param
      } catch {
        continue
      }
      expect(param).not.toMatch(/G1 E-?0(?![.\d])/)
    }
  })

  it('still builds the smallest nonzero lengths at the wire resolution', () => {
    expect(buildBambuExtrude({ ...ok, length_mm: 0.001 }, HOT)).toEqual({
      print: {
        command: 'gcode_line',
        param: 'M83\nG1 E0.001 F300\nM82\n',
        sequence_id: '0',
      },
    })
    expect(
      buildBambuExtrude({ ...ok, length_mm: -0.001 }, HOT).print.param,
    ).toBe('M83\nG1 E-0.001 F300\nM82\n')
  })

  it('keeps cold, unknown and other-tool refusals unchanged', () => {
    const valid = { ...ok, length_mm: 0.001 }
    for (const nozzle of [25, undefined, Number.NaN, '210']) {
      const { sink, refusal } = dispatch(valid, nozzle)
      expect((refusal as BambuDetailRefused).refusal).toBe('state')
      expect(sink).not.toHaveBeenCalled()
    }
    const { sink, refusal } = dispatch({ ...valid, tool: 1 }, HOT)
    expect((refusal as BambuDetailRefused).refusal).toBe('unsupported-action')
    expect(sink).not.toHaveBeenCalled()
  })

  it('refuses a sub-resolution length even when the nozzle is cold', () => {
    const { sink, refusal } = dispatch({ ...ok, length_mm: 0.0004 }, 25)
    expect(refusal).toBeInstanceOf(BambuDetailRefused)
    expect(sink).not.toHaveBeenCalled()
  })
})
