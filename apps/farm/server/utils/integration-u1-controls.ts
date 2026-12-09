import {
  prepareU1Gcode,
  readU1GcodeSettings,
  splitU1GcodeList,
  storedPressureAdvance,
  toolChanges,
  U1GcodeRefusal,
  type U1GcodePolicy,
  type U1GcodePurifierMode,
} from '@open3dfarmmanager/shared'

export const U1_TOOLHEAD_MIN = 0
export const U1_TOOLHEAD_MAX = 3
export const U1_TOOLHEAD_COUNT = 4

const MAX_FILAMENT_SLOTS = 32
const HEX_COLOUR_PATTERN = /^#[0-9a-fA-F]{6}$/
const CANONICAL_UINT_PATTERN = /^(0|[1-9]\d*)$/
const TOOL_LINE_PATTERN = /^\s*T(\d+)\s*(;.*)?$/
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const SAFE_PARAM_VALUE_PATTERN = /^[A-Za-z0-9_.,:#+\-/]+$/
const FORBIDDEN_GCODE_CHARS = /[\x00-\x1f\x7f;`$]/
const BLOCKED_PRINT_START_MACRO_PATTERN =
  /^(?:PRINT_START|START_PRINT|SDCARD_PRINT_FILE|M23|M24|M32|RESUME_PRINT|AUTO_START)$|(?:PRINT_START|START_PRINT|SDCARD_PRINT)/i

export const ALLOWED_U1_CONTROL_COMMANDS = [
  'nozzle_check',
  'bed_mesh',
  'input_shaper',
  'power_loss_recovery',
  'load_filament',
  'unload_filament',
  'run_macro',
] as const

export type U1ControlCommandType = (typeof ALLOWED_U1_CONTROL_COMMANDS)[number]

export interface U1ToolheadState {
  readonly index: number
  readonly loaded: boolean
  readonly material?: string
  readonly colour?: string
  readonly pressureAdvance?: number
}

export interface U1PrintPreflightPolicy {
  readonly purifier?: U1GcodePurifierMode | 'auto'
  readonly exhaustFanPercent?: number
  readonly innerFanPercent?: number
  readonly chamberWait?: boolean
  readonly wholeBedMesh?: boolean
  readonly byObjectLiftFix?: boolean
  readonly realTotalLayers?: boolean
  readonly fanOffProbing?: boolean
  readonly recolour?: boolean
  readonly version?: string
}

export interface U1PrintPreflightInput {
  readonly lines: readonly string[]
  readonly toolheadMap?: Readonly<Record<number, number>>
  readonly heads?: readonly U1ToolheadState[]
  readonly startPrint?: boolean
  readonly bedEmptyConfirmed?: boolean
  readonly policy?: U1PrintPreflightPolicy
}

export interface U1ToolheadMatch {
  readonly filamentSlot: number
  readonly toolhead: number
  readonly loaded: boolean | null
  readonly expectedMaterial: string | null
  readonly loadedMaterial: string | null
  readonly materialMatch: boolean | null
  readonly expectedColour: string | null
  readonly loadedColour: string | null
  readonly colourMatch: boolean | null
}

export interface U1PrintPreflightSummary {
  readonly purifier: U1GcodePurifierMode
  readonly usedTools: readonly number[]
  readonly toolChanges: number
  readonly estimatedTime: string
  readonly totalWeightGrams: string
  readonly totalLayers: string
  readonly printerProfile: string
  readonly pressureAdvanceApplied: readonly number[]
}

export type U1PrintPreflightErrorCode =
  | 'invalid-input'
  | 'invalid-toolhead-index'
  | 'invalid-toolhead-map'
  | 'invalid-head-state'
  | 'bed-not-confirmed'
  | 'invalid-gcode'

export type U1PrintPreflightResult =
  | {
      readonly ok: true
      readonly lines: readonly string[]
      readonly purifier: U1GcodePurifierMode
      readonly toolheadMap: Readonly<Record<number, number>>
      readonly matches: readonly U1ToolheadMatch[]
      readonly warnings: readonly string[]
      readonly readyToStart: boolean
      readonly summary: U1PrintPreflightSummary
    }
  | {
      readonly ok: false
      readonly code: U1PrintPreflightErrorCode
      readonly message: string
    }

export type U1ControlCommand =
  | { readonly type: 'nozzle_check'; readonly toolhead?: number }
  | {
      readonly type: 'bed_mesh'
      readonly probeCount?: number
      readonly profile?: string
    }
  | { readonly type: 'input_shaper'; readonly axis?: 'x' | 'y' | 'all' }
  | { readonly type: 'power_loss_recovery'; readonly enabled: boolean }
  | {
      readonly type: 'load_filament'
      readonly toolhead: number
      readonly temperature?: number
    }
  | {
      readonly type: 'unload_filament'
      readonly toolhead: number
      readonly temperature?: number
    }
  | {
      readonly type: 'run_macro'
      readonly macro: string
      readonly params?: Readonly<Record<string, string | number | boolean>>
    }

export type U1ControlValidationErrorCode =
  | 'invalid-command'
  | 'unsupported-command'
  | 'invalid-toolhead-index'
  | 'invalid-parameter'
  | 'unsafe-macro'
  | 'gcode-injection'

export type U1ControlValidationResult =
  | {
      readonly ok: true
      readonly command: U1ControlCommand
      readonly gcode: string
    }
  | {
      readonly ok: false
      readonly code: U1ControlValidationErrorCode
      readonly message: string
    }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidToolheadIndex(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= U1_TOOLHEAD_MIN &&
    value <= U1_TOOLHEAD_MAX
  )
}

function normaliseHexColour(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  const prefixed = trimmed.startsWith('#') ? trimmed : `#${trimmed}`
  return HEX_COLOUR_PATTERN.test(prefixed) ? prefixed.toUpperCase() : null
}

function normaliseMaterial(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim().toUpperCase()
  return trimmed.length > 0 ? trimmed : null
}

function findUsedTools(lines: readonly string[]): number[] {
  const used: number[] = []
  for (const line of lines) {
    const match = TOOL_LINE_PATTERN.exec(line)
    if (!match) continue
    const toolIndex = Number(match[1])
    if (toolIndex < MAX_FILAMENT_SLOTS && !used.includes(toolIndex))
      used.push(toolIndex)
  }
  return used
}

export function prepareU1PrintPreflight(
  input: U1PrintPreflightInput,
): U1PrintPreflightResult {
  if (!input || !Array.isArray(input.lines)) {
    return {
      ok: false,
      code: 'invalid-input',
      message: 'Preflight input must include a G-code lines array',
    }
  }

  if (input.startPrint === true && input.bedEmptyConfirmed !== true) {
    return {
      ok: false,
      code: 'bed-not-confirmed',
      message:
        'bedEmptyConfirmed must be explicitly true before starting a U1 print',
    }
  }

  // Validate toolhead states if supplied
  const headsByIndex = new Map<number, U1ToolheadState>()
  if (input.heads !== undefined) {
    if (!Array.isArray(input.heads) || input.heads.length > U1_TOOLHEAD_COUNT) {
      return {
        ok: false,
        code: 'invalid-head-state',
        message: 'At most 4 toolhead states (indices 0..3) may be provided',
      }
    }
    for (const head of input.heads) {
      if (
        !head ||
        typeof head !== 'object' ||
        Array.isArray(head) ||
        typeof head.loaded !== 'boolean'
      ) {
        return {
          ok: false,
          code: 'invalid-head-state',
          message: 'Each toolhead state must specify a boolean loaded flag',
        }
      }
      if (!isValidToolheadIndex(head.index)) {
        return {
          ok: false,
          code: 'invalid-toolhead-index',
          message: `Toolhead index must be an integer in 0..3 (received ${String(head.index)})`,
        }
      }
      if (headsByIndex.has(head.index)) {
        return {
          ok: false,
          code: 'invalid-head-state',
          message: `Duplicate toolhead state for index ${head.index}`,
        }
      }
      if (
        head.colour !== undefined &&
        normaliseHexColour(head.colour) === null
      ) {
        return {
          ok: false,
          code: 'invalid-head-state',
          message: `Invalid hex colour for toolhead ${head.index}`,
        }
      }
      if (
        head.pressureAdvance !== undefined &&
        (typeof head.pressureAdvance !== 'number' ||
          !Number.isFinite(head.pressureAdvance) ||
          head.pressureAdvance < 0 ||
          head.pressureAdvance > 1)
      ) {
        return {
          ok: false,
          code: 'invalid-head-state',
          message: `Invalid pressure advance value for toolhead ${head.index}`,
        }
      }
      headsByIndex.set(head.index, head)
    }
  }

  // Validate explicit toolhead mapping (filament slot -> toolhead 0..3)
  const resolvedMap: Record<number, number> = {}
  if (input.toolheadMap !== undefined) {
    if (!isPlainRecord(input.toolheadMap)) {
      return {
        ok: false,
        code: 'invalid-toolhead-map',
        message: 'toolheadMap must be an object mapping filament slots to 0..3',
      }
    }
    const entries = Object.entries(input.toolheadMap)
    if (entries.length > MAX_FILAMENT_SLOTS) {
      return {
        ok: false,
        code: 'invalid-toolhead-map',
        message: `toolheadMap may contain at most ${MAX_FILAMENT_SLOTS} filament slots`,
      }
    }
    for (const [slotKey, headIndex] of entries) {
      if (
        !CANONICAL_UINT_PATTERN.test(slotKey) ||
        Number(slotKey) >= MAX_FILAMENT_SLOTS
      ) {
        return {
          ok: false,
          code: 'invalid-toolhead-map',
          message: `Invalid filament slot key "${slotKey}"`,
        }
      }
      if (!isValidToolheadIndex(headIndex)) {
        return {
          ok: false,
          code: 'invalid-toolhead-index',
          message: `Toolhead index for filament slot ${slotKey} must be an integer in 0..3 (received ${String(headIndex)})`,
        }
      }
      resolvedMap[Number(slotKey)] = headIndex
    }
  }

  const rawSettings = readU1GcodeSettings(input.lines)
  const config: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawSettings)) {
    if (typeof value === 'string') config[key] = value
  }

  const filamentTypes = splitU1GcodeList(config.filament_type)
  const filamentColours = splitU1GcodeList(config.filament_colour)
  const detectedTools = findUsedTools(input.lines)
  const usedTools = detectedTools.length
    ? detectedTools
    : Array.from(
        { length: Math.min(filamentTypes.length, U1_TOOLHEAD_COUNT) || 1 },
        (_, index) => index,
      )

  for (const slot of usedTools) {
    if (Object.hasOwn(resolvedMap, slot)) continue
    if (!isValidToolheadIndex(slot)) {
      return {
        ok: false,
        code: 'invalid-toolhead-index',
        message: `Used filament slot ${slot} exceeds U1 toolhead range 0..3 and has no toolheadMap entry`,
      }
    }
    resolvedMap[slot] = slot
  }

  // Evaluate material & colour matching against loaded heads
  const matches: U1ToolheadMatch[] = []
  const warnings: string[] = []
  const slotsToCheck = Array.from(
    new Set([...usedTools, ...Object.keys(resolvedMap).map(Number)]),
  ).sort((a, b) => a - b)

  for (const slot of slotsToCheck) {
    const toolhead = resolvedMap[slot]!
    const head = headsByIndex.get(toolhead)
    const expectedMaterial = normaliseMaterial(filamentTypes[slot])
    const loadedMaterial = normaliseMaterial(head?.material)
    const expectedColour = normaliseHexColour(filamentColours[slot])
    const loadedColour = normaliseHexColour(head?.colour)

    const loaded = head ? head.loaded : null
    const materialMatch =
      head && expectedMaterial && loadedMaterial
        ? expectedMaterial === loadedMaterial
        : null
    const colourMatch =
      head && expectedColour && loadedColour
        ? expectedColour === loadedColour
        : null

    if (head && !head.loaded) {
      warnings.push(
        `Toolhead T${toolhead} (mapped from filament ${slot}) is not loaded`,
      )
    }
    if (materialMatch === false) {
      warnings.push(
        `Material mismatch on T${toolhead}: G-code expects ${expectedMaterial}, loaded ${loadedMaterial}`,
      )
    }
    if (colourMatch === false) {
      warnings.push(
        `Colour mismatch on T${toolhead}: G-code expects ${expectedColour}, loaded ${loadedColour}`,
      )
    }

    matches.push({
      filamentSlot: slot,
      toolhead,
      loaded,
      expectedMaterial,
      loadedMaterial,
      materialMatch,
      expectedColour,
      loadedColour,
      colourMatch,
    })
  }

  const recolourHeads =
    input.policy?.recolour && headsByIndex.size > 0
      ? Array.from({ length: U1_TOOLHEAD_COUNT }, (_, index) => {
          const head = headsByIndex.get(index)
          const colour = normaliseHexColour(head?.colour)
          return {
            loaded: head?.loaded ?? false,
            ...(colour ? { colour } : {}),
          }
        })
      : undefined

  const gcodePolicy: U1GcodePolicy = {
    purifier: input.policy?.purifier ?? 'auto',
    config,
    version: input.policy?.version ?? 'open3dfarmmanager-u1',
    ...(input.policy?.exhaustFanPercent !== undefined
      ? { exhaustFanPercent: input.policy.exhaustFanPercent }
      : {}),
    ...(input.policy?.innerFanPercent !== undefined
      ? { innerFanPercent: input.policy.innerFanPercent }
      : {}),
    ...(input.policy?.chamberWait !== undefined
      ? { chamberWait: input.policy.chamberWait }
      : {}),
    ...(input.policy?.wholeBedMesh !== undefined
      ? { wholeBedMesh: input.policy.wholeBedMesh }
      : {}),
    ...(input.policy?.byObjectLiftFix !== undefined
      ? { byObjectLiftFix: input.policy.byObjectLiftFix }
      : {}),
    ...(input.policy?.realTotalLayers !== undefined
      ? { realTotalLayers: input.policy.realTotalLayers }
      : {}),
    ...(input.policy?.fanOffProbing !== undefined
      ? { fanOffProbing: input.policy.fanOffProbing }
      : {}),
    ...(recolourHeads
      ? { recolour: { mapping: resolvedMap, heads: recolourHeads } }
      : {}),
  }

  let prepared: ReturnType<typeof prepareU1Gcode>
  try {
    prepared = prepareU1Gcode(input.lines, gcodePolicy)
  } catch (error) {
    if (error instanceof U1GcodeRefusal) {
      return {
        ok: false,
        code: 'invalid-gcode',
        message: error.message,
      }
    }
    throw error
  }

  const paMap = new Map<number, number>()
  for (const [index, head] of headsByIndex.entries()) {
    if (head.loaded && head.pressureAdvance !== undefined) {
      paMap.set(index, head.pressureAdvance)
    }
  }

  const finalLines =
    paMap.size > 0
      ? storedPressureAdvance(prepared.lines, paMap)
      : prepared.lines

  let changeCount: number
  try {
    changeCount = toolChanges(finalLines)
  } catch (error) {
    return {
      ok: false,
      code: 'invalid-gcode',
      message:
        error instanceof Error ? error.message : 'Failed to count tool changes',
    }
  }

  return {
    ok: true,
    lines: finalLines,
    purifier: prepared.purifier,
    toolheadMap: resolvedMap,
    matches,
    warnings,
    readyToStart: Boolean(input.startPrint && input.bedEmptyConfirmed),
    summary: {
      purifier: prepared.purifier,
      usedTools,
      toolChanges: changeCount,
      estimatedTime:
        config['estimated printing time (normal mode)'] ||
        config['total estimated time'] ||
        '',
      totalWeightGrams:
        config['total filament weight [g]'] ||
        config['total filament used [g]'] ||
        '',
      totalLayers:
        config['total layer number'] || config.total_layer_count || '',
      printerProfile: config.printer_settings_id ?? '',
      pressureAdvanceApplied: [...paMap.keys()].sort((a, b) => a - b),
    },
  }
}

