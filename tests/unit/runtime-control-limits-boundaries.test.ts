import { describe, expect, it } from 'vitest'
import {
  controlWithinLimits,
  DEFAULT_CONTROL_LIMITS,
  type ControlLimits,
} from '../../packages/connector/src/runtime/control-limits.ts'

/**
 * A limits object the Connector cannot read a ceiling from. The runtime value
 * is what matters here: the gate must survive a malformed configuration.
 */
const unusableLimits = (value: unknown): ControlLimits => value as ControlLimits

describe('runtime control limit boundaries', () => {
  it('enforces the ceiling in force exactly, at its last allowed degree', () => {
    const limits: ControlLimits = {
      extruder: DEFAULT_CONTROL_LIMITS.extruder - 50,
      bed: DEFAULT_CONTROL_LIMITS.bed - 20,
      chamber: DEFAULT_CONTROL_LIMITS.chamber - 10,
    }
    for (const heater of ['extruder', 'bed', 'chamber'] as const) {
      const ceiling = limits[heater]
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater, target_c: ceiling },
          limits,
        ),
      ).toBe(true)
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater, target_c: ceiling + 1 },
          limits,
        ),
      ).toBe(false)
      // The stricter ceiling is the one in force: a degree the default
      // ceiling would allow is refused here.
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater, target_c: DEFAULT_CONTROL_LIMITS[heater] },
          limits,
        ),
      ).toBe(false)
    }
  })

  it('refuses a tool heater one degree above the extruder ceiling', () => {
    const limits: ControlLimits = {
      extruder: DEFAULT_CONTROL_LIMITS.extruder - 50,
      bed: DEFAULT_CONTROL_LIMITS.bed,
      chamber: DEFAULT_CONTROL_LIMITS.chamber,
    }
    for (const tool of [0, 1, 2, 3] as const) {
      expect(
        controlWithinLimits(
          'set_tool_temperature',
          { tool, target_c: limits.extruder },
          limits,
        ),
      ).toBe(true)
      expect(
        controlWithinLimits(
          'set_tool_temperature',
          { tool, target_c: limits.extruder + 1 },
          limits,
        ),
      ).toBe(false)
    }
  })

  it('still allows the heater-off command under a zero ceiling', () => {
    const limits: ControlLimits = {
      extruder: DEFAULT_CONTROL_LIMITS.extruder,
      bed: DEFAULT_CONTROL_LIMITS.bed,
      chamber: 0,
    }
    // Turning the heater off is a legal command, and a zero ceiling is a
    // limit: it forbids heat, not the off command.
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'chamber', target_c: 0 },
        limits,
      ),
    ).toBe(true)
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'chamber', target_c: 1 },
        limits,
      ),
    ).toBe(false)
  })

  it('refuses a target that is not a finite temperature', () => {
    for (const target_c of [NaN, Infinity, -Infinity]) {
      expect(
        controlWithinLimits('set_temperature', {
          heater: 'bed',
          target_c,
        }),
      ).toBe(false)
      expect(
        controlWithinLimits('set_tool_temperature', { tool: 0, target_c }),
      ).toBe(false)
    }
  })

  it('refuses a ceiling that is not a finite non-negative number', () => {
    for (const ceiling of [NaN, Infinity, -Infinity, -1]) {
      const limits = unusableLimits({
        extruder: DEFAULT_CONTROL_LIMITS.extruder,
        bed: ceiling,
        chamber: DEFAULT_CONTROL_LIMITS.chamber,
      })
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater: 'bed', target_c: 0 },
          limits,
        ),
      ).toBe(false)
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater: 'bed', target_c: DEFAULT_CONTROL_LIMITS.bed },
          limits,
        ),
      ).toBe(false)
    }
  })

  it('keeps one unreadable ceiling from disabling the other heaters', () => {
    const limits = unusableLimits({
      extruder: DEFAULT_CONTROL_LIMITS.extruder,
      bed: NaN,
      chamber: DEFAULT_CONTROL_LIMITS.chamber,
    })
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'bed', target_c: 0 },
        limits,
      ),
    ).toBe(false)
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'extruder', target_c: DEFAULT_CONTROL_LIMITS.extruder },
        limits,
      ),
    ).toBe(true)
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'chamber', target_c: DEFAULT_CONTROL_LIMITS.chamber },
        limits,
      ),
    ).toBe(true)
  })

  it('refuses instead of throwing when no ceiling can be read', () => {
    for (const limits of [unusableLimits(null), unusableLimits({})]) {
      for (const heater of ['extruder', 'bed', 'chamber'] as const)
        expect(
          controlWithinLimits(
            'set_temperature',
            { heater, target_c: 0 },
            limits,
          ),
        ).toBe(false)
      expect(
        controlWithinLimits(
          'set_tool_temperature',
          { tool: 0, target_c: 0 },
          limits,
        ),
      ).toBe(false)
    }
  })

  it('refuses a ceiling that is missing or is not a number', () => {
    for (const bed of [null, undefined, '120', true]) {
      const limits = unusableLimits({
        extruder: DEFAULT_CONTROL_LIMITS.extruder,
        bed,
        chamber: DEFAULT_CONTROL_LIMITS.chamber,
      })
      expect(
        controlWithinLimits(
          'set_temperature',
          { heater: 'bed', target_c: 0 },
          limits,
        ),
      ).toBe(false)
    }
  })

  it('falls back to the default ceiling when no ceiling set is supplied', () => {
    // An unset ceiling set is not a broken one: the default ceiling applies.
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'bed', target_c: DEFAULT_CONTROL_LIMITS.bed },
        undefined,
      ),
    ).toBe(true)
    expect(
      controlWithinLimits(
        'set_temperature',
        { heater: 'bed', target_c: DEFAULT_CONTROL_LIMITS.bed + 1 },
        undefined,
      ),
    ).toBe(false)
  })

  it('keeps non-temperature actions working when the limits object is broken', () => {
    // A broken temperature ceiling must never block a stop or a pause.
    for (const limits of [unusableLimits(null), unusableLimits({ bed: NaN })]) {
      expect(controlWithinLimits('pause', {}, limits)).toBe(true)
      expect(controlWithinLimits('emergency_stop', {}, limits)).toBe(true)
      expect(controlWithinLimits('resume', {}, limits)).toBe(true)
    }
  })
})
