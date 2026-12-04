// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py

export type Pause = readonly [height: number, extra: string]
export type PauseXmlResult =
  | { readonly kind: 'success'; readonly text: string | null }
  | { readonly kind: 'refusal'; readonly code: 'input_limit' | 'invalid_input' | 'xml_layout' | 'unsupported_entity' }

const MAX_TEXT = 1_000_000
const MAX_PAUSES = 10_000

function unsafeXml(text: string): boolean {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u.test(text)
}

export function mode_tag(filaments: number): string {
  return `<mode value="${filaments === 1 ? 'SingleExtruder' : 'MultiExtruder'}"/>`
}

function value(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)
  const raw = match?.[1] ?? match?.[2]
  return raw?.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (entity: string, key: string) => {
    const named: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (!key.startsWith('#')) return named[key] ?? entity
    const n = key[1]?.toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1))
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd'
  })
}

function fmt(n: number): string {
  if (n === 0) return '0'
  const [mantissa = '', exponent] = n.toPrecision(9).split('e')
  const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa
  if (exponent !== undefined) return `${trimmed}e${Number(exponent) < 0 ? '-' : '+'}${Math.abs(Number(exponent)).toString().padStart(2, '0')}`
  // Python's %.9g selects scientific notation below 1e-4.
  if (Math.abs(n) < 0.0001) {
    const [m = '', e = '0'] = n.toExponential(8).split('e')
    return `${m.replace(/0+$/, '').replace(/\.$/, '')}e-${Math.abs(Number(e)).toString().padStart(2, '0')}`
  }
  return trimmed
}

function quoteattr(text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;').replaceAll('\t', '&#9;')
  return !escaped.includes('"') ? `"${escaped}"` : !escaped.includes("'") ? `'${escaped}'` : `"${escaped.replaceAll('"', '&quot;')}"`
}

function block(plate: number, kept: readonly string[], pauses: readonly Pause[], mode: string): string {
  const tags = kept.map((tag) => {
    const raw = value(tag, 'top_z')
    const height = raw !== undefined && /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i.test(raw.trim()) ? Number(raw) : NaN
    return { height: Number.isNaN(height) ? -Infinity : height, tag }
  })
  tags.push(...pauses.map(([height, extra]) => ({ height, tag: `<layer top_z="${fmt(height)}" type="1" extruder="1" color="" extra=${quoteattr(extra)} gcode=""/>` })))
  if (!tags.length) return ''
  tags.sort((a, b) => a.height - b.height)
  return `<plate>\n<plate_info id="${plate}"/>\n${tags.map(({ tag }) => `${tag}\n`).join('')}${mode}\n</plate>`
}

/** Replaces only the first matching plate. No archive reads, writes or printer commands. */
export function gcode_xml(text: string | null, plate: number, pauses: readonly Pause[], new_mode = mode_tag(2)): PauseXmlResult {
  if ((text?.length ?? 0) > MAX_TEXT || pauses.length > MAX_PAUSES || new_mode.length > MAX_TEXT || pauses.reduce((total, [, extra]) => total + extra.length + 200, 0) + (text?.length ?? 0) + new_mode.length > MAX_TEXT) return { kind: 'refusal', code: 'input_limit' }
  if (unsafeXml(text ?? '') || pauses.some(([, extra]) => unsafeXml(extra)) || !['<mode value="SingleExtruder"/>', '<mode value="MultiExtruder"/>'].includes(new_mode)) return { kind: 'refusal', code: 'invalid_input' }
  if (!Number.isSafeInteger(plate) || plate < 0 || pauses.some(([z]) => !Number.isFinite(z))) return { kind: 'refusal', code: 'invalid_input' }
  // Upstream uses HTML unescape; this bounded port admits XML entities only.
  if ([...(text ?? '').matchAll(/&([a-z][a-z0-9]*);/gi)].some((m) => !['amp', 'lt', 'gt', 'quot', 'apos'].includes(m[1] ?? ''))) return { kind: 'refusal', code: 'unsupported_entity' }
  if (!text) {
    if (!pauses.length) return { kind: 'success', text: null }
    text = '<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n</custom_gcodes_per_layer>\n'
  }
  for (const match of text.matchAll(/<plate>([\s\S]*?)<\/plate>\s*/g)) {
    const body = match[1] ?? ''
    const info = /<plate_info\b[^>]*>/.exec(body)
    const pid = info ? (value(info[0], 'id') ?? '').trim() : '1'
    if (!/^\d+$/.test(pid) || Number(pid) !== plate) continue
    const kept = [...body.matchAll(/<layer\b[^>]*\/>/g)].map((m) => m[0]).filter((tag) => !(value(tag, 'extra') ?? '').startsWith('Embedder:'))
    const replacement = block(plate, kept, pauses, /<mode\b[^>]*\/>/.exec(body)?.[0] ?? new_mode)
    const output = text.slice(0, match.index) + (replacement ? `${replacement}\n` : '') + text.slice(match.index + match[0].length)
    return output.length > MAX_TEXT ? { kind: 'refusal', code: 'input_limit' } : { kind: 'success', text: output }
  }
  if (!pauses.length) return { kind: 'success', text }
  const end = text.lastIndexOf('</custom_gcodes_per_layer>')
  if (end < 0) return { kind: 'refusal', code: 'xml_layout' }
  const output = text.slice(0, end) + block(plate, [], pauses, new_mode) + '\n' + text.slice(end)
  return output.length > MAX_TEXT ? { kind: 'refusal', code: 'input_limit' } : { kind: 'success', text: output }
}
