export function parseSpoolAmount(raw: string): number | null {
  const text = raw.trim().replace(',', '.')
  if (!text) return null
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return NaN
  const value = Number(text)
  return Number.isFinite(value) ? value : NaN
}
