import { describe, expect, test } from 'vitest'
import {
  prepareU1PrintPreflight,
  validateU1ControlCommand,
} from '../../apps/farm/server/utils/integration-u1-controls.ts'

const SAMPLE_U1_GCODE = [
  '; printer_settings_id = Snapmaker U1 0.4 nozzle',
  '; filament_type = PLA;PETG',
  '; filament_colour = #FF0000;#00FF00',
  '; estimated printing time (normal mode) = 1h 20m',
  '; total filament weight [g] = 42.5',
  '; total layer number = 120',
  'M190 S60',
  'PRINT_START BED=60',
  'BED_MESH_CALIBRATE MESH_MIN=10,10 MESH_MAX=100,100',
  'SET_PRINT_STATS_INFO TOTAL_LAYER=999',
  ';LAYER_CHANGE',
  'T0',
  'G1 X10 Y10 E1.0',
  ';LAYER_CHANGE',
  'T1',
  'G1 X20 Y20 E2.0',
  ';LAYER_CHANGE',
  'T0',
  'G1 X30 Y30 E3.0',
]

describe('prepareU1PrintPreflight', () => {
  test('validates 0..3 toolhead map, matches materials/colours, applies G-code policies and pressure advance', () => {
    const result = prepareU1PrintPreflight({
      lines: SAMPLE_U1_GCODE,
      toolheadMap: { 0: 2, 1: 3 },
      heads: [
        {
          index: 2,
          loaded: true,
          material: 'pla',
          colour: '#ff0000',
          pressureAdvance: 0.045,
        },
        {
          index: 3,
          loaded: true,
          material: 'PETG',
          colour: '#0000FF',
          pressureAdvance: 0.06,
        },
      ],
      policy: {
        purifier: 'auto',
        wholeBedMesh: true,
        fanOffProbing: true,
        chamberWait: true,
        realTotalLayers: true,
        recolour: true,
        version: 'test-1.0',
      },
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.readyToStart).toBe(false)
    expect(result.toolheadMap).toEqual({ 0: 2, 1: 3 })
    expect(result.purifier).toBe('strong')
    expect(result.summary.usedTools).toEqual([0, 1])
    expect(result.summary.toolChanges).toBe(2)
    expect(result.summary.estimatedTime).toBe('1h 20m')
    expect(result.summary.totalWeightGrams).toBe('42.5')
    expect(result.summary.totalLayers).toBe('120')
    expect(result.summary.printerProfile).toBe('Snapmaker U1 0.4 nozzle')
    expect(result.summary.pressureAdvanceApplied).toEqual([2, 3])

    // Material & colour match reporting
    expect(result.matches).toEqual([
      {
        filamentSlot: 0,
        toolhead: 2,
        loaded: true,
        expectedMaterial: 'PLA',
        loadedMaterial: 'PLA',
        materialMatch: true,
        expectedColour: '#FF0000',
        loadedColour: '#FF0000',
        colourMatch: true,
      },
      {
        filamentSlot: 1,
        toolhead: 3,
        loaded: true,
        expectedMaterial: 'PETG',
        loadedMaterial: 'PETG',
        materialMatch: true,
        expectedColour: '#00FF00',
        loadedColour: '#0000FF',
        colourMatch: false,
      },
    ])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('Colour mismatch on T3')

    // Verify orca-u1 G-code transforms ran cleanly
    expect(result.lines[0]).toBe('; u1control: version test-1.0')
    expect(
      result.lines.some((line) =>
        line.includes('WAIT_CHAMBER_TEMP TIMEOUT=180'),
      ),
    ).toBe(true)
    expect(
      result.lines.some((line) =>
        line.includes('BED_MESH_CALIBRATE PROBE_COUNT=11,11'),
      ),
    ).toBe(true)
    expect(
      result.lines.some((line) =>
        line.includes('M107 ; u1control: fan off while probing'),
      ),
    ).toBe(true)
    expect(
      result.lines.some((line) =>
        line.includes('SET_PRINT_STATS_INFO TOTAL_LAYER=3'),
      ),
    ).toBe(true)
    expect(
      result.lines.some(
        (line) => line === '; filament_colour = #FF0000;#0000FF',
      ),
    ).toBe(true)
    expect(
      result.lines.some((line) =>
        line.includes('SET_PRESSURE_ADVANCE EXTRUDER=extruder2 ADVANCE=0.0450'),
      ),
    ).toBe(true)
    expect(
      result.lines.some((line) =>
        line.includes('SET_PRESSURE_ADVANCE EXTRUDER=extruder3 ADVANCE=0.0600'),
      ),
    ).toBe(true)
  })

  test('rejects invalid toolhead indices outside 0..3', () => {
    for (const badIndex of [-1, 4, 1.5, Number.NaN]) {
      const mapped = prepareU1PrintPreflight({
        lines: SAMPLE_U1_GCODE,
        toolheadMap: { 0: badIndex },
      })
      expect(mapped.ok).toBe(false)
      if (!mapped.ok) expect(mapped.code).toBe('invalid-toolhead-index')

      const head = prepareU1PrintPreflight({
        lines: SAMPLE_U1_GCODE,
        heads: [{ index: badIndex, loaded: true }],
      })
      expect(head.ok).toBe(false)
      if (!head.ok) expect(head.code).toBe('invalid-toolhead-index')
    }

    const unmappedHighTool = prepareU1PrintPreflight({
      lines: ['PRINT_START', 'T4'],
    })
    expect(unmappedHighTool.ok).toBe(false)
    if (!unmappedHighTool.ok) {
      expect(unmappedHighTool.code).toBe('invalid-toolhead-index')
    }
  })

  test('refuses starting a print without explicit bedEmptyConfirmed=true', () => {
    const missing = prepareU1PrintPreflight({
      lines: SAMPLE_U1_GCODE,
      startPrint: true,
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.code).toBe('bed-not-confirmed')

    const falseFlag = prepareU1PrintPreflight({
      lines: SAMPLE_U1_GCODE,
      startPrint: true,
      bedEmptyConfirmed: false,
    })
    expect(falseFlag.ok).toBe(false)
    if (!falseFlag.ok) expect(falseFlag.code).toBe('bed-not-confirmed')

    const confirmed = prepareU1PrintPreflight({
      lines: SAMPLE_U1_GCODE,
      startPrint: true,
      bedEmptyConfirmed: true,
    })
    expect(confirmed.ok).toBe(true)
    if (confirmed.ok) expect(confirmed.readyToStart).toBe(true)
  })

  test('rejects G-code lines containing embedded newlines', () => {
    const result = prepareU1PrintPreflight({
      lines: ['PRINT_START', 'G1 X10\nM112'],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('invalid-gcode')
  })
})

describe('validateU1ControlCommand', () => {
  test('accepts all allowlisted U1 control commands with safe parameters', () => {
    expect(validateU1ControlCommand({ type: 'nozzle_check' })).toEqual({
      ok: true,
      command: { type: 'nozzle_check' },
      gcode: 'NOZZLE_CHECK',
    })

    expect(
      validateU1ControlCommand({ type: 'nozzle_check', toolhead: 2 }),
    ).toEqual({
      ok: true,
      command: { type: 'nozzle_check', toolhead: 2 },
      gcode: 'NOZZLE_CHECK TOOLHEAD=T2',
    })

    expect(
      validateU1ControlCommand({
        type: 'bed_mesh',
        probeCount: 11,
        profile: 'pei_plate',
      }),
    ).toEqual({
      ok: true,
      command: { type: 'bed_mesh', probeCount: 11, profile: 'pei_plate' },
      gcode: 'BED_MESH_CALIBRATE PROBE_COUNT=11,11 PROFILE=pei_plate',
    })

    expect(
      validateU1ControlCommand({ type: 'input_shaper', axis: 'x' }),
    ).toEqual({
      ok: true,
      command: { type: 'input_shaper', axis: 'x' },
      gcode: 'SHAPER_CALIBRATE AXIS=X',
    })

    expect(
      validateU1ControlCommand({ type: 'power_loss_recovery', enabled: true }),
    ).toEqual({
      ok: true,
      command: { type: 'power_loss_recovery', enabled: true },
      gcode: 'SET_POWER_LOSS_RECOVERY ENABLE=1',
    })

    expect(
      validateU1ControlCommand({
        type: 'load_filament',
        toolhead: 0,
        temperature: 220,
      }),
    ).toEqual({
      ok: true,
      command: { type: 'load_filament', toolhead: 0, temperature: 220 },
      gcode: 'LOAD_FILAMENT TOOLHEAD=T0 TEMP=220',
    })

    expect(
      validateU1ControlCommand({
        type: 'unload_filament',
        toolhead: 3,
      }),
    ).toEqual({
      ok: true,
      command: { type: 'unload_filament', toolhead: 3 },
      gcode: 'UNLOAD_FILAMENT TOOLHEAD=T3',
    })

    expect(
      validateU1ControlCommand({
        type: 'run_macro',
        macro: 'clean_nozzle',
        params: { wipe_count: 3, purge: true, mode: 'gentle' },
      }),
    ).toEqual({
      ok: true,
      command: {
        type: 'run_macro',
        macro: 'CLEAN_NOZZLE',
        params: { wipe_count: 3, purge: true, mode: 'gentle' },
      },
      gcode: 'CLEAN_NOZZLE WIPE_COUNT=3 PURGE=1 MODE=gentle',
    })
  })

  test('rejects unsupported commands and invalid toolhead indices', () => {
    const unknown = validateU1ControlCommand({ type: 'start_print' })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.code).toBe('unsupported-command')

    const badHead = validateU1ControlCommand({
      type: 'load_filament',
      toolhead: 4,
    })
    expect(badHead.ok).toBe(false)
    if (!badHead.ok) expect(badHead.code).toBe('invalid-toolhead-index')
  })

  test('rejects newline and G-code injection in run_macro and bed_mesh', () => {
    const newlineMacro = validateU1ControlCommand({
      type: 'run_macro',
      macro: 'CLEAN_NOZZLE\nPRINT_START',
    })
    expect(newlineMacro.ok).toBe(false)
    if (!newlineMacro.ok) expect(newlineMacro.code).toBe('gcode-injection')

    const spaceMacro = validateU1ControlCommand({
      type: 'run_macro',
      macro: 'CLEAN_NOZZLE M112',
    })
    expect(spaceMacro.ok).toBe(false)
    if (!spaceMacro.ok) expect(spaceMacro.code).toBe('gcode-injection')

    const newlineParam = validateU1ControlCommand({
      type: 'run_macro',
      macro: 'CLEAN_NOZZLE',
      params: { mode: 'fast\nM104 S250' },
    })
    expect(newlineParam.ok).toBe(false)
    if (!newlineParam.ok) expect(newlineParam.code).toBe('gcode-injection')

    const semicolonParam = validateU1ControlCommand({
      type: 'run_macro',
      macro: 'CLEAN_NOZZLE',
      params: { mode: 'fast;PRINT_START' },
    })
    expect(semicolonParam.ok).toBe(false)
    if (!semicolonParam.ok) expect(semicolonParam.code).toBe('gcode-injection')

    const spaceParam = validateU1ControlCommand({
      type: 'run_macro',
      macro: 'CLEAN_NOZZLE',
      params: { mode: 'fast EXTRA=1' },
    })
    expect(spaceParam.ok).toBe(false)
    if (!spaceParam.ok) expect(spaceParam.code).toBe('gcode-injection')

    const profileInjection = validateU1ControlCommand({
      type: 'bed_mesh',
      profile: 'default\nM112',
    })
    expect(profileInjection.ok).toBe(false)
    if (!profileInjection.ok)
      expect(profileInjection.code).toBe('gcode-injection')
  })

  test('rejects unguarded print-start and auto-start macros', () => {
    for (const macro of [
      'PRINT_START',
      'print_start',
      'START_PRINT',
      'SDCARD_PRINT_FILE',
      'M24',
      'CUSTOM_PRINT_START',
      'AUTO_START',
    ]) {
      const result = validateU1ControlCommand({ type: 'run_macro', macro })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.code).toBe('unsafe-macro')
    }
  })
})
