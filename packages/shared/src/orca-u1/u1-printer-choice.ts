// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/settings.py

export interface U1Printer {
  readonly name: string
  readonly host: string
  readonly api_key: string
  readonly id?: string
}

export interface U1PrinterConfig {
  readonly printers?: readonly U1Printer[] | null
  readonly printer_name?: string | null
  readonly active_printer?: string | null
  readonly active_printer_id?: string | null
}

function normalizedHost(host: string | null | undefined): string {
  return (host || '')
    .trim()
    .replace(/^"+|"+$/g, '')
    .toLowerCase()
    .split('://')
    .pop()!
    .replace(/\/+$/, '')
}

export function sameU1Printer(a?: string | null, b?: string | null): boolean {
  const normalized = normalizedHost(a)
  return normalized !== '' && normalized === normalizedHost(b)
}

export function u1PrinterChoices(
  config: U1PrinterConfig,
  defaultHost = '',
  defaultKey = '',
): U1Printer[] {
  const saved = config.printers ?? []
  if (saved.length === 0) return []
  if (
    defaultHost &&
    !saved.some((printer) => sameU1Printer(printer.host, defaultHost))
  ) {
    return [{ name: '', host: defaultHost, api_key: defaultKey }, ...saved]
  }
  return [...saved]
}

export function u1PrinterLocations(
  config: U1PrinterConfig,
  defaultHost = '',
): { host: string; name: string }[] {
  const choices = u1PrinterChoices(config, defaultHost)
  const printers = choices.length
    ? choices
    : defaultHost
      ? [{ name: '', host: defaultHost }]
      : []
  return printers.map((printer) => {
    const label =
      (printer.name || config.printer_name || '')
        .trim()
        .split(/\s+/)
        .join(' ')
        .slice(0, 56) || 'Snapmaker U1'
    return {
      host: printer.host,
      name: label.toUpperCase().endsWith('U1') ? label : `${label} U1`,
    }
  })
}

/** An explicit stable ID takes precedence over the legacy active address. */
export function chosenU1Printer(
  config: U1PrinterConfig,
  choices: readonly U1Printer[],
): U1Printer | null {
  if (!choices.length) return null
  const matches = config.active_printer_id
    ? choices.filter((printer) => printer.id === config.active_printer_id)
    : choices.filter((printer) =>
        sameU1Printer(printer.host, config.active_printer),
      )
  if (matches.length > 1) return null
  if (matches.length === 1) return matches[0] ?? null
  return config.active_printer_id ? null : (choices[0] ?? null)
}
