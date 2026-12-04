import { z } from 'zod'
import { isWellFormedJsonString } from '../../../farm-protocol/src/string-bounds.ts'
import {
  MACRO_PARAM_MAX_KEYS,
  MacroName,
  MacroParamName,
  MacroParams,
  MacroParamValue,
} from '../../../farm-protocol/src/control-actions.ts'

/** One parameter a macro reads, with its literal default when it has one. */
export type MacroParamSpec = {
  readonly name: string
  readonly default?: string
}
export type MacroParamMap = Readonly<Record<string, readonly MacroParamSpec[]>>

const MAX_MACROS = 50
const SECTION = 'gcode_macro '

const Probe = z.object({
  status: z.object({
    configfile: z.object({
      config: z.record(z.string(), z.record(z.string(), z.unknown())),
    }),
  }),
})

// `params.X`, `params['X']`, optionally followed by `|default(literal)`.
const USE =
  /\bparams(?:\.([A-Za-z][A-Za-z0-9_]*)|\[\s*(?:'([^']*)'|"([^"]*)")\s*\])(?:\s*\|\s*default\s*\(\s*([^()|]*?)\s*[,)])?/g
const LITERAL = /^(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?))$/

/** Parameters one macro body reads; first default seen for a name wins. */
export function parseMacroParams(gcode: string): MacroParamSpec[] {
  const found = new Map<string, string | undefined>()
  // The first default a name states wins, even when that default is not a
  // safe literal: a dropped default is never replaced by a later one.
  const defaulted = new Set<string>()
  for (const match of gcode.matchAll(USE)) {
    const name = match[1] ?? match[2] ?? match[3] ?? ''
    if (!MacroParamName.safeParse(name).success) continue
    if (!found.has(name)) found.set(name, undefined)
    const defaultText = match[4]
    if (defaultText === undefined || defaulted.has(name)) continue
    defaulted.add(name)
    const literal = LITERAL.exec(defaultText)
    const value = literal?.[1] ?? literal?.[2] ?? literal?.[3]
    const usable =
      value !== undefined &&
      MacroParamValue.safeParse(value).success &&
      isWellFormedJsonString(value)
        ? value
        : undefined
    found.set(name, usable)
  }
  return [...found]
    .slice(0, MACRO_PARAM_MAX_KEYS)
    .map(([name, value]) =>
      value === undefined ? { name } : { name, default: value },
    )
}

/**
 * Parameters of every advertised macro, from a configfile query result.
 * `_`-prefixed (private) macros are never listed. A missing or malformed
 * result yields an empty map: unknown parameters are never guessed.
 *
 * A macro reads its own config section. A section whose name differs only in
 * case is a distinct macro, so a case-insensitive name that matches more than
 * one section is ambiguous and never guessed.
 */
export function readMacroParams(
  result: unknown,
  macros: readonly string[],
): MacroParamMap {
  const probe = Probe.safeParse(result)
  if (!probe.success) return Object.freeze({})
  const sections = new Map<string, Record<string, unknown>>()
  const folded = new Map<string, Record<string, unknown> | undefined>()
  for (const [key, value] of Object.entries(
    probe.data.status.configfile.config,
  )) {
    sections.set(key, value)
    const lower = key.toLowerCase()
    folded.set(lower, folded.has(lower) ? undefined : value)
  }
  const map: Record<string, readonly MacroParamSpec[]> = Object.create(null)
  for (const name of macros.slice(0, MAX_MACROS)) {
    if (name.startsWith('_') || !MacroName.safeParse(name).success) continue
    const section = `${SECTION}${name}`
    const value = sections.get(section) ?? folded.get(section.toLowerCase())
    const gcode = value?.gcode
    const params = typeof gcode === 'string' ? parseMacroParams(gcode) : []
    if (params.length) map[name] = Object.freeze(params)
  }
  return Object.freeze({ ...map })
}

/**
 * The parameters one macro declares, read from own properties only: a name
 * that resolves to an inherited object member is never a declaration.
 */
function declaredSpecs(
  declared: MacroParamMap | undefined,
  name: string,
): readonly MacroParamSpec[] {
  if (!declared || !Object.hasOwn(declared, name)) return []
  const specs = declared[name]
  return Array.isArray(specs) ? specs : []
}

/**
 * True when every key is a parameter the macro declares. A macro with no
 * detected parameters accepts none, so an undetected config never widens a run.
 */
export function macroParamsAllowed(
  declared: MacroParamMap | undefined,
  name: string,
  params: unknown,
): boolean {
  if (params === undefined) return true
  const parsed = MacroParams.safeParse(params)
  if (!parsed.success) return false
  const known = new Set(declaredSpecs(declared, name).map((spec) => spec.name))
  return Object.keys(parsed.data).every((key) => known.has(key))
}

/** `NAME KEY=value ...` from validated parts only; throws on any unsafe input. */
export function buildMacroScript(name: unknown, params?: unknown): string {
  const parsedName = MacroName.parse(name)
  if (params === undefined) return parsedName
  const parsed = MacroParams.parse(params)
  return [
    parsedName,
    ...Object.keys(parsed)
      .sort()
      .map((key) => `${key}=${parsed[key]}`),
  ].join(' ')
}
