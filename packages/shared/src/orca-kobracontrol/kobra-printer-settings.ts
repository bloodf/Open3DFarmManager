// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export type KobraPrinter = {
  id: string
  name: string
  host: string
  cloud: string
}

const DEFAULT_NAME = 'Anycubic Kobra X'
const PYTHON_WHITESPACE =
  /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu
const pythonStrip = (value: string): string =>
  value.replace(
    /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu,
    '',
  )
const length = (value: string): number => Array.from(value).length
const cut = (value: string, count: number): string =>
  Array.from(value).slice(0, count).join('')

export function printerLabel(name: string): string {
  return (
    cut(pythonStrip(name).split(PYTHON_WHITESPACE).join(' '), 56) ||
    DEFAULT_NAME
  )
}

export function hostKey(host: string): string {
  const text =
    pythonStrip(host)
      .replace(/^"+|"+$/g, '')
      .toLowerCase()
      .split('://')
      .slice(1)
      .join('://') ||
    (host.includes('://')
      ? ''
      : pythonStrip(host)
          .replace(/^"+|"+$/g, '')
          .toLowerCase())
  const authority = text.split('/')[0] ?? ''
  if (authority.startsWith('[')) return authority.slice(1).split(']')[0] ?? ''
  return (authority.match(/:/g) ?? []).length === 1
    ? authority.slice(0, authority.lastIndexOf(':'))
    : authority
}

function uniqueName(name: string, taken: Set<string>): string {
  let out = name
  let n = 1
  while (taken.has(out.toLowerCase())) {
    const suffix = ` ${++n}`
    out = pythonStrip(cut(name, 56 - length(suffix))) + suffix
  }
  return out
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function cleanPrinters(value: unknown): KobraPrinter[] | null {
  if (!Array.isArray(value) || value.length > 16) return null
  const wanted = new Set(
    value
      .filter(record)
      .filter((p) => typeof (p.name ?? '') === 'string')
      .map((p) => printerLabel((p.name ?? '') as string).toLowerCase()),
  )
  const out: KobraPrinter[] = []
  const ids = new Set<string>(),
    names = new Set<string>(),
    hosts = new Set<string>(),
    clouds = new Set<string>()
  for (const p of value) {
    if (
      !record(p) ||
      typeof p.id !== 'string' ||
      !['name', 'host', 'cloud'].every(
        (k) => p[k] === undefined || typeof p[k] === 'string',
      )
    )
      return null
    const id = p.id
    let host = pythonStrip((p.host ?? '') as string)
    let cloud = (p.cloud ?? '') as string
    if (
      !id ||
      length(id) > 40 ||
      !/^[\p{L}\p{N}]+$/u.test(id) ||
      ids.has(id) ||
      length(host) > 253 ||
      host.includes(' ') ||
      (cloud !== '' &&
        (!/^[\p{Nd}\u00B2-\u00B3\u00B9\u1369-\u1371\u19DA\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247C\u2488-\u2490\u24EA\u24F5-\u24FD\u24FF\u2776-\u277E\u2780-\u2788\u278A-\u2792\u{10A40}-\u{10A43}\u{10E60}-\u{10E68}\u{11052}-\u{1105A}\u{1F100}-\u{1F10A}]+$/u.test(
          cloud,
        ) ||
          length(cloud) > 20)) ||
      !(host || cloud)
    )
      return null
    ids.add(id)
    if (host && hosts.has(hostKey(host))) host = ''
    if (cloud && clouds.has(cloud)) cloud = ''
    if (!(host || cloud)) continue
    if (host) hosts.add(hostKey(host))
    if (cloud) clouds.add(cloud)
    let name = printerLabel((p.name ?? '') as string)
    if (names.has(name.toLowerCase()))
      name = uniqueName(name, new Set([...names, ...wanted]))
    names.add(name.toLowerCase())
    out.push({ id, name, host, cloud })
  }
  return out
}
