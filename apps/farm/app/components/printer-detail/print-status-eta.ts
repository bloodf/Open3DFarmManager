export function printStatusEta(input: {
  elapsed: number
  progress?: number | undefined
  estimatedSeconds?: number | undefined
  filamentUsed?: number | undefined
  filamentTotal?: number | undefined
  speed?: number | undefined
}) {
  const {
    elapsed,
    progress,
    estimatedSeconds,
    filamentUsed,
    filamentTotal,
    speed,
  } = input
  const positive = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value > 0
  const remaining = (value: number) =>
    Number.isFinite(value) && value <= 365 * 86400
      ? Math.max(0, Math.ceil(value))
      : null
  const factor = positive(speed) ? speed : 1
  const slicerLeft = (total: number) => {
    if (progress !== undefined && progress >= 0 && progress <= 1)
      return remaining((total * (1 - progress)) / factor)
    // Without file progress, an exceeded estimate says nothing about the end.
    const left = total - elapsed * factor
    return left > 0 ? remaining(left / factor) : null
  }
  return {
    file:
      positive(elapsed) && positive(progress) && progress <= 1
        ? remaining(elapsed * (1 / progress - 1))
        : null,
    slicer:
      Number.isFinite(elapsed) && elapsed >= 0 && positive(estimatedSeconds)
        ? slicerLeft(estimatedSeconds)
        : null,
    filament:
      positive(elapsed) &&
      positive(filamentUsed) &&
      positive(filamentTotal) &&
      filamentUsed <= filamentTotal
        ? remaining(elapsed * (filamentTotal / filamentUsed - 1))
        : null,
  }
}
