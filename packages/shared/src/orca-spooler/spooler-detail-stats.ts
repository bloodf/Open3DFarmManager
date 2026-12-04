// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export interface HistoryRow {
  spool: number
  grams: number
  label?: string
  colour?: string
  material?: string
  cost?: number | null
  ws?: number
  wp?: number
}
export interface HistoryEntry {
  time: number | null
  name: string
  printer: string
  result: string
  pct?: number | null
  origin?: string
  rows: HistoryRow[]
}
export interface Spool {
  id: number
  label: string
  colour: string
  remaining_weight?: number | null
  archived?: boolean
  price?: number | null
  initial_weight?: number | null
  filament?: {
    material?: string
    price?: number | null
    weight?: number | null
  }
}
export interface Preset {
  name: string
  where?: unknown
  [key: string]: unknown
}
export interface StatsInput {
  history: HistoryEntry[]
  origin: string
  now: number
  code: string
  spools: Spool[]
  lowStockGrams: number
  otherLabel: string
  // Local calendar boundaries in Unix seconds, supplied by the caller for its timezone.
  calendar: {
    yearStart: number
    weekStarts: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
  }
}
const day = 86400
function round(v: number, n: number): number {
  if (!Number.isFinite(v) || v === 0) return v
  const buffer = new ArrayBuffer(8)
  const view = new DataView(buffer)
  view.setFloat64(0, Math.abs(v))
  const bits = view.getBigUint64(0)
  const exp = Number((bits >> 52n) & 2047n)
  const mantissa = (bits & ((1n << 52n) - 1n)) | (exp ? 1n << 52n : 0n)
  const power = (exp || 1) - 1023 - 52
  let numerator = mantissa * 10n ** BigInt(n)
  let denominator = 1n
  if (power >= 0) numerator <<= BigInt(power)
  else denominator <<= BigInt(-power)
  let q = numerator / denominator
  const remainder = numerator % denominator
  if (
    remainder * 2n > denominator ||
    (remainder * 2n === denominator && q % 2n !== 0n)
  )
    q++
  return ((v < 0 ? -1 : 1) * Number(q)) / 10 ** n
}
const clean = (v: string): string => v.trim().replace(/\/+$/, '')
const here = (input: StatsInput): HistoryEntry[] =>
  input.history
    .filter((e) => !e.origin || clean(e.origin) === clean(input.origin))
    .map((e) => ({
      ...e,
      rows: e.rows.map((r) => {
        const row = { label: '', colour: '', ...r }
        if (!numeric(row.ws) || !numeric(row.wp)) {
          const { ws: _ws, wp: _wp, ...rest } = row
          return rest
        }
        return row
      }),
    }))
const sign = (code: string): string =>
  ({ GBP: '£', EUR: '€', USD: '$' })[code] ?? `${code} `
