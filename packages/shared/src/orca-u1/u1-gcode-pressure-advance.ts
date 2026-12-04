// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

const extruders = ['extruder', 'extruder1', 'extruder2', 'extruder3'] as const

// Python's %.4f rounds the exact binary float to nearest, ties to even.
function formatAdvance(value: number): string {
  if (Number.isNaN(value)) return 'nan'
  if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf'
  const negative = value < 0 || Object.is(value, -0)
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(value))
  const bits = view.getBigUint64(0)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n)
  const shift = (exponent === 0 ? -1022 : exponent - 1023) - 52
  let scaled = significand * 10000n
  if (shift >= 0) scaled <<= BigInt(shift)
  else {
    const divisor = 1n << BigInt(-shift)
    const quotient = scaled / divisor
    const remainder = scaled % divisor
    scaled =
      quotient +
      (remainder * 2n > divisor ||
      (remainder * 2n === divisor && quotient % 2n === 1n)
        ? 1n
        : 0n)
  }
  const digits = scaled.toString().padStart(5, '0')
  return `${negative ? '-' : ''}${digits.slice(0, -4)}.${digits.slice(-4)}`
}

/** Insert stored pressure advance values (seconds), without sending commands. */
export function storedPressureAdvance(
  lines: readonly string[],
  values: ReadonlyMap<number, number>,
): readonly string[] {
  const at = lines.findIndex((line) => /^\s*PRINT_START\b/i.test(line))
  if (at < 0 || values.size === 0) return lines
  const added = [...values]
    .sort(([a], [b]) => a - b)
    .map(([head, value]) => {
      const index = Math.trunc(head)
      if (
        !Number.isFinite(head) ||
        index < -4 ||
        index > 3 ||
        typeof value !== 'number'
      )
        throw new RangeError('Invalid pressure advance entry')
      const extruder = extruders[index < 0 ? index + 4 : index]
      return `SET_PRESSURE_ADVANCE EXTRUDER=${extruder} ADVANCE=${formatAdvance(value)} ; u1control: spool pressure advance`
    })
  return [...lines.slice(0, at + 1), ...added, ...lines.slice(at + 1)]
}
