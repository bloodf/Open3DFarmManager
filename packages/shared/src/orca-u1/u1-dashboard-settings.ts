// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/settings.py

export type U1DashboardScalar = string | number | boolean
export interface U1DashboardItem {
  id: string
  x: number
  y: number
  w: number
  h: number
  cfg?: Record<string, U1DashboardScalar>
}
export interface U1Dashboard {
  v: 1
  active: number
  layouts: { name: string; items: U1DashboardItem[] }[]
}
export interface U1SavedPrinter {
  name: string
  host: string
  api_key: string
}
export type U1PrinterNote = ['dropped', string] | ['renamed', string, string]

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const chars = (s: string, n: number) => Array.from(s).slice(0, n).join('')
const words = (s: string) => s.trim().split(/\s+/u).filter(Boolean).join(' ')

// Python json.dumps defaults to ASCII escaping and spaces after separators.
function encodedSize(value: unknown): number {
  const json = JSON.stringify(value)
  let size = 0
  let inString = false
  let escaped = false
  for (const c of json) {
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    size += c.codePointAt(0)! > 0x7f ? (c.length === 2 ? 12 : 6) : 1
    if (!inString && (c === ':' || c === ',')) size++
  }
  return size
}

export function cleanU1Dashboard(value: unknown): U1Dashboard | null {
  if (
    !object(value) ||
    value.v !== 1 ||
    !Array.isArray(value.layouts) ||
    value.layouts.length < 1 ||
    value.layouts.length > 12
  )
    return null
  const layouts: U1Dashboard['layouts'] = []
  for (const layout of value.layouts) {
    if (
      !object(layout) ||
      typeof layout.name !== 'string' ||
      !Array.isArray(layout.items) ||
      layout.items.length > 40
    )
      return null
    const items: U1DashboardItem[] = []
    for (const entry of layout.items) {
      if (
        !object(entry) ||
        typeof entry.id !== 'string' ||
        Array.from(entry.id).length < 1 ||
        Array.from(entry.id).length > 40
      )
        return null
      const { x, y, w, h } = entry
      if (
        ![x, y, w, h].every(
          (n) =>
            typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 200,
        ) ||
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof w !== 'number' ||
        typeof h !== 'number'
      )
        return null
      const item: U1DashboardItem = { id: entry.id, x, y, w, h }
      if (entry.cfg != null) {
        if (!object(entry.cfg)) return null
        const cfg: Record<string, U1DashboardScalar> = Object.create(null)
        for (const [key, v] of Object.entries(entry.cfg)) {
          if (
            typeof v !== 'string' &&
            typeof v !== 'boolean' &&
            (typeof v !== 'number' || !Number.isFinite(v))
          )
            return null
          Object.defineProperty(cfg, key, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
        item.cfg = cfg
      }
      items.push(item)
    }
    layouts.push({ name: chars(layout.name, 40), items })
  }
  const active =
    typeof value.active === 'number' &&
    Number.isInteger(value.active) &&
    value.active >= 0 &&
    value.active < layouts.length
      ? value.active
      : 0
  const result: U1Dashboard = { v: 1, active, layouts }
  return encodedSize(result) <= 32000 ? result : null
}

function hostIdentity(host: string): string {
  return host
    .trim()
    .replace(/^"+|"+$/g, '')
    .toLowerCase()
    .split('://')
    .at(-1)!
    .replace(/\/+$/, '')
}
function label(name: string): string {
  const clean = chars(words(name), 56) || 'Snapmaker U1'
  return clean.toUpperCase().endsWith('U1') ? clean : `${clean} U1`
}

export function cleanU1Printers(
  value: unknown,
): { printers: U1SavedPrinter[]; notes: U1PrinterNote[] } | null {
  if (!Array.isArray(value) || value.length > 32) return null
  const printers: U1SavedPrinter[] = []
  const notes: U1PrinterNote[] = []
  for (const entry of value) {
    if (!object(entry)) return null
    const { name = '', host = '', api_key = '' } = entry
    if (
      typeof name !== 'string' ||
      typeof host !== 'string' ||
      typeof api_key !== 'string'
    )
      return null
    const address = chars(host.trim().replace(/^"+|"+$/g, ''), 200)
    const typed = chars(words(name), 40) || address
    if (!address) continue
    const identity = hostIdentity(address)
    if (identity && printers.some((p) => hostIdentity(p.host) === identity)) {
      notes.push(['dropped', typed])
      continue
    }
    let stored = typed
    const stem = typed.replace(/\s*u1$/iu, '') || typed
    const taken = new Set(printers.map((p) => label(p.name).toLowerCase()))
    let n = 1
    while (taken.has(label(stored).toLowerCase()))
      stored = `${chars(stem, 37)} ${++n}`
    if (stored !== typed) notes.push(['renamed', typed, stored])
    printers.push({
      name: stored,
      host: address,
      api_key: chars(api_key.trim(), 200),
    })
  }
  return { printers, notes }
}