const numeric = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v)
function rates(hist: HistoryEntry[], now: number): Map<number, number> {
  const first = Math.min(now, ...hist.map((e) => e.time || now))
  const weeks = Math.min(4, Math.max(1, (now - first) / (7 * day)))
  const result = new Map<number, number>()
  for (const e of hist)
    if ((e.time || 0) >= now - 28 * day)
      for (const r of e.rows)
        result.set(r.spool, (result.get(r.spool) ?? 0) + r.grams / weeks)
  return result
}
function cost(sp: Spool, grams: number): number | null {
  const price = numeric(sp.price) ? sp.price : sp.filament?.price
  const weight = sp.initial_weight || sp.filament?.weight
  return numeric(price) && numeric(weight) && weight > 0
    ? round((price / weight) * grams, 4)
    : null
}
export function spoolDetail(
  input: StatsInput & {
    spoolId: unknown
    presets: Preset[]
    send: ReadonlySet<string> | null
  },
) {
  const raw = input.spoolId
  const sid =
    typeof raw === 'number' && Number.isFinite(raw)
      ? Math.trunc(raw)
      : typeof raw === 'string' && /^[+-]?\d+$/.test(raw.trim())
        ? Number(raw)
        : NaN
  if (!Number.isSafeInteger(sid))
    return {
      id: raw,
      prints: [],
      grams: 0,
      cost: null,
      rate: null,
      weeks: null,
      code: '',
      sign: '',
    }
  const hist = here(input)
  const prints = [...hist].reverse().flatMap((e) =>
    e.rows
      .filter((r) => r.spool === sid)
      .map((r) => ({
        time: e.time,
        name: e.name || '',
        grams: r.grams,
        cost: r.cost ?? null,
      })),
  )
  const costs = prints.map((p) => p.cost).filter(numeric)
  const rate = rates(hist, input.now).get(sid)
  const left = clean(input.origin)
    ? input.spools.find((sp) => sp.id === sid)?.remaining_weight
    : null
  const weeks = rate && numeric(left) ? left / rate : null
  const presets = input.presets.map(({ where: _where, ...p }) => ({
    ...p,
    send: input.send === null || input.send.has(p.name),
  }))
  return {
    id: sid,
    prints,
    grams: round(
      prints.reduce((s, p) => s + p.grams, 0),
      1,
    ),
    presets,
    cost: costs.length
      ? round(
          costs.reduce((a, b) => a + b, 0),
          2,
        )
      : null,
    rate: rate ? round(rate, 1) : null,
    weeks: weeks === null ? null : round(weeks, 1),
    code: input.code,
    sign: sign(input.code),
  }
}
const calibration =
  /calib|flow[\s_-]*rate|pressure[\s_-]*advance|\bpa[\s_-]*(line|pattern|tower|test)\b|temp(erature)?[\s_-]*tower|retraction[\s_-]*(test|tower)|max[\s_-]*volumetric|\bmvs\b|\bvfa\b|input[\s_-]*shap|junction[\s_-]*deviation|cornering[\s_-]*test/i