export function validateU1ControlCommand(
  cmd: unknown,
): U1ControlValidationResult {
  if (!isPlainRecord(cmd) || typeof cmd.type !== 'string') {
    return {
      ok: false,
      code: 'invalid-command',
      message: 'Control command must be an object with a string type',
    }
  }

  switch (cmd.type) {
    case 'nozzle_check': {
      if (cmd.toolhead !== undefined && !isValidToolheadIndex(cmd.toolhead)) {
        return {
          ok: false,
          code: 'invalid-toolhead-index',
          message: 'nozzle_check toolhead must be an integer in 0..3',
        }
      }
      const command: U1ControlCommand =
        cmd.toolhead === undefined
          ? { type: 'nozzle_check' }
          : { type: 'nozzle_check', toolhead: cmd.toolhead }
      const gcode =
        cmd.toolhead === undefined
          ? 'NOZZLE_CHECK'
          : `NOZZLE_CHECK TOOLHEAD=T${cmd.toolhead}`
      return { ok: true, command, gcode }
    }

    case 'bed_mesh': {
      let probeCount: number | undefined
      if (cmd.probeCount !== undefined) {
        if (
          typeof cmd.probeCount !== 'number' ||
          !Number.isInteger(cmd.probeCount) ||
          cmd.probeCount < 3 ||
          cmd.probeCount > 15
        ) {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'bed_mesh probeCount must be an integer in 3..15',
          }
        }
        probeCount = cmd.probeCount
      }
      let profile: string | undefined
      if (cmd.profile !== undefined) {
        if (typeof cmd.profile !== 'string') {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'bed_mesh profile must be a string',
          }
        }
        if (FORBIDDEN_GCODE_CHARS.test(cmd.profile)) {
          return {
            ok: false,
            code: 'gcode-injection',
            message: 'bed_mesh profile contains forbidden control characters',
          }
        }
        if (
          cmd.profile.length === 0 ||
          cmd.profile.length > 48 ||
          !SAFE_IDENTIFIER_PATTERN.test(cmd.profile)
        ) {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'bed_mesh profile must be a safe identifier',
          }
        }
        profile = cmd.profile
      }
      const parts = ['BED_MESH_CALIBRATE']
      if (probeCount !== undefined) {
        parts.push(`PROBE_COUNT=${probeCount},${probeCount}`)
      }
      if (profile !== undefined) {
        parts.push(`PROFILE=${profile}`)
      }
      return {
        ok: true,
        command: {
          type: 'bed_mesh',
          ...(probeCount !== undefined ? { probeCount } : {}),
          ...(profile !== undefined ? { profile } : {}),
        },
        gcode: parts.join(' '),
      }
    }

    case 'input_shaper': {
      let axis: 'x' | 'y' | 'all' | undefined
      if (cmd.axis !== undefined) {
        if (cmd.axis !== 'x' && cmd.axis !== 'y' && cmd.axis !== 'all') {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'input_shaper axis must be "x", "y", or "all"',
          }
        }
        axis = cmd.axis
      }
      const gcode =
        axis === 'x' || axis === 'y'
          ? `SHAPER_CALIBRATE AXIS=${axis.toUpperCase()}`
          : 'SHAPER_CALIBRATE'
      return {
        ok: true,
        command: {
          type: 'input_shaper',
          ...(axis !== undefined ? { axis } : {}),
        },
        gcode,
      }
    }

    case 'power_loss_recovery': {
      if (typeof cmd.enabled !== 'boolean') {
        return {
          ok: false,
          code: 'invalid-parameter',
          message: 'power_loss_recovery requires a boolean enabled flag',
        }
      }
      return {
        ok: true,
        command: { type: 'power_loss_recovery', enabled: cmd.enabled },
        gcode: `SET_POWER_LOSS_RECOVERY ENABLE=${cmd.enabled ? 1 : 0}`,
      }
    }

    case 'load_filament':
    case 'unload_filament': {
      if (!isValidToolheadIndex(cmd.toolhead)) {
        return {
          ok: false,
          code: 'invalid-toolhead-index',
          message: `${cmd.type} requires a toolhead integer in 0..3`,
        }
      }
      let temperature: number | undefined
      if (cmd.temperature !== undefined) {
        if (
          typeof cmd.temperature !== 'number' ||
          !Number.isInteger(cmd.temperature) ||
          cmd.temperature < 150 ||
          cmd.temperature > 320
        ) {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: `${cmd.type} temperature must be an integer in 150..320`,
          }
        }
        temperature = cmd.temperature
      }
      const verb =
        cmd.type === 'load_filament' ? 'LOAD_FILAMENT' : 'UNLOAD_FILAMENT'
      const gcode =
        temperature === undefined
          ? `${verb} TOOLHEAD=T${cmd.toolhead}`
          : `${verb} TOOLHEAD=T${cmd.toolhead} TEMP=${temperature}`
      return {
        ok: true,
        command: {
          type: cmd.type,
          toolhead: cmd.toolhead,
          ...(temperature !== undefined ? { temperature } : {}),
        },
        gcode,
      }
    }

    case 'run_macro': {
      if (typeof cmd.macro !== 'string' || cmd.macro.length === 0) {
        return {
          ok: false,
          code: 'invalid-parameter',
          message: 'run_macro requires a non-empty macro name',
        }
      }
      if (FORBIDDEN_GCODE_CHARS.test(cmd.macro) || /\s/.test(cmd.macro)) {
        return {
          ok: false,
          code: 'gcode-injection',
          message:
            'run_macro name must not contain whitespace, newlines, or G-code separators',
        }
      }
      if (cmd.macro.length > 64 || !SAFE_IDENTIFIER_PATTERN.test(cmd.macro)) {
        return {
          ok: false,
          code: 'invalid-parameter',
          message: 'run_macro name must be a valid Klipper macro identifier',
        }
      }
      const normalizedMacro = cmd.macro.toUpperCase()
      if (BLOCKED_PRINT_START_MACRO_PATTERN.test(normalizedMacro)) {
        return {
          ok: false,
          code: 'unsafe-macro',
          message: `Macro "${cmd.macro}" is blocked; prints must never be started through run_macro`,
        }
      }

      const validatedParams: Record<string, string | number | boolean> = {}
      const renderedParams: string[] = []
      if (cmd.params !== undefined) {
        if (!isPlainRecord(cmd.params)) {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'run_macro params must be a plain object',
          }
        }
        const entries = Object.entries(cmd.params)
        if (entries.length > 16) {
          return {
            ok: false,
            code: 'invalid-parameter',
            message: 'run_macro accepts at most 16 parameters',
          }
        }
        for (const [key, value] of entries) {
          if (FORBIDDEN_GCODE_CHARS.test(key) || /\s/.test(key)) {
            return {
              ok: false,
              code: 'gcode-injection',
              message: `Macro parameter key "${key}" contains forbidden characters`,
            }
          }
          if (key.length > 48 || !SAFE_IDENTIFIER_PATTERN.test(key)) {
            return {
              ok: false,
              code: 'invalid-parameter',
              message: `Invalid macro parameter key "${key}"`,
            }
          }
          if (typeof value === 'string') {
            if (FORBIDDEN_GCODE_CHARS.test(value) || /\s/.test(value)) {
              return {
                ok: false,
                code: 'gcode-injection',
                message: `Macro parameter "${key}" contains forbidden whitespace or G-code injection characters`,
              }
            }
            if (
              value.length === 0 ||
              value.length > 128 ||
              !SAFE_PARAM_VALUE_PATTERN.test(value)
            ) {
              return {
                ok: false,
                code: 'invalid-parameter',
                message: `Invalid string value for macro parameter "${key}"`,
              }
            }
            validatedParams[key] = value
            renderedParams.push(`${key.toUpperCase()}=${value}`)
          } else if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
              return {
                ok: false,
                code: 'invalid-parameter',
                message: `Non-finite numeric value for macro parameter "${key}"`,
              }
            }
            validatedParams[key] = value
            renderedParams.push(`${key.toUpperCase()}=${value}`)
          } else if (typeof value === 'boolean') {
            validatedParams[key] = value
            renderedParams.push(`${key.toUpperCase()}=${value ? 1 : 0}`)
          } else {
            return {
              ok: false,
              code: 'invalid-parameter',
              message: `Unsupported value type for macro parameter "${key}"`,
            }
          }
        }
      }

      const gcode =
        renderedParams.length > 0
          ? `${normalizedMacro} ${renderedParams.join(' ')}`
          : normalizedMacro
      return {
        ok: true,
        command: {
          type: 'run_macro',
          macro: normalizedMacro,
          ...(cmd.params !== undefined ? { params: validatedParams } : {}),
        },
        gcode,
      }
    }

    default:
      return {
        ok: false,
        code: 'unsupported-command',
        message: `Unsupported U1 control command "${cmd.type}"`,
      }
  }
}
