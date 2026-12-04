// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

export interface KobraPrinterSnapshot {
  readonly id: string
  readonly name: string
}

export interface KobraSettingsSnapshot {
  readonly printers: readonly KobraPrinterSnapshot[]
  readonly printer_name: string
}

export type KobraPrinterRenameResult =
  | { ok: true; renames: Record<string, string> }
  | { ok: false; reason: 'invalid-snapshot' }

/** Compare normalized snapshots without changing either snapshot or any history. */
export function kobraPrinterRenameMap(
  before: KobraSettingsSnapshot,
  after: KobraSettingsSnapshot,
): KobraPrinterRenameResult {
  if (!validSnapshot(before) || !validSnapshot(after)) {
    return { ok: false, reason: 'invalid-snapshot' }
  }

  const old = new Map(
    before.printers.map((printer) => [printer.id, printer.name]),
  )
  const entries: [string, string][] = []
  for (const printer of after.printers) {
    const name = old.get(printer.id)
    if (name !== undefined && name !== printer.name)
      entries.push([name, printer.name])
  }
  if (
    before.printers.length === 0 &&
    after.printers.length === 0 &&
    before.printer_name !== after.printer_name
  ) {
    entries.push([before.printer_name, after.printer_name])
  }
  return { ok: true, renames: Object.fromEntries(entries) }
}

function validSnapshot(snapshot: KobraSettingsSnapshot): boolean {
  if (
    !snapshot ||
    typeof snapshot.printer_name !== 'string' ||
    !snapshot.printer_name ||
    !Array.isArray(snapshot.printers) ||
    snapshot.printers.length > 16
  )
    return false
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const printer of snapshot.printers) {
    if (
      !printer ||
      typeof printer.id !== 'string' ||
      !printer.id ||
      typeof printer.name !== 'string' ||
      !printer.name ||
      ids.has(printer.id) ||
      names.has(printer.name.toLowerCase())
    )
      return false
    ids.add(printer.id)
    names.add(printer.name.toLowerCase())
  }
  return true
}
