import { ControlArguments } from '../../../farm-protocol/src/control-actions.ts'
export const DEFAULT_CONTROL_LIMITS = Object.freeze({
  extruder: 300,
  bed: 120,
  chamber: 65,
})
export type ControlLimits = Readonly<{
  extruder: number
  bed: number
  chamber: number
}>
export const CONTROL_SPEED_PERCENT = Object.freeze({
  silent: 50,
  standard: 100,
  sport: 124,
  ludicrous: 166,
})
export function controlWithinLimits(
  action: unknown,
  args: unknown,
  limits: ControlLimits = DEFAULT_CONTROL_LIMITS,
): boolean {
  const parsed = ControlArguments.safeParse({ action, args })
  if (!parsed.success) return false
  if (
    parsed.data.action !== 'set_temperature' &&
    parsed.data.action !== 'set_tool_temperature'
  )
    return true
  // A ceiling the Connector cannot read is not a ceiling: the command is
  // refused, never guessed. The lookup stays total so a malformed limits
  // object cannot throw out of the refusal path.
  const ceiling: Partial<ControlLimits> | null | undefined = limits
  const maximum =
    parsed.data.action === 'set_tool_temperature'
      ? ceiling?.extruder
      : ceiling?.[parsed.data.args.heater]
  return (
    typeof maximum === 'number' &&
    Number.isFinite(maximum) &&
    maximum >= 0 &&
    parsed.data.args.target_c <= maximum
  )
}