export function statsData(input: StatsInput & { period: string }) {
  const hist = here(input)
  const start =
    input.period === 'all'
      ? 0
      : input.period === 'year'
        ? input.calendar.yearStart
        : input.now - (input.period === '90' ? 90 : 30) * day
  const sel = hist.filter((e) => (e.time || 0) >= start)
  const rows = sel.flatMap((e) => e.rows)
  const costs = rows.map((r) => r.cost).filter(numeric)
  const mats = new Map<string, number>()
  const top = new Map<
    number,
    { spool: number; label: string; colour: string; g: number }
  >()
  for (const r of rows) {
    const m = r.material?.trim() || input.otherLabel
    mats.set(m, (mats.get(m) ?? 0) + r.grams)
    const t = top.get(r.spool) ?? {
      spool: r.spool,
      label: r.label || '',
      colour: r.colour || '',
      g: 0,
    }
    t.g += r.grams
    top.set(r.spool, t)
  }
  const [a, b, c, d, e, f, g, h, i] = input.calendar.weekStarts
  const windows: [number, number][] = [
    [a, b],
    [b, c],
    [c, d],
    [d, e],
    [e, f],
    [f, g],
    [g, h],
    [h, i],
  ]
  const weeks = windows.map(([a, b], i) => {
    const parts = new Map<
      number,
      { label: string; colour: string; g: number }
    >()
    for (const e of hist)
      if (a <= (e.time || 0) && (e.time || 0) < b)
        for (const r of e.rows) {
          const p = parts.get(r.spool) ?? {
            label: r.label || '',
            colour: r.colour || '',
            g: 0,
          }
          p.g += r.grams
          parts.set(r.spool, p)
        }
    return {
      start: a,
      now: i === 7,
      parts: [...parts.values()].sort((x, y) => y.g - x.g),
    }
  })
  const rate = rates(hist, input.now)
  const soon: {
    label: string
    colour: string
    left: number
    low: boolean
    weeks: number | null
    pct: number | null
  }[] = []
  const shelfMats = new Map<
    string,
    { name: string; g: number; value: number }
  >()
  let shelfG = 0,
    shelfValue = 0,
    unpriced = 0,
    low = 0
  for (const sp of clean(input.origin) ? input.spools : []) {
    const left = sp.remaining_weight
    if (sp.archived || !numeric(left)) continue
    const worth = cost(sp, left),
      m = sp.filament?.material?.trim() || input.otherLabel
    const sm = shelfMats.get(m) ?? { name: m, g: 0, value: 0 }
    shelfG += left
    sm.g += left
    if (worth === null) unpriced++
    else {
      shelfValue += worth
      sm.value += worth
    }
    shelfMats.set(m, sm)
    const isLow = left < input.lowStockGrams
    if (isLow) low++
    const r = rate.get(sp.id),
      wk = r ? left / r : null
    if (isLow || (wk !== null && wk <= 8)) {
      const full = sp.initial_weight || sp.filament?.weight || 0
      soon.push({
        label: sp.label,
        colour: sp.colour,
        left,
        low: isLow,
        weeks: wk === null ? null : round(wk, 1),
        pct: full ? Math.max(0, Math.min(100, (left / full) * 100)) : null,
      })
    }
  }
  soon.sort(
    (a, b) =>
      Number(b.low) - Number(a.low) ||
      (a.weeks ?? 99) - (b.weeks ?? 99) ||
      a.left - b.left,
  )
  const waste = {
    model: 0,
    support: 0,
    purge: 0,
    calibration: 0,
    cost: 0,
    mcost: 0,
    scost: 0,
    pcost: 0,
    ccost: 0,
    prints: 0,
  }
  const worst: { name: string; g: number; cost: number; kind: string }[] = []
  for (const e of sel) {
    if (calibration.test(e.name)) {
      waste.prints++
      for (const r of e.rows) {
        waste.calibration += r.grams
        if (numeric(r.cost)) waste.ccost += r.cost
      }
      continue
    }
    const split = e.rows.filter((r) => numeric(r.ws) && numeric(r.wp))
    if (!split.length) continue
    waste.prints++
    let sg = 0,
      pg = 0,
      c = 0
    for (const r of split) {
      const ws = r.ws ?? 0,
        wp = r.wp ?? 0,
        s = r.grams * ws,
        p = r.grams * wp
      sg += s
      pg += p
      waste.support += s
      waste.purge += p
      waste.model += r.grams - s - p
      if (numeric(r.cost)) {
        waste.scost += r.cost * ws
        waste.pcost += r.cost * wp
        waste.mcost += r.cost * (1 - ws - wp)
        c += r.cost * (ws + wp)
      }
    }
    if (sg + pg > 0)
      worst.push({
        name: e.name,
        g: round(sg + pg, 1),
        cost: round(c, 2),
        kind: sg >= pg ? 'support' : 'purge',
      })
  }
  waste.cost = waste.scost + waste.pcost
  for (const key of Object.keys(waste) as (keyof typeof waste)[])
    if (key !== 'prints') waste[key] = round(waste[key], 2)
  const lost = sel.filter(
    (e) => e.result === 'failed' || e.result === 'cancelled',
  )
  const lostRows = lost.flatMap((e) => e.rows),
    lostCosts = lostRows.map((r) => r.cost).filter(numeric)
  return {
    period: input.period,
    since: hist[0]?.time ?? null,
    code: input.code,
    sign: sign(input.code),
    grams: round(
      rows.reduce((s, r) => s + r.grams, 0),
      1,
    ),
    prints: sel.length,
    cost: costs.length
      ? round(
          costs.reduce((a, b) => a + b, 0),
          2,
        )
      : null,
    low,
    mats: [...mats]
      .map(([name, g]) => ({ name, g: round(g, 1) }))
      .sort((a, b) => b.g - a.g),
    top: [...top.values()].sort((a, b) => b.g - a.g).slice(0, 5),
    weeks,
    soon: soon.slice(0, 5),
    waste: waste.prints ? waste : null,
    failed: {
      prints: lost.length,
      g: round(
        lostRows.reduce((s, r) => s + r.grams, 0),
        1,
      ),
      cost: lostCosts.length
        ? round(
            lostCosts.reduce((a, b) => a + b, 0),
            2,
          )
        : null,
    },
    shelf: shelfMats.size
      ? {
          g: round(shelfG, 1),
          value: round(shelfValue, 2),
          unpriced,
          mats: [...shelfMats.values()]
            .map((m) => ({ ...m, g: round(m.g, 1), value: round(m.value, 2) }))
            .sort((a, b) => b.g - a.g),
        }
      : null,
    worst: worst.sort((a, b) => b.g - a.g).slice(0, 3),
    history: [...sel].reverse().map((e) => ({
      time: e.time,
      name: e.name,
      printer: e.printer,
      result: e.result,
      pct: e.pct ?? null,
      rows: e.rows,
      cal: calibration.test(e.name),
    })),
  }
}
