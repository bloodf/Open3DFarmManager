// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

// The ledger operations and filename normalization match the U1 implementation.
export { acknowledge, jobKey, unconfirmedUse } from '../orca-u1/u1-usage-ack'
export type {
  UsageEntry,
  UsageLedger,
  UsageResult,
} from '../orca-u1/u1-usage-ack'

export type SavedPrinter = Readonly<{
  name: string
  host: string
  cloud: string
}>
export type UsageTarget = Readonly<{
  ident: string
  name: string
  saved: readonly SavedPrinter[]
  spoolmanUrl: string
  spoolmanReportUsage: boolean
}>

/** Kobra's identity uses the lowercased authority, including its port. */
export function printerIdent(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^.*?:\/\//, '')
    .split('/')[0]!
}

function hostKey(host: string): string {
  const text = host
    .trim()
    .replace(/^"+|"+$/g, '')
    .toLowerCase()
    .replace(/^.*?:\/\//, '')
    .split('/')[0]!
  if (text.startsWith('[')) return text.slice(1).split(']')[0]!
  return (text.match(/:/g) ?? []).length === 1
    ? text.slice(0, text.lastIndexOf(':'))
    : text
}

/** Resolve the saved printer's name and current Spoolman settings. */
export function jobOptions(host: string, target: UsageTarget | null) {
  const ident = printerIdent(host)
  const saved = target?.saved ?? []
  const mine = saved.find(
    (printer) =>
      (printer.host !== '' && hostKey(printer.host) === hostKey(host)) ||
      (printer.cloud !== '' &&
        printerIdent(`cloud:${printer.cloud}`) === ident),
  )
  return {
    printer_name: mine
      ? mine.name
      : target?.ident === ident
        ? target.name
        : 'Anycubic Kobra X',
    others: saved
      .filter((printer) => printer !== mine)
      .map((printer) => printer.name),
    spoolman_url: target?.spoolmanUrl ?? '',
    spoolman_report_usage: target?.spoolmanReportUsage ?? true,
  }
}
