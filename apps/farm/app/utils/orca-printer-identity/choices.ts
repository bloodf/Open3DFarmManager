// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

export interface PrinterChoice {
  id: string
  name: string
  detail?: string
  address?: string
}

export const hasChoice = (
  printers: readonly unknown[] | null | undefined,
): boolean => (printers?.length ?? 0) > 1

export const choiceDetail = (printer: PrinterChoice): string =>
  (printer.detail ?? printer.address ?? '').trim()

export const nameTaken = (
  printers: readonly PrinterChoice[],
  printer: PrinterChoice,
): boolean =>
  printers.some(
    (other) =>
      other.id !== printer.id &&
      other.name.trim().toLowerCase() === printer.name.trim().toLowerCase(),
  )

export function choiceLabel(
  printers: readonly PrinterChoice[],
  printer: PrinterChoice,
): string {
  const detail = choiceDetail(printer)
  return nameTaken(printers, printer) && detail
    ? `${printer.name} · ${detail}`
    : printer.name
}
